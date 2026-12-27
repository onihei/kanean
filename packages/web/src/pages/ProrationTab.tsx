import type { ProrationPayee } from '@kanean/shared'
import { Fragment, useMemo, useState } from 'react'
import { api, type ProrationSettingView, type ProrationSetup } from '../api.js'
import { parseRatio } from '../lib/closing.js'
import { todayIso } from '../lib/date.js'
import { useDraft } from '../lib/draft.js'
import { yen } from '../lib/format.js'
import {
  accountKey,
  accountOptions,
  isPaidFor,
  parseAccountKey,
  useMasters,
  type AccountRef,
} from '../lib/masters.js'
import { useQuery } from '../lib/query.js'
import { useWorkspace } from '../lib/workspace.js'
import { ScreenPage } from '../nav/ScreenPage.js'
import { formatHash, ledgerRoute } from '../nav/route.js'
import { YenCol } from '../ui/cols.js'
import { Icon } from '../ui/Icon.js'
import { Combo } from '../ui/inputs.js'
import { Callout, Loaded, Panel } from '../ui/layout.js'
import { Money } from '../ui/Money.js'
import { SavedCheck } from '../ui/SavedField.js'
import { attempt, toast } from '../ui/overlay.js'

/** 家事按分。家事と兼ねている経費に、事業で使う割合を決めて、期末に家事分を経費から除く。 */
export function ProrationTab() {
  const query = useQuery('proration', null, api.proration)
  return (
    <ScreenPage
      paperTitle="家事按分（事業で使う割合）"
      lead="家賃・電気代・電話代など、家事と兼ねている経費のうち、事業で使った分だけを経費に残します。"
    >
      <Loaded query={query}>{(setup) => <Proration setup={setup} />}</Loaded>
    </ScreenPage>
  )
}

/** 支払先がこの数までなら、はじめから開いておく。 */
const OPEN_UP_TO = 6

/** 割合を打つ前の行。 */
interface Pending extends AccountRef {
  name: string
}

