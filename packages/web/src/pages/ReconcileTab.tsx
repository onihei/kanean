import { useState } from 'react'
import { splitAccountLabel } from '@kanean/shared'
import { api, type AccountReconcile, type BalanceDifference } from '../api.js'
import { EntryDrawer } from '../components/EntryDrawer.js'
import { openingFix } from '../components/opening.js'
import { undoEdits } from '../components/undo.js'
import { monthDay } from '../lib/date.js'
import { useReportPeriod } from '../lib/period.js'
import { useKept, useQuery } from '../lib/query.js'
import { useWorkspace } from '../lib/workspace.js'
import { formatHash } from '../nav/route.js'
import { ScreenPage } from '../nav/ScreenPage.js'
import { Icon } from '../ui/Icon.js'
import { Callout, Empty, Loaded, Panel } from '../ui/layout.js'
import { Money } from '../ui/Money.js'
import { attempt, toast } from '../ui/overlay.js'
import { RAW_VIEW } from './RawTransactionsTab.js'

/** 口座の明細に載っている残高と、帳簿の残高を突き合わせる。 */
export function ReconcileTab() {
  const { year, readOnly } = useWorkspace()
  const query = useQuery('reconciliation', null, api.reconciliation)
  return (
    <ScreenPage lead="銀行の明細に載っている残高と、帳簿の残高を突き合わせます。">
      <Loaded query={query}>
        {(report) =>
          !report?.accounts.length ? (
            readOnly ? (
              <Empty title={`${year.year}年度に取り込んだ、残高の載った明細はありません`} />
            ) : (
              <Empty title="残高の載った明細がまだありません">
                <p>銀行の入出金を取り込むと、帳簿の残高と合っているかをここで確かめられます。</p>
                <a className="btn" href={formatHash({ tab: 'services' })}>
                  明細を取り込む
                </a>
              </Empty>
            )
          ) : (
            <div className="stack">
              {report.accounts.map((a) => (
                <AccountPanel key={a.accountRef} account={a} />
              ))}
            </div>
          )
        }
      </Loaded>
    </ScreenPage>
  )
}

function AccountPanel({ account: a }: { account: AccountReconcile }) {
  const rest = a.bookBalance === null ? 0 : a.lastBalance - a.bookBalance - a.draftAmount
  const [parent, name] = splitAccountLabel(a.label)
  const ok = a.balanced && rest === 0 && a.differences.length === 0
  return (
    <Panel
      title={name ?? parent}
      note={
        <span className={ok && a.duplicateDrafts === 0 ? 'badge ok' : 'badge warn'}>
          {!ok
            ? '合っていません'
            : a.duplicateDrafts > 0
              ? '確認待ちに重複があります'
              : a.draftAmount === 0 && a.earlierDrafts === 0
                ? '合っています'
                : a.earlierDrafts === 0
                  ? '確認待ちを確定すると合います'
                  : '前の年度の確認待ちも確定すると合います'}
        </span>
      }
      actions={
        a.accountId !== null && (
          <a
            className="btn btn-sm"
            aria-label={`${name ?? parent}の元帳を見る`}
            href={formatHash({
              tab: 'ledger',
              ledgerAccountId: a.accountId,
              ledgerSubId: a.subAccountId ?? undefined,
            })}
          >
            元帳を見る
          </a>
        )
      }
    >
      <dl className="balance-check">
        <Figure label={`明細の残高（${monthDay(a.lastDate)}）`} value={a.lastBalance} />
        <span aria-hidden>−</span>
        <Figure label="帳簿の残高" value={a.bookBalance} />
        <span aria-hidden>−</span>
        <Figure label="確認待ちの仕訳" value={a.draftAmount} flow />
        <span aria-hidden>＝</span>
        <Figure label="差" value={rest} strong />
      </dl>
      {a.duplicateDrafts > 0 && (
        <Callout
          kind="warn"
          actions={
            <a
              className="btn btn-sm"
              href={formatHash({ tab: 'services', serviceSubId: a.subAccountId ?? undefined })}
            >
              確認待ちを見る
            </a>
          }
        >
          確認待ちのうち{a.duplicateDrafts}
          件は、もう帳簿にある取引と同じようです。「載せない」にしてください（確定すると二重になります）。
        </Callout>
      )}
      {a.unsplitEntries > 0 && a.subAccountId !== null && (
        <Callout
          kind="warn"
          actions={
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => void adopt(a.subAccountId!, name ?? parent)}
            >
              この口座に移す
            </button>
          }
        >
          この口座の明細と同じ取引が{a.unsplitEntries}件、どの口座かを決めていない「{parent}
          」に入っています。
        </Callout>
      )}
      {a.differences.length > 0 && a.accountId !== null && <Differences account={a} />}
      {a.gaps.length > 0 && <Gaps account={a} />}
    </Panel>
  )
}

/** 口座を付けずに入れた仕訳を、明細の口座のものにする。 */
const adopt = (subAccountId: number, name: string) =>
  attempt(async () => {
    const logIds = await api.adoptUnsplit(subAccountId)
    toast(`${logIds.length}件の仕訳を、${name}に移しました`, undoEdits(logIds))
  })

/** @param flow 入金と出金を差し引きした額。出金が多いだけなので、マイナスでも赤くしない。 */
const Figure = ({
  label,
  value,
  strong = false,
  flow = false,
}: {
  label: string
  value: number | null
  strong?: boolean
  flow?: boolean
}) => (
  <div>
    <dt>{label}</dt>
    <dd className={strong && value !== 0 ? 'warn-text' : undefined}>
      {value === null ? '—' : flow ? <Money v={-value} less /> : <Money v={value} />}
    </dd>
  </div>
)

