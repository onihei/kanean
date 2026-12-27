import { useState, type ReactNode } from 'react'
import type { UnmarkedWithholding } from '@kanean/shared'
import { api, type IncomeTaxReturn } from '../../api.js'
import { todayIso } from '../../lib/date.js'
import { yen } from '../../lib/format.js'
import { useOpenUnnamed } from '../../lib/journal.js'
import { accountKey, useMasters, type AccountRef } from '../../lib/masters.js'
import { useWorkspace } from '../../lib/workspace.js'
import { formatHash } from '../../nav/route.js'
import { Callout, Panel } from '../../ui/layout.js'
import { Money } from '../../ui/Money.js'
import { attempt, toast } from '../../ui/overlay.js'
import { EntryDrawer } from '../EntryDrawer.js'
import { undoEdits } from '../undo.js'
import { WithheldSaleDialog } from './WithheldSaleDialog.js'

/** 源泉徴収された所得税を入れる補助科目。 */
function useWithheldAccount(): AccountRef | null {
  const { accounts, subAccounts } = useMasters()
  const draw = accounts.find((a) => a.name === '事業主貸')
  const sub = subAccounts.find((s) => s.accountId === draw?.id && s.name === '源泉所得税')
  return sub ? { accountId: sub.accountId, subAccountId: sub.id } : null
}