function Proration({ setup: { settings, state, candidates, prior } }: { setup: ProrationSetup }) {
  const { readOnly, year } = useWorkspace()
  const [pending, setPending] = useState<Pending | null>(null)
  /** はじめの開け閉めから変えた科目（設定の id）。 */
  const [toggled, setToggled] = useState<ReadonlySet<number>>(new Set())
  const pendingAmount =
    pending?.subAccountId == null
      ? candidates.find((c) => c.accountId === pending?.accountId)?.amount
      : undefined
  const save = (setting: AccountRef & { businessRatio: number; note?: string | null }) =>
    attempt(() => api.upsertProration(setting))
  const usePrior = () => attempt(api.copyPriorProration, `${year.year - 1}年度の割合を使います`)
  const restore = (s: ProrationSettingView) =>
    attempt(async () => {
      const { id } = await api.upsertProration(s)
      for (const p of s.payees) if (p.businessRatio !== null) await api.setPayeeRatio(id, p)
    })
  const remove = async (s: ProrationSettingView) => {
    if (await attempt(() => api.deleteProration(s.id)))
      toast(`${nameOf(s)}の割合を消しました`, {
        label: '元に戻す',
        onSelect: () => void restore(s),
      })
  }
  const isOpen = (s: ProrationSettingView) => toggled.has(s.id) !== s.payees.length <= OPEN_UP_TO
  const toggle = ({ id }: ProrationSettingView) =>
    setToggled(
      (ids) => new Set(ids.has(id) ? [...ids].filter((other) => other !== id) : [...ids, id]),
    )
  const choose = (next: Pending) => {
    // すでに割合を決めた科目なら、その行を直してもらう。
    if (settings.some((s) => accountKey(s) === accountKey(next)))
      toast(`${next.name}は表にあります`)
    else setPending(next)
  }

  if (year.filedElsewhere && settings.length === 0 && state.bookedAmount === null)
    return <MovedAlready />

  return (
    <div className="stack">
      {year.filedElsewhere && <MovedAlready />}
      {!readOnly && !year.filedElsewhere && prior.length > 0 && !pending && (
        <Callout
          kind="info"
          actions={
            <button type="button" className="btn btn-sm btn-primary" onClick={usePrior}>
              同じ割合を使う
            </button>
          }
        >
          {year.year - 1}年度は {prior.map((p) => `${nameOf(p)} ${p.businessRatio}%`).join('、')}{' '}
          でした。
        </Callout>
      )}
      <Panel
        title="事業で使う割合"
        note="毎日の仕訳は全額で入れておき、期末にまとめて家事分を除きます"
        flush
      >
        <div className="tbl-wrap">
          <table className="tbl fixed proration">
            <colgroup>
              <col style={{ width: 196 }} />
              <YenCol least="106px" values={settings.map((s) => s.expenseAmount)} />
              <col style={{ width: 118 }} />
              <YenCol
                least="106px"
                values={settings.map((s) => s.expenseAmount - s.householdAmount)}
              />
              <YenCol least="128px" values={settings.map((s) => s.householdAmount)} />
              <col />
              <col className="menu" />
            </colgroup>
            <thead>
              <tr>
                <th>経費の科目</th>
                <th className="num">{year.year}年の額</th>
                <th>事業で使う割合</th>
                <th className="num">経費に残す額</th>
                <th className="num">除く額（家事分）</th>
                <th title="税務署に聞かれたときに答えられるように、残しておきます">割合の決め方</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {settings.map((s) => (
                <Fragment key={s.id}>
                  <tr>
                    <td title={nameOf(s)}>
                      <span className="twist-name">
                        {hasPayees(s) ? (
                          <button
                            type="button"
                            className="twist"
                            aria-expanded={isOpen(s)}
                            aria-label={`${nameOf(s)}の支払先`}
                            onClick={() => toggle(s)}
                          >
                            <Icon name="right" />
                          </button>
                        ) : (
                          <span className="twist" />
                        )}
                        <a
                          className="plain ellipsis"
                          href={formatHash(ledgerRoute('proration', s))}
                        >
                          {nameOf(s)}
                        </a>
                        {hasPayees(s) && !isOpen(s) && (
                          <span className="muted small ellipsis">支払先{s.payees.length}件</span>
                        )}
                      </span>
                    </td>
                    <td className="num">
                      <Money v={s.expenseAmount} zero="0" />
                    </td>
                    <td>
                      <RatioInput
                        name={nameOf(s)}
                        value={s.businessRatio}
                        disabled={readOnly}
                        onSave={(businessRatio, typed) =>
                          save({ ...s, businessRatio, note: s.note ?? typed })
                        }
                      />
                    </td>
                    <td className="num">
                      <Money v={s.expenseAmount - s.householdAmount} zero="0" />
                    </td>
                    <td className="num">
                      <Money v={s.householdAmount} zero="0" />
                    </td>
                    <td>
                      <NoteInput
                        name={nameOf(s)}
                        value={s.note ?? ''}
                        disabled={readOnly}
                        onSave={(note) => save({ ...s, note })}
                      />
                    </td>
                    <td className="row-actions">
                      {!readOnly && (
                        <button
                          type="button"
                          className="btn btn-sm btn-icon btn-ghost"
                          aria-label={`${nameOf(s)}の割合を消す`}
                          onClick={() => void remove(s)}
                        >
                          <Icon name="trash" />
                        </button>
                      )}
                    </td>
                  </tr>
                  {hasPayees(s) &&
                    isOpen(s) &&
                    s.payees.map((p) => (
                      <PayeeRow key={`${p.counterpartyId} ${p.name}`} payee={p} setting={s} />
                    ))}
                  {remarks(s).length > 0 && (
                    <tr className="payee">
                      <td colSpan={7} className="remark">
                        <span className="twist" />
                        {remarks(s).join('。')}
                      </td>
                    </tr>
                  )}
                </Fragment>
              ))}
              {pending && (
                <tr>
                  <td>
                    <span className="twist" />
                    {pending.name}
                  </td>
                  <td className="num">
                    {pendingAmount !== undefined && <Money v={pendingAmount} zero="0" />}
                  </td>
                  <td>
                    <RatioInput
                      key={accountKey(pending)}
                      name={pending.name}
                      value={null}
                      autoFocus
                      onSave={async (businessRatio, typed) => {
                        if (await save({ ...pending, businessRatio, note: typed })) setPending(null)
                      }}
                    />
                  </td>
                  <td colSpan={3} className="muted">
                    例 40、16/40。仕事だけの支払先は、このあと外せます
                  </td>
                  <td className="row-actions">
                    <button
                      type="button"
                      className="btn btn-sm btn-icon btn-ghost"
                      aria-label="追加をやめる"
                      onClick={() => setPending(null)}
                    >
                      <Icon name="x" />
                    </button>
                  </td>
                </tr>
              )}
              {settings.length === 0 && !pending && (
                <tr>
                  <td colSpan={7} className="muted">
                    まだ決めていません。下の候補か、科目の名前から足してください。
                  </td>
                </tr>
              )}
            </tbody>
            {settings.length > 1 && (
              <tfoot>
                <tr className="total">
                  <td>合計</td>
                  <td className="num">
                    <Money v={settings.reduce((t, s) => t + s.expenseAmount, 0)} />
                  </td>
                  <td />
                  <td className="num">
                    <Money
                      v={settings.reduce((t, s) => t + s.expenseAmount - s.householdAmount, 0)}
                    />
                  </td>
                  <td className="num">
                    <Money v={settings.reduce((t, s) => t + s.householdAmount, 0)} />
                  </td>
                  <td colSpan={2} />
                </tr>
              </tfoot>
            )}
          </table>
        </div>
        {!readOnly && !year.filedElsewhere && (
          <AddRow
            candidates={candidates.filter((c) => c.accountId !== pending?.accountId)}
            onChoose={choose}
          />
        )}
      </Panel>
      {(state.count > 0 || state.bookedAmount !== null) && <Booking state={state} />}
    </div>
  )
}