/** 帳簿の側で何が起きていそうか。 */
function causeOf(d: BalanceDifference): string {
  const name =
    d.cause && 'description' in d.cause && d.cause.description ? `「${d.cause.description}」` : ''
  if (d.cause?.kind === 'entry')
    return `明細に無い仕訳${name}が、帳簿にあります（二重の記帳か、別の口座の取引）`
  if (d.cause?.kind === 'raw') return `明細${name}が、仕訳になっていません`
  if (d.cause?.kind === 'unsplit') return `同じ取引の仕訳${name}が、この口座に入っていません`
  if (d.cause?.kind === 'opening')
    return `最初の明細（${monthDay(d.cause.firstDate)}）より前の取引が帳簿に無いか、開始残高が違います`
  return d.amount < 0
    ? '入金の仕訳が重複しているか、出金の仕訳が足りません'
    : '出金の仕訳が重複しているか、入金の仕訳が足りません'
}

/** 古い差から直すと後ろの差も消えることが多いので、はじめは先頭だけを出す。 */
const FIRST = 5

/** 差が生まれた日。元帳のその月を開いて、原因の仕訳を探せるようにする。 */
function Differences({ account: a }: { account: AccountReconcile }) {
  const { setPeriod } = useReportPeriod()
  const [, setRawView] = useKept('raw', RAW_VIEW)
  const [all, setAll] = useState(false)
  const [openId, setOpenId] = useState<number | null>(null)
  const ledger = formatHash({
    tab: 'ledger',
    ledgerAccountId: a.accountId ?? undefined,
    ledgerSubId: a.subAccountId ?? undefined,
  })
  const shown = all ? a.differences : a.differences.slice(0, FIRST)
  const fix = openingFix(a)
  return (
    <>
      <h3>差が生まれたところ</h3>
      <div className="tbl-wrap">
        <table className="tbl">
          <thead>
            <tr>
              <th>日付</th>
              <th className="num">差</th>
              <th style={{ width: '100%' }}>考えられること</th>
              <th aria-label="操作" />
            </tr>
          </thead>
          <tbody>
            {shown.map((d) => {
              const { cause } = d
              return (
                <tr key={d.date ?? 'opening'}>
                  <td className="nowrap">{d.date ? monthDay(d.date) : '期首'}</td>
                  <td className="num">
                    <Money v={d.amount} />
                  </td>
                  <td className="wrap">{(d.date === null && fix?.text) || causeOf(d)}</td>
                  <td className="row-actions">
                    {d.date === null && fix ? (
                      <button type="button" className="btn btn-sm" onClick={() => void fix.apply()}>
                        {fix.action}
                      </button>
                    ) : cause?.kind === 'entry' || cause?.kind === 'unsplit' ? (
                      <button
                        type="button"
                        className="btn-link small"
                        onClick={() => setOpenId(cause.id)}
                      >
                        仕訳を見る
                      </button>
                    ) : cause?.kind === 'raw' ? (
                      <a
                        className="btn-link small"
                        href={formatHash({ tab: 'raw' })}
                        onClick={() => setRawView({ ...RAW_VIEW, q: cause.description ?? '' })}
                      >
                        明細を見る
                      </a>
                    ) : d.date ? (
                      <a
                        className="btn-link small"
                        href={ledger}
                        onClick={() => setPeriod({ month: d.date!.slice(0, 7), upTo: false })}
                      >
                        元帳の{Number(d.date.slice(5, 7))}月を見る
                      </a>
                    ) : (
                      <a
                        className="btn-link small"
                        href={formatHash({ tab: 'settings', settingsSection: 'opening' })}
                      >
                        開始残高を見る
                      </a>
                    )}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      {shown.length < a.differences.length && (
        <button type="button" className="btn-link small" onClick={() => setAll(true)}>
          残りの{a.differences.length - shown.length}件も表示
        </button>
      )}
      {openId !== null && <EntryDrawer id={openId} onClose={() => setOpenId(null)} />}
    </>
  )
}

/** 明細どうしの残高がつながらないところ。取り込んでいない取引がある。 */
function Gaps({ account: a }: { account: AccountReconcile }) {
  return (
    <>
      <h3>
        <Icon name="warn" size={14} /> 取り込んでいない取引がありそうなところ
      </h3>
      <p className="sub small">
        次の明細の前に、まだ取り込んでいない取引があります。その期間の明細をもう一度取り込んでください（取込済みの分は重複しません）。別の口座の明細を取り込んでいたら、「取り込む」の画面で、その回を取り消してください。
      </p>
      <div className="tbl-wrap">
        <table className="tbl">
          <thead>
            <tr>
              <th>日付</th>
              <th style={{ width: '100%' }}>摘要</th>
              <th className="num">入出金</th>
              <th className="num">取引の前の残高</th>
              <th className="num">取引の後の残高</th>
            </tr>
          </thead>
          <tbody>
            {a.gaps.map((g) => (
              <tr key={`${g.date} ${g.balance}`}>
                <td>{monthDay(g.date)}</td>
                <td>{g.description}</td>
                <td className="num">
                  {g.delta > 0 && '+'}
                  <Money v={g.delta} />
                </td>
                <td className="num">
                  <Money v={g.expectedPrevBalance} />
                </td>
                <td className="num">
                  <Money v={g.balance} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  )
}