/** 第二表の「所得の内訳」。支払者ごとの収入と源泉徴収。 */
export function Withheld({ report }: { report: IncomeTaxReturn }) {
  const { readOnly } = useWorkspace()
  const [adding, setAdding] = useState(false)
  const account = useWithheldAccount()
  const openUnnamed = useOpenUnnamed()
  const { incomeDetail } = report
  const nothing =
    incomeDetail.length === 0 &&
    report.unmarkedWithholding.length === 0 &&
    report.priorWithholding === 0 &&
    report.expectedWithholding.length === 0
  return (
    <Panel
      title="源泉徴収された売上"
      note="第二表の「所得の内訳」になります"
      actions={
        !readOnly && (
          <button type="button" className="btn btn-sm" onClick={() => setAdding(true)}>
            売上を入れる
          </button>
        )
      }
      flush
    >
      {report.unmarkedWithholding.length > 0 && (
        <Unmarked found={report.unmarkedWithholding} account={account} />
      )}
      {nothing && (
        <p className="panel-note muted">
          ありません。原稿料や報酬で、所得税を差し引いて振り込まれたものがあれば入れてください。
        </p>
      )}
      {incomeDetail.length > 0 && (
        <div className="tbl-wrap">
          <table className="tbl">
            <thead>
              <tr>
                <th>取引先</th>
                <th className="num">売上</th>
                <th className="num">源泉徴収</th>
              </tr>
            </thead>
            <tbody>
              {incomeDetail.map((d) => (
                <tr key={d.counterpartyId ?? 'none'}>
                  <td>
                    {d.payerName ?? (
                      <Unnamed
                        onOpen={
                          account && !readOnly ? () => openUnnamed(accountKey(account)) : undefined
                        }
                      />
                    )}
                    {!d.payerAddress && d.counterpartyId !== null && (
                      <span className="muted small">
                        {'　'}所在地がまだ入っていません（第二表に書く欄があります）
                      </span>
                    )}
                  </td>
                  <td className="num">
                    <Money v={d.revenue} />
                  </td>
                  <td className="num">
                    <Money v={d.withholding} />
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="total">
                <td>
                  合計
                  {account && (
                    <a
                      className="small beside"
                      href={formatHash({
                        tab: 'incometax',
                        ledgerAccountId: account.accountId,
                        ledgerSubId: account.subAccountId!,
                      })}
                    >
                      元帳を見る
                    </a>
                  )}
                </td>
                <td className="num">
                  <Money v={incomeDetail.reduce((s, d) => s + d.revenue, 0)} />
                </td>
                <td className="num">
                  <Money v={incomeDetail.reduce((s, d) => s + d.withholding, 0)} />
                </td>
              </tr>
            </tfoot>
          </table>
        </div>
      )}
      <AcrossYears report={report} />
      {adding && <WithheldSaleDialog onClose={() => setAdding(false)} />}
    </Panel>
  )
}

/** 額が源泉徴収の計算と合うのに、ほかの科目に入っている行。 */
function Unmarked({
  found,
  account,
}: {
  found: readonly UnmarkedWithholding[]
  account: AccountRef | null
}) {
  const { readOnly } = useWorkspace()
  const { accounts } = useMasters()
  const [openId, setOpenId] = useState<number | null>(null)
  const ids = found.flatMap((f) => f.entryIds)
  const names = [
    ...new Set(found.map((f) => accounts.find((a) => a.id === f.accountId)?.name)),
  ].join('・')
  const mark = () =>
    attempt(async () => {
      const logIds: number[] = []
      for (const { accountId, subAccountId, entryIds } of found) {
        const { logIds: done } = await api.bulkEdit({
          ids: entryIds,
          account: { from: { accountId, subAccountId }, to: account! },
          note: '源泉徴収された所得税にした',
        })
        logIds.push(...done)
      }
      toast(`${logIds.length}件を、源泉徴収された所得税にしました`, undoEdits(logIds))
    })
  return (
    <div className="panel-note">
      <Callout
        kind="warn"
        actions={
          <>
            <button type="button" className="btn btn-sm" onClick={() => setOpenId(ids[0])}>
              仕訳を見る
            </button>
            {account && !readOnly && (
              <button type="button" className="btn btn-sm" onClick={() => void mark()}>
                源泉所得税にする
              </button>
            )}
          </>
        }
      >
        {names}に入れた{yen(found.reduce((sum, f) => sum + f.amount, 0))}（{ids.length}
        件）は、額が源泉徴収の計算と合います。源泉徴収された所得税なら、「源泉所得税」にすると税額から差し引けます。
      </Callout>
      {openId !== null && (
        <EntryDrawer id={openId} ids={ids} onMove={setOpenId} onClose={() => setOpenId(null)} />
      )}
    </div>
  )
}

/** 売上の年と入金の年が違う分。差し引くのは、売上の年の申告。 */
function AcrossYears({
  report: { year, priorWithholding: prior, laterWithholding: later, expectedWithholding: expected },
}: {
  report: IncomeTaxReturn
}) {
  const { readOnly, year: shown } = useWorkspace()
  // 年が終わるまでは、入金を待てばよい。
  const waiting = todayIso() > shown.endDate ? expected : []
  const ours = waiting.filter((e) => !e.invoiced)
  const mark = () =>
    attempt(async () => {
      const { logIds } = await api.markExpectedWithholding()
      toast(`売上の仕訳${logIds.length}件に、源泉徴収を入れました`, undoEdits(logIds))
    })
  const notes: ReactNode[] = []
  if (prior > 0) {
    notes.push(
      <p key="prior" className="small">
        {year}年の入金で引かれた{yen(prior)}は、{year - 1}
        年の売上の分なので、ここには入れていません。{year - 1}
        年分の申告で差し引いていなければ、期限から5年以内なら「更正の請求」で取り戻せます。
      </p>,
    )
  }
  if (later > 0) {
    notes.push(
      <p key="later" className="small">
        {year + 1}年の入金で引かれた{yen(later)}は、{year}年の売上の分なので、入れてあります。
      </p>,
    )
  }
  if (waiting.length > 0) {
    const total = (key: 'receivable' | 'withholding') =>
      yen(waiting.reduce((sum, e) => sum + e[key], 0))
    notes.push(
      <Callout
        key="expected"
        kind="info"
        actions={
          !readOnly &&
          ours.length > 0 && (
            <button type="button" className="btn btn-sm" onClick={() => void mark()}>
              売上の仕訳に入れる
            </button>
          )
        }
      >
        入金を待っている売上{total('receivable')}（
        {[...new Set(waiting.map((e) => e.payerName))].join('・')}）からも、{total('withholding')}
        が源泉徴収されるはずです。入金を取り込めば、{year}年分に入ります。
        {ours.length > 0 && '入金より先に申告するなら、いま入れておけます。'}
      </Callout>,
    )
  }
  return notes.length > 0 && <div className="panel-note stack tight">{notes}</div>
}

const Unnamed = ({ onOpen }: { onOpen?: () => void }) => (
  <>
    <span className="warn-text">取引先が分かりません</span>
    {onOpen && (
      <button type="button" className="btn btn-sm inline-action" onClick={onOpen}>
        まとめて付ける
      </button>
    )}
  </>
)
