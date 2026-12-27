import { splitAccountLabel, wideKana } from '@kanean/shared'
import { useEffect, useMemo, useRef, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import type { DraftSuggestion, DraftView, LinkedService } from '../../api.js'
import { monthDay } from '../../lib/date.js'
import { yenText } from '../../lib/format.js'
import { accountKey, accountOptions, isPaidFor, tradeOf, useMasters } from '../../lib/masters.js'
import { flowLabel, flowOf, inlineLines, isUndecided, reviewState } from '../../lib/review.js'
import { YenCol } from '../../ui/cols.js'
import { Icon, type IconName } from '../../ui/Icon.js'
import { Combo, type ComboOption } from '../../ui/inputs.js'
import { Money } from '../../ui/Money.js'
import { Menu, type MenuItem } from '../../ui/overlay.js'
import { AccountName } from '../JournalTable.js'
import { TaxCategorySelect } from '../TaxCategorySelect.js'
import type { Act, Review } from './useReview.js'

const TOP_COUNT = 6
/** 片づけた行を一覧に残しておく時間。 */
const SWEEP_AFTER = 2500

/** 科目の候補。何も打たずに開いたときは、私用の科目とよく使う科目（top）を先に出す。 */
export interface FlowAccounts {
  options: readonly ComboOption[]
  top: readonly ComboOption[]
}

/** 出金と入金で分けた、科目の候補。 */
export function useFlowAccounts(): Record<'in' | 'out', FlowAccounts> {
  const masters = useMasters()
  return useMemo(() => {
    const { accounts } = masters
    const of = (flow: 'in' | 'out'): FlowAccounts => {
      const personal = accounts.find((a) => a.name === (flow === 'in' ? '事業主借' : '事業主貸'))
      const options = accountOptions(masters, undefined, flow).map((o) =>
        o.key === String(personal?.id)
          ? { ...o, hint: `私用の${flow === 'in' ? '入金' : '支払い'}` }
          : o,
      )
      const used = accounts
        .filter(
          (a) =>
            a.usedCount > 0 && tradeOf(a) === (flow === 'in' ? 'sale' : 'purchase') && isPaidFor(a),
        )
        .sort((a, b) => b.usedCount - a.usedCount)
        .slice(0, TOP_COUNT)
      return {
        options,
        top: [personal, ...used].flatMap((a) => options.find((o) => o.key === String(a?.id)) ?? []),
      }
    }
    return { in: of('in'), out: of('out') }
  }, [masters])
}

/** 確認待ちの一覧。1行の中で科目を決めて確定できる。 */
export function ReviewTable({
  drafts,
  review,
  services,
  year,
  oneAccount,
  checked,
  onCheck,
  onOpen,
  onRule,
  onSplit,
  onAddCard,
}: {
  drafts: readonly DraftView[]
  review: Review
  services: readonly LinkedService[]
  year: number
  /** 1つの口座に絞っている。行ごとに口座名を書かない。 */
  oneAccount: boolean
  checked: ReadonlySet<number>
  onCheck: (ids: readonly number[], on: boolean) => void
  /** 仕訳の詳細を開く。 */
  onOpen: (id: number) => void
  /** この明細から自動仕訳ルールを作る。 */
  onRule: (draft: DraftView) => void
  /** 科目を分けて入れる画面を開く。 */
  onSplit: (draft: DraftView, how: 'withheld' | 'again') => void
  /** 引き落としのあったカードを、口座・カードに追加する。 */
  onAddCard: (card: string) => void
}) {
  const box = useRef<HTMLDivElement>(null)
  const accounts = useFlowAccounts()
  const waiting = drafts.filter((d) => !review.done.has(d.id))
  const checkable = waiting.filter((d) => !d.suggestion)
  const all = checkable.length > 0 && checkable.every((d) => checked.has(d.id))
  const engaged = useSweep(box, review)
  // 「元に戻す」や ⌘Z で戻した行が確認待ちに戻ったら、焦点をその行に置く。続けて直せる。
  useEffect(() => {
    const undone = review.undone.current
    const row =
      undone &&
      waiting.find((d) => d.id === undone.id || (d.rawId !== null && d.rawId === undone.rawId))
    if (!row) return
    review.undone.current = null
    // 絞り込みで隠れていた行が、検索欄に打っている途中で現れることがある。打っている欄からは焦点を奪わない。
    const at = document.activeElement
    const elsewhere =
      at !== null && !box.current?.contains(at) && at.matches('input, select, textarea')
    if (!elsewhere && !document.querySelector('dialog[open]'))
      focusRow(box.current, row.id, 'account')
  })

  /** 片づけたら、次の行の同じ場所へ進む。下に残っていなければ、上の行へ戻る。 */
  const accept = (d: DraftView, from: 'account' | 'button') => {
    const at = waiting.indexOf(d)
    const next = waiting[at + 1] ?? waiting[at - 1]
    void review.accept(d)
    requestAnimationFrame(() =>
      next ? focusRow(box.current, next.id, from) : box.current?.focus(),
    )
  }
  const act = (d: DraftView, from: 'account' | 'button') => {
    const s = d.suggestion
    if (s?.kind === 'split' && !s.ready) onSplit(d, s.reason === 'withheld' ? 'withheld' : 'again')
    else accept(d, from)
  }
  const move = (d: DraftView, by: number) => {
    const next = waiting[waiting.indexOf(d) + by]
    if (next) focusRow(box.current, next.id, 'account')
  }

  return (
    <div
      ref={box}
      tabIndex={-1}
      className="tbl-wrap sticky-head"
      {...engaged}
      onKeyDownCapture={(e) => {
        engaged.onKeyDownCapture()
        // Enter を押したままにしても、続けて確定しない。
        if (e.repeat && e.key === 'Enter') {
          e.preventDefault()
          e.stopPropagation()
        }
      }}
    >
      <table className="tbl fixed review">
        <colgroup>
          <col style={{ width: 38 }} />
          <col style={{ width: 58 }} />
          <col />
          <YenCol least="104px" values={drafts.map(amountOf)} />
          <col style={{ width: 268 }} />
          <col style={{ width: 114 }} />
        </colgroup>
        <thead>
          <tr>
            <th className="center">
              <input
                type="checkbox"
                aria-label="表示中の仕訳をすべて選ぶ"
                checked={all}
                disabled={checkable.length === 0}
                onChange={(e) =>
                  onCheck(
                    checkable.map((d) => d.id),
                    e.target.checked,
                  )
                }
              />
            </th>
            <th>日付</th>
            <th>摘要</th>
            <th className="num">金額</th>
            <th>
              科目<span className="th-note">Enter で決め、もう一度で確定</span>
            </th>
            <th aria-label="操作" />
          </tr>
        </thead>
        <tbody>
          {drafts.map((d) => {
            const service = services.find((s) => s.subAccountId === d.lines[0]?.subAccountId)
            const flow = flowOf(d)
            const state = reviewState(d)
            const lines = inlineLines(d)
            const error = review.errors.get(d.id)
            const settled = review.done.get(d.id)
            if (settled) {
              return (
                <DoneRow
                  key={d.id}
                  draft={d}
                  act={settled}
                  service={service}
                  from={oneAccount ? '' : service?.name}
                  year={year}
                  onUndo={() => void review.undoRow(d)}
                />
              )
            }
            return (
              <tr
                key={d.id}
                data-entry={d.id}
                className={checked.has(d.id) ? 'selected' : undefined}
              >
                <td className="center">
                  <input
                    type="checkbox"
                    aria-label={`${nameOf(d)}を選ぶ`}
                    checked={checked.has(d.id)}
                    disabled={!!d.suggestion}
                    onChange={(e) => onCheck([d.id], e.target.checked)}
                  />
                </td>
                <MovementCells draft={d} service={service} year={year} onOpen={() => onOpen(d.id)}>
                  {error ? (
                    <div className="second error-text ellipsis" title={error}>
                      {error}
                    </div>
                  ) : (
                    <Origin
                      draft={d}
                      from={oneAccount ? '' : (service?.name ?? fromOf(d))}
                      state={state}
                    />
                  )}
                </MovementCells>
                <td>
                  {d.suggestion ? (
                    <Suggestion
                      s={d.suggestion}
                      flow={flow}
                      onOpen={onOpen}
                      onDismiss={() => review.dismiss(d)}
                    />
                  ) : lines ? (
                    <>
                      <Combo
                        aria-label={`${nameOf(d)}の科目`}
                        aria-invalid={error ? true : undefined}
                        className={state === 'choose' ? 'wanted' : undefined}
                        placeholder="科目を選ぶ"
                        value={isUndecided(d) ? null : accountKey(lines.counter)}
                        // カードや通販の返金は、買ったときの科目を減らす。
                        {...accounts[service?.kind && service.kind !== 'bank' ? 'out' : flow]}
                        onChange={(key) => key && review.setAccount([d], key)}
                        // 1回目の Enter で科目を選び、2回目で確定して次の行へ
                        onEnter={(chose) => !chose && state !== 'choose' && accept(d, 'account')}
                        onKeyDown={(e) => {
                          if (!e.altKey || (e.key !== 'ArrowDown' && e.key !== 'ArrowUp')) return
                          e.preventDefault()
                          move(d, e.key === 'ArrowDown' ? 1 : -1)
                        }}
                      />
                      <div className="second">
                        {state === 'choose' && d.card && (
                          <button
                            type="button"
                            className="btn-link small"
                            aria-label={`${d.card}の明細を取り込む`}
                            onClick={() => onAddCard(d.card!)}
                          >
                            カードの明細を取り込む
                          </button>
                        )}
                        {state !== 'choose' && (
                          <TaxCategorySelect
                            className="quiet"
                            aria-label={`${nameOf(d)}の税区分`}
                            date={d.entryDate}
                            account={lines.counter}
                            value={lines.counter.taxCategoryId}
                            onChange={(id) => review.setTax(d, id)}
                          />
                        )}
                      </div>
                    </>
                  ) : (
                    <EntrySummary draft={d} onOpen={() => onOpen(d.id)} />
                  )}
                </td>
                <td className="row-actions">
                  <button
                    type="button"
                    className={state === 'ready' ? 'btn btn-sm accept strong' : 'btn btn-sm accept'}
                    disabled={state === 'choose'}
                    aria-label={`${nameOf(d)}を${acceptLabel(d.suggestion)}`}
                    // キーで押したときは、次の行の科目の欄へ進む（候補の行を1つ通っても、科目を選ぶ流れに戻れる）。
                    onClick={(e) => act(d, e.detail === 0 ? 'account' : 'button')}
                  >
                    {acceptLabel(d.suggestion)}
                  </button>
                  <Menu
                    className="btn btn-icon btn-sm btn-ghost"
                    label={`${nameOf(d)}のその他の操作`}
                    align="right"
                    button={<Icon name="more" />}
                    items={menuOf(d, review, onOpen, onRule, onSplit)}
                  />
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

/**
 * 片づけた行を、手が離れてから外す。行を外すと下の行が上がってくるので、
 * ポインタが一覧の上にある間と、キーで一覧を進んでいる間は動かさない。
 */
function useSweep(box: React.RefObject<HTMLDivElement | null>, review: Review) {
  const hand = useRef<'pointer' | 'keys' | null>(null)
  const latest = useRef(review)
  latest.current = review
  const { done } = review
  useEffect(() => {
    if (done.size === 0) return
    const timer = setInterval(() => {
      const left = box.current?.querySelector('tr[data-entry]:not(.done)')
      if (hand.current === null || !left) slideUp(box.current, () => latest.current.sweep())
    }, SWEEP_AFTER)
    return () => clearInterval(timer)
  }, [box, done])
  return {
    onPointerMove: () => {
      hand.current = 'pointer'
    },
    onPointerLeave: () => {
      if (hand.current === 'pointer') hand.current = null
    },
    onKeyDownCapture: () => {
      hand.current = 'keys'
    },
    onBlur: (e: React.FocusEvent<HTMLElement>) => {
      if (hand.current === 'keys' && !e.currentTarget.contains(e.relatedTarget)) hand.current = null
    },
  }
}

/** 行を外し、残りの行を空いた分だけ滑らせて詰める（一瞬で詰めると、見ていた行を見失う）。 */
function slideUp(box: HTMLElement | null, remove: () => void): void {
  const rows = () => [...(box?.querySelectorAll<HTMLElement>('tr[data-entry]') ?? [])]
  const before = new Map(rows().map((r) => [r.dataset.entry, r.getBoundingClientRect().top]))
  flushSync(remove)
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
  for (const row of rows()) {
    const top = row.getBoundingClientRect().top
    if (top > window.innerHeight) break
    const moved = (before.get(row.dataset.entry) ?? top) - top
    if (moved !== 0)
      row.animate([{ transform: `translateY(${moved}px)` }, { transform: 'none' }], {
        duration: 180,
        easing: 'ease-out',
      })
  }
}

/** ボタンや欄を読み上げるときの、行の名前。同じ摘要の行があっても区別できるように日付を付ける。 */
const nameOf = (d: DraftView): string =>
  `${monthDay(d.entryDate)} ${d.description || '摘要のない仕訳'}`

/** 明細から来た仕訳なら、明細に載っている額（源泉徴収された売上では、売上の額と違う）。1行目が明細の口座。 */
const amountOf = (d: DraftView): number =>
  d.rawId !== null && d.lines[0]
    ? d.lines[0].amount
    : d.lines.reduce((sum, l) => (l.side === 'debit' ? sum + l.amount : sum), 0)

/** 日付・摘要・金額の列。片づけたあとも同じ形のまま残し、行が動いて見えないようにする。 */
function MovementCells({
  draft: d,
  service,
  year,
  onOpen,
  children,
}: {
  draft: DraftView
  service?: LinkedService
  year: number
  onOpen?: () => void
  children: ReactNode
}) {
  const flow = flowOf(d)
  const imported = d.rawId !== null && d.source !== 'transfer'
  const text = wideKana(d.description ?? '') || '（摘要なし）'
  return (
    <>
      <td className="sub">
        {monthDay(d.entryDate)}
        {Number(d.entryDate.slice(0, 4)) !== year && (
          <div className="second muted">{d.entryDate.slice(0, 4)}年</div>
        )}
      </td>
      <td>
        {onOpen ? (
          <button type="button" className="plain ellipsis" title={text} onClick={onOpen}>
            {text}
          </button>
        ) : (
          <div className="ellipsis" title={text}>
            {text}
          </div>
        )}
        {children}
      </td>
      <td className="num">
        {imported && flow === 'in' && '+'}
        <Money v={amountOf(d)} />
        {imported && <div className="second muted">{flowLabel(flow, service?.kind)}</div>}
      </td>
    </>
  )
}

/** 片づけた行。押したボタンのあった場所には、押せるものを置かない。 */
function DoneRow({
  draft: d,
  act,
  service,
  from,
  year,
  onUndo,
}: {
  draft: DraftView
  act: Act
  service?: LinkedService
  from?: string
  year: number
  onUndo: () => void
}) {
  const counter = inlineLines(d)?.counter
  const suggested = d.suggestion && describe(d.suggestion, flowOf(d))
  return (
    <tr data-entry={d.id} className="done">
      <td className="center">
        <Icon name="check" size={14} />
      </td>
      <MovementCells draft={d} service={service} year={year}>
        <div className="second ellipsis">{from}</div>
      </MovementCells>
      <td>
        <div className="row">
          {suggested && <Icon name={suggested.icon} size={14} />}
          <span className={suggested ? 'grow ellipsis' : 'grow ellipsis chosen'}>
            {suggested ? (
              suggested.title
            ) : counter ? (
              <AccountName account={counter.accountName} sub={counter.subAccountName} />
            ) : null}
          </span>
          {act.undo && !act.undone && (
            <button
              type="button"
              className="btn-link small"
              aria-label={`${nameOf(d)}を元に戻す`}
              onClick={onUndo}
            >
              元に戻す
            </button>
          )}
        </div>
      </td>
      <td className="row-actions small">{act.label}</td>
    </tr>
  )
}

/** ボタンに書く、押すとどうなるか。 */
function acceptLabel(s: DraftSuggestion | null): string {
  if (s?.kind === 'recorded') return '載せない'
  if (s?.kind === 'split' && !s.ready) return s.reason === 'withheld' ? '確かめる' : '分ける'
  return '確定'
}

function focusRow(box: HTMLElement | null, id: number, at: 'account' | 'button'): void {
  const row = box?.querySelector<HTMLElement>(`[data-entry="${id}"]`)
  const target =
    (at === 'account' && row?.querySelector<HTMLElement>('[role="combobox"]')) ||
    row?.querySelector<HTMLElement>('.accept')
  target?.focus()
  const area = row?.getBoundingClientRect()
  if (area && (area.top < 48 || area.bottom > window.innerHeight - 16))
    row?.scrollIntoView({ block: 'center' })
}

function menuOf(
  d: DraftView,
  review: Review,
  onOpen: (id: number) => void,
  onRule: (draft: DraftView) => void,
  onSplit: (draft: DraftView, how: 'withheld' | 'again') => void,
): MenuItem[] {
  const items: MenuItem[] = [
    { label: '仕訳を詳しく見る・直す', icon: 'pen', onSelect: () => onOpen(d.id) },
  ]
  if (d.suggestion)
    items.push({ label: '候補を使わず科目を選ぶ', icon: 'undo', onSelect: () => review.dismiss(d) })
  if (inlineLines(d) && flowOf(d) === 'in')
    items.push({
      label: '源泉徴収された売上として入れる',
      icon: 'percent',
      onSelect: () => onSplit(d, 'withheld'),
    })
  if (inlineLines(d))
    items.push({ label: 'この明細からルールを作る', icon: 'list', onSelect: () => onRule(d) })
  if (d.rawId !== null && d.source !== 'transfer')
    items.push({
      label: '帳簿に載せない',
      icon: 'x',
      separated: true,
      onSelect: () => void review.exclude([d]),
    })
  return items
}

/** 口座の明細から来ていない仕訳の、出どころ。 */
const fromOf = (d: DraftView): string =>
  d.source === 'transfer' ? '口座間の振替' : d.rawId === null ? '手入力' : '取込'

/** どこから来て、なぜこの科目なのか。 */
function Origin({
  draft: d,
  from,
  state,
}: {
  draft: DraftView
  from: string
  state: ReturnType<typeof reviewState>
}) {
  const unknown =
    state === 'choose' &&
    (d.card ? `${d.card}の引き落とし` : (d.origin.reason ?? 'はじめての摘要です'))
  const reason = d.suggestion
    ? null
    : d.edited
      ? '科目を選び直しました'
      : unknown || d.origin.reason
  const title = [reason, d.origin.evidence && `証跡 ${d.origin.evidence}`]
    .filter(Boolean)
    .join('　')
  return (
    <div className="second muted ellipsis" title={title || undefined}>
      {from}
      {reason && (
        <>
          {from && <span className="dot">・</span>}
          {!d.edited && state === 'check' && d.rawId !== null && (
            <span className="badge">推測</span>
          )}
          {reason}
        </>
      )}
    </div>
  )
}

/** 科目を選ぶ代わりの片づけ方。1行目に何をするか、2行目に相手を出す。 */
function Suggestion({
  s,
  flow,
  onOpen,
  onDismiss,
}: {
  s: DraftSuggestion
  flow: 'in' | 'out'
  onOpen: (id: number) => void
  onDismiss: () => void
}) {
  const { icon, title, note, detail } = describe(s, flow)
  return (
    <div className="suggestion">
      <div className="row">
        <Icon name={icon} size={14} />
        <span className="grow ellipsis">
          <b>{title}</b>
          {note && (
            <span className="sub small">
              {'　'}
              {note}
            </span>
          )}
        </span>
        <button
          type="button"
          className="btn-link small"
          aria-label={`${title}（${detail}）とは違う`}
          onClick={onDismiss}
        >
          違う
        </button>
      </div>
      <div className="second ellipsis" title={detail}>
        {s.kind === 'recorded' ? (
          <button type="button" className="btn-link" onClick={() => onOpen(s.entryId)}>
            {detail}
          </button>
        ) : (
          detail
        )}
      </div>
    </div>
  )
}

/** 差し引かれた分（「源泉15,315円・手数料440円引き」）。 */
function cutNote(withholding: number, fee: number): string | undefined {
  const cuts = [
    withholding > 0 && `源泉${yenText(withholding)}円`,
    fee > 0 && `手数料${yenText(fee)}円`,
  ].filter(Boolean)
  return cuts.length > 0 ? `${cuts.join('・')}引き` : undefined
}

function describe(
  s: DraftSuggestion,
  flow: 'in' | 'out',
): { icon: IconName; title: string; note?: string; detail: string } {
  switch (s.kind) {
    case 'invoice':
      return {
        icon: 'invoice',
        title: '請求書の入金',
        note: cutNote(s.withholding, s.fee),
        detail: s.label,
      }
    case 'transfer':
      return {
        icon: 'swap',
        title: '口座間の振替',
        detail: `${splitAccountLabel(s.label).at(-1)}の${flow === 'in' ? '出金' : '入金'}とまとめる`,
      }
    case 'recorded':
      return { icon: 'copy', title: '帳簿にある取引と重複', detail: s.label }
    case 'split': {
      const parts = s.lines.map((l) => `${l.accountName} ${yenText(l.amount)}`).join('・')
      if (s.reason === 'again') {
        const detail = s.uncovered
          ? '売掛金の残りより多い入金（売上がまだかもしれません）'
          : s.ready
            ? parts
            : s.lines.map((l) => l.accountName).join('・')
        return {
          icon: 'list',
          title: s.ready ? '前回と同じ分け方' : '前回は科目を分けました',
          detail,
        }
      }
      const amountOf = (name: string) =>
        s.lines.reduce((sum, l) => (l.accountName === name ? sum + l.amount : sum), 0)
      const fee = amountOf('支払手数料')
      const payer = s.lines.find((l) => l.counterpartyName)?.counterpartyName
      if (s.reason === 'receivable') {
        const [{ amount, subAccountName }] = s.lines
        return {
          icon: 'invoice',
          title: '売掛金の入金',
          note: cutNote(amountOf('事業主貸'), fee),
          detail: [payer ?? subAccountName, `売掛金 ${yenText(amount)}円`]
            .filter(Boolean)
            .join('　'),
        }
      }
      return {
        icon: 'percent',
        title: '源泉徴収された売上',
        note: s.ready
          ? `${yenText(s.lines.reduce((sum, l) => (l.side === 'credit' ? sum + l.amount : sum), 0))}円`
          : undefined,
        detail: s.ready
          ? [
              payer,
              `源泉 ${yenText(amountOf('事業主貸'))}円`,
              fee > 0 && `手数料 ${yenText(fee)}円`,
            ]
              .filter(Boolean)
              .join('　')
          : payer
            ? `${payer}の売上の額を確かめてください`
            : '売上の額と取引先を確かめてください',
      }
    }
  }
}

/** 1つの欄で直せない仕訳（手入力・科目を分けた仕訳・振替）の中身。 */
function EntrySummary({ draft, onOpen }: { draft: DraftView; onOpen: () => void }) {
  const [own, ...others] = draft.lines
  if (draft.rawId !== null && draft.source !== 'transfer' && others.length > 0) {
    // 取り込んだ口座の行は左の欄に出ているので、分けた先の科目と額だけを書く。
    const shown = others.slice(0, others.length > 2 ? 1 : 2)
    return (
      <button type="button" className="plain entry-summary" onClick={onOpen}>
        {shown.map((l) => (
          <span key={l.lineNo} className="row between">
            <span className="ellipsis">
              <AccountName account={l.accountName} sub={l.subAccountName} />
            </span>
            <Money v={l.amount} less={l.side === own.side} />
          </span>
        ))}
        {others.length > shown.length && (
          <span className="muted small">ほか{others.length - shown.length}行</span>
        )}
      </button>
    )
  }
  const side = (s: 'debit' | 'credit') => draft.lines.filter((l) => l.side === s)
  const text = (s: 'debit' | 'credit') => {
    const [first, ...rest] = side(s)
    return (
      first && (
        <>
          <AccountName account={first.accountName} sub={first.subAccountName} />
          {rest.length > 0 && (
            <span className="muted">
              {'　'}ほか{rest.length}行
            </span>
          )}
        </>
      )
    )
  }
  return (
    <button type="button" className="plain entry-summary" onClick={onOpen}>
      <span className="ellipsis">
        <span className="muted small">借</span> {text('debit')}
      </span>
      <span className="ellipsis">
        <span className="muted small">貸</span> {text('credit')}
      </span>
    </button>
  )
}