/** 前の会計ソフトで申告した年度では、按分の仕訳はもう移してある。 */
function MovedAlready() {
  const { year } = useWorkspace()
  return (
    <Callout kind="info">
      {year.year}
      年分は、前の会計ソフトで申告ずみです。家事分を除く仕訳は、移した仕訳に入っているので、ここでは何もしません。割合は
      {year.year + 1}年度から決めます。
    </Callout>
  )
}

/** 支払先ごとに見せるか。1つだけなら科目の行と同じなので、見せない。 */
const hasPayees = ({ payees }: ProrationSettingView): boolean =>
  payees.length > 1 || payees.some((p) => p.businessRatio !== null || p.onlyBusiness)

/** 割合を掛けただけの額にならないわけ。 */
function remarks({
  accountName,
  householdAmount: household,
  removedAmount: removed,
  settledAmount: settled,
}: ProrationSettingView): string[] {
  return [
    ...(removed > 0
      ? [
          removed >= household
            ? `家事分の${yen(removed)}は、もう仕訳で事業主貸に移してあります`
            : `家事分のうち${yen(removed)}は、もう仕訳で事業主貸に移してあります。期末に入れるのは、残りの${yen(household - removed)}です`,
        ]
      : []),
    ...(settled > 0
      ? [
          `${accountName}のうち${yen(settled)}は、入力したときに家事分を分けてあるので、割合を掛けていません`,
        ]
      : []),
  ]
}

/** 科目の中の、支払先ごとの行。仕事だけに使うものを外したり、支払先だけの割合にしたりできる。 */
function PayeeRow({ payee: p, setting }: { payee: ProrationPayee; setting: ProrationSettingView }) {
  const { readOnly } = useWorkspace()
  const set = (businessRatio: number | null) =>
    attempt(() => api.setPayeeRatio(setting.id, { ...p, businessRatio }))
  const ratio = p.businessRatio ?? (p.onlyBusiness ? 100 : setting.businessRatio)
  return (
    <tr className="payee">
      <td title={`${p.name}（${p.count}回）`}>
        <span className="twist" />
        {p.name}
      </td>
      <td className="num">
        <Money v={p.amount} zero="0" />
      </td>
      <td className={p.businessRatio === null && !p.onlyBusiness ? 'inherited' : undefined}>
        <RatioInput
          name={p.name}
          value={ratio}
          disabled={readOnly}
          onSave={set}
          onClear={() => set(null)}
        />
      </td>
      <td className="num">
        <Money v={p.amount - p.householdAmount} zero="0" />
      </td>
      <td className="num">
        <Money v={p.householdAmount} zero="0" />
      </td>
      <td>
        <label className="check">
          <SavedCheck
            aria-label={`${p.name}は仕事だけに使う`}
            checked={ratio === 100 && (p.onlyBusiness || p.businessRatio !== null)}
            disabled={readOnly}
            onSave={(only) =>
              set(p.onlyBusiness ? (only ? null : setting.businessRatio) : only ? 100 : null)
            }
          />
          仕事だけに使う
        </label>
      </td>
      <td className="row-actions">
        {p.businessRatio !== null && p.businessRatio !== 100 && !p.onlyBusiness && !readOnly && (
          <button
            type="button"
            className="btn btn-sm btn-icon btn-ghost"
            aria-label={`${p.name}を${setting.accountName}の割合に戻す`}
            title={`${setting.accountName}の割合に戻す`}
            onClick={() => void set(null)}
          >
            <Icon name="undo" />
          </button>
        )}
      </td>
    </tr>
  )
}

const nameOf = ({
  accountName,
  subAccountName,
}: Pick<ProrationSettingView, 'accountName' | 'subAccountName'>): string =>
  subAccountName ? `${accountName} ／ ${subAccountName}` : accountName

/** 割合の欄。「40」でも「16/40」でも打てる。比で打ったら、その式を決め方の欄に残せるよう typed で渡す。 */
function RatioInput({
  name,
  value,
  autoFocus,
  disabled,
  onSave,
  onClear,
}: {
  name: string
  value: number | null
  autoFocus?: boolean
  disabled?: boolean
  onSave: (ratio: number, typed: string | null) => Promise<unknown>
  /** 空にしたとき。無ければ、もとの割合に戻す。 */
  onClear?: () => Promise<unknown>
}) {
  const { shown, edited, edit, drop } = useDraft(value === null ? '' : String(value))
  const [bad, setBad] = useState(false)
  const commit = async () => {
    if (!edited) return
    if (shown.trim() === '') {
      drop()
      return void onClear?.()
    }
    const ratio = parseRatio(shown)
    setBad(ratio === null)
    if (ratio === null) return
    if (ratio === value) return drop()
    await onSave(ratio, /[/／÷]/.test(shown) ? shown.normalize('NFKC').trim() : null)
  }
  return (
    <span className="with-suffix ratio">
      <input
        autoFocus={autoFocus}
        aria-label={`${name}の事業で使う割合`}
        aria-invalid={bad || undefined}
        title={bad ? '0〜100 の数か、16/40 のような比で入れてください' : undefined}
        className="num"
        inputMode="decimal"
        autoComplete="off"
        disabled={disabled}
        value={shown}
        onFocus={(e) => e.currentTarget.select()}
        onChange={(e) => {
          edit(e.target.value)
          setBad(false)
        }}
        onBlur={() => void commit()}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return
          if (e.key === 'Enter') void commit()
          if (e.key === 'Escape') {
            drop()
            setBad(false)
          }
        }}
      />
      %
    </span>
  )
}

function NoteInput({
  name,
  value,
  disabled,
  onSave,
}: {
  name: string
  value: string
  disabled: boolean
  onSave: (note: string | null) => Promise<unknown>
}) {
  const { shown, edited, edit } = useDraft(value)
  return (
    <input
      className="note-input"
      aria-label={`${name}の割合の決め方`}
      placeholder={disabled ? '' : '例 仕事部屋16㎡ ÷ 自宅40㎡'}
      disabled={disabled}
      title={shown || undefined}
      value={shown}
      onChange={(e) => edit(e.target.value)}
      onBlur={() => {
        if (edited) void onSave(shown.trim() || null)
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && !e.nativeEvent.isComposing) e.currentTarget.blur()
      }}
    />
  )
}

/** 科目を足す。金額があって割合が決まっていないものを、先に候補として見せる。 */
function AddRow({
  candidates,
  onChoose,
}: {
  candidates: ProrationSetup['candidates']
  onChoose: (next: Pending) => void
}) {
  const masters = useMasters()
  const expenseAccounts = useMemo(
    () => accountOptions(masters, (a) => a.section === '経費' && isPaidFor(a)),
    [masters],
  )
  return (
    <div className="add-row">
      <Combo
        aria-label="科目を足す"
        placeholder="科目を足す"
        value={null}
        options={expenseAccounts}
        onChange={(key) => {
          const option = expenseAccounts.find((o) => o.key === key)
          if (key && option) onChoose({ ...parseAccountKey(key), name: option.label })
        }}
      />
      {candidates.length > 0 && <span className="muted small">割合を決めていない経費:</span>}
      {candidates.map((c) => (
        <button
          key={c.accountId}
          type="button"
          className="chip small"
          onClick={() =>
            onChoose({ accountId: c.accountId, subAccountId: null, name: c.accountName })
          }
        >
          {c.accountName} <span className="muted num">{yen(c.amount)}</span>
        </button>
      ))}
    </div>
  )
}

/** 期末の仕訳が入っているか。 */
function Booking({
  state: { count, amount, bookedAmount, upToDate },
}: {
  state: ProrationSetup['state']
}) {
  const { readOnly, year } = useWorkspace()
  const account = useMasters().accounts.find((a) => a.name === '事業主貸')
  if (upToDate) {
    return (
      <Callout
        kind="ok"
        actions={
          account && (
            <a
              className="btn btn-sm"
              href={formatHash(
                ledgerRoute('proration', { accountId: account.id, subAccountId: null }),
              )}
            >
              仕訳を見る
            </a>
          )
        }
      >
        {year.year}年12月31日の仕訳で、家事分の{yen(amount)}を経費から除いてあります。
      </Callout>
    )
  }
  return (
    <Callout
      kind={bookedAmount === null ? 'info' : 'warn'}
      actions={
        !readOnly && (
          <button
            type="button"
            className="btn btn-sm btn-primary"
            onClick={() => void attempt(api.postProration, '家事按分の仕訳を入れました')}
          >
            {bookedAmount === null ? '仕訳を入れる' : '入れ直す'}
          </button>
        )
      }
    >
      {bookedAmount === null
        ? `12月31日の日付で、${count}件・${yen(amount)}を事業主貸に振り替えます。${todayIso() <= year.endDate ? '12月までの経費がそろってから入れます（あとから入れ直せます）。' : ''}`
        : bookedAmount === amount
          ? '経費の部門か税区分が変わりました。按分の仕訳を入れ直してください。'
          : `経費か割合が変わりました。いま入っている仕訳は${yen(bookedAmount)}、計算し直すと${yen(amount)}です。`}
    </Callout>
  )
}
