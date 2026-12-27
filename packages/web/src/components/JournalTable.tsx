import { useRef, type MouseEvent } from 'react'
import type { EntryLineView, EntryView } from '../api.js'
import { monthDay } from '../lib/date.js'
import { pairLines, partnersByRow, type PairedLine } from '../lib/entry.js'
import { fixedElsewhere } from '../lib/journal.js'
import { remarkText, shortCompany, tableTaxLabel } from '../lib/labels.js'
import { SUSPENSE } from '../lib/review.js'
import { TextCol, YenCol } from '../ui/cols.js'
import { Icon } from '../ui/Icon.js'
import { Money } from '../ui/Money.js'

const pickable = (entries: readonly EntryView[]): EntryView[] =>
  entries.filter((e) => !fixedElsewhere(e))

interface Pick {
  picked: ReadonlySet<number>
  onPick: (entries: readonly EntryView[], on: boolean) => void
}

/** 仕訳の一覧。借方と貸方を左右に並べ、複合仕訳は同じ仕訳の下に行を足す。行を押すと詳細が開く。 */
export function JournalTable({
  entries,
  selectedId,
  onOpen,
  showStatus = false,
  pick,
  total,
}: {
  entries: readonly EntryView[]
  selectedId?: number | null
  /** 行を押したとき。紙に刷る表では渡さない。 */
  onOpen?: (id: number) => void
  /** 確認待ちも混ざる一覧で、確認待ちに印を付ける。 */
  showStatus?: boolean
  /** まとめて直す仕訳を選ぶとき。行を押すと、開くかわりに選ぶ。 */
  pick?: Pick
  /** 紙に刷るとき、最後の行に書く借方と貸方の合計。 */
  total?: number
}) {
  /** 最後に選んだ行。Shift を押しながら押すと、ここまでを続けて選ぶ。 */
  const last = useRef<number | null>(null)
  const toggle = (e: EntryView, range: boolean) => {
    // 選べない仕訳を端にして続けて選ぶときは、その手前までを選ぶ。
    if (!pick || (fixedElsewhere(e) && !range)) return
    const at = entries.indexOf(e)
    const from = range && last.current !== null ? last.current : at
    last.current = at
    pick.onPick(
      pickable(entries.slice(Math.min(from, at), Math.max(from, at) + 1)),
      !pick.picked.has(e.id),
    )
  }
  /** Shift を押しながら押したときに、文字の選択を始めない。 */
  const keepText = pick && ((ev: MouseEvent) => ev.shiftKey && ev.preventDefault())
  const choices = pick ? pickable(entries) : []
  const all = choices.length > 0 && choices.every((e) => pick?.picked.has(e.id))
  const lines = entries.flatMap((e) => e.lines)
  const amounts = [...lines.map((l) => l.amount), total ?? null]
  const names = (side: EntryLineView['side']) =>
    lines.filter((l) => l.side === side).map((l) => nameText(l.accountName, l.subAccountName))
  return (
    <div className="tbl-wrap sticky-head">
      <table className="tbl fixed book journal" onMouseDown={keepText}>
        <colgroup>
          {pick && <col style={{ width: 34 }} />}
          <col className="day" />
          <TextCol least="44px" texts={entries.map(numberOf)} />
          <TextCol least="96px" most="var(--col-name)" texts={names('debit')} />
          <YenCol values={amounts} least="80px" />
          <TextCol least="96px" most="var(--col-name)" texts={names('credit')} />
          <YenCol values={amounts} least="80px" />
          <TextCol
            least="58px"
            most="var(--col-tax)"
            texts={entries.flatMap((e) => pairLines(e.lines).map(taxText))}
          />
          <col />
        </colgroup>
        <thead>
          <tr>
            {pick && (
              <th className="center">
                <input
                  type="checkbox"
                  aria-label="このページの仕訳をすべて選ぶ"
                  checked={all}
                  disabled={choices.length === 0}
                  onChange={() => pick.onPick(choices, !all)}
                />
              </th>
            )}
            <th>日付</th>
            <th>No.</th>
            <th>借方科目</th>
            <th className="num">金額</th>
            <th className="rule-l">貸方科目</th>
            <th className="num">金額</th>
            <th className="rule-l">税区分</th>
            <th>摘要</th>
          </tr>
        </thead>
        {entries.map((e) => {
          const partners = partnersByRow(e)
          return (
            <tbody
              key={e.id}
              data-entry={e.id}
              className={e.id === selectedId || pick?.picked.has(e.id) ? 'entry selected' : 'entry'}
              onClick={pick ? (ev) => toggle(e, ev.shiftKey) : onOpen && (() => onOpen(e.id))}
            >
              {pairLines(e.lines).map((p, i) => (
                <tr key={i}>
                  {pick && (
                    <td className="center">
                      {i === 0 && (
                        <input
                          type="checkbox"
                          aria-label={`${e.description ?? `仕訳 ${e.id}`}を選ぶ`}
                          title={fixedElsewhere(e) ?? undefined}
                          disabled={fixedElsewhere(e) !== null}
                          checked={pick.picked.has(e.id)}
                          onChange={() => {}}
                        />
                      )}
                    </td>
                  )}
                  <td className="sub">{i === 0 && monthDay(e.entryDate)}</td>
                  <td className="muted">
                    {i === 0 &&
                      (onOpen ? (
                        // 行のどこを押しても開くが、キーボードでも開けるようにボタンを1つ置く
                        <button
                          type="button"
                          className="btn-link quiet"
                          aria-label={`仕訳 ${e.id} を開く`}
                          onClick={
                            pick &&
                            ((ev) => {
                              ev.stopPropagation()
                              onOpen(e.id)
                            })
                          }
                        >
                          {numberOf(e)}
                        </button>
                      ) : (
                        numberOf(e)
                      ))}
                  </td>
                  <SideColumns line={p.debit} draft={e.status === 'draft'} />
                  <SideColumns line={p.credit} draft={e.status === 'draft'} ruled />
                  <TaxCell pair={p} />
                  <td>
                    <span className="text-marks">
                      {i === 0 && showStatus && e.status === 'draft' && (
                        <span className="badge warn">確認待ち</span>
                      )}
                      <span
                        className="ellipsis"
                        title={remark(
                          partners[i],
                          p.debit?.description ?? p.credit?.description ?? e.description,
                        )}
                      >
                        {remark(
                          partners[i],
                          i === 0 ? e.description : (p.debit?.description ?? p.credit?.description),
                        )}
                      </span>
                      {i === 0 && e.attachmentCount > 0 && (
                        <span
                          className="mark"
                          title={`領収書などが${e.attachmentCount}件付いています`}
                        >
                          <Icon name="clip" size={13} />
                        </span>
                      )}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          )
        })}
        {total !== undefined && (
          <tbody className="entry journal-total">
            <tr>
              <td colSpan={2}>合計</td>
              <td className="sub">{entries.length.toLocaleString()}件</td>
              <td className="num">
                <Money v={total} zero="0" />
              </td>
              <td className="rule-l" />
              <td className="num">
                <Money v={total} zero="0" />
              </td>
              <td className="rule-l" />
              <td />
            </tr>
          </tbody>
        )}
      </table>
    </div>
  )
}

/** 摘要の欄に書く文字。取引先を先に書く（元帳と同じ）。 */
const remark = (partner: string, text: string | null | undefined): string | undefined =>
  [partner, text && remarkText(text)].filter(Boolean).join('　') || undefined

/** 帳簿に出す番号。伝票番号を付けていなければ、仕訳の通し番号。 */
const numberOf = (e: EntryView): string => e.slipNo || String(e.id)

function SideColumns({
  line,
  draft,
  ruled = false,
}: {
  line?: EntryLineView
  draft: boolean
  ruled?: boolean
}) {
  return (
    <>
      <td
        className={ruled ? 'rule-l' : undefined}
        title={line && [line.accountName, line.subAccountName].filter(Boolean).join(' ／ ')}
      >
        {line && <AccountName account={line.accountName} sub={line.subAccountName} draft={draft} />}
      </td>
      <td className="num">{line && <Money v={line.amount} />}</td>
    </>
  )
}

/** 科目と補助科目を続けて書いた文字（列の幅を決めるのに使う）。 */
export const nameText = (account: string, sub: string | null): string =>
  sub ? `${account} ${shortCompany(sub)}` : account

/** 科目と補助科目。補助科目は色を落として科目のすぐ後ろに置く。確認待ちの仕訳の仮の科目は、まだ決めていないと分かるように書く。 */
export const AccountName = ({
  account,
  sub,
  draft = false,
}: {
  account: string
  sub: string | null
  draft?: boolean
}) =>
  draft && account === SUSPENSE ? (
    <span className="muted">科目は未定</span>
  ) : (
    <>
      {account}
      {sub && <span className="sub-account">{shortCompany(sub)}</span>}
    </>
  )

/** 税区分。借方と貸方のどちらかだけが課税なのがふつうなので1列にまとめ、対象外は書かない。 */
const taxLabels = (pair: PairedLine): string[] =>
  [pair.debit, pair.credit].flatMap((l) =>
    l && tableTaxLabel(l.taxCategoryLabel) ? [l.taxCategoryLabel!] : [],
  )
const taxText = (pair: PairedLine): string =>
  [...new Set(taxLabels(pair).map(tableTaxLabel))].join('／')

const TaxCell = ({ pair }: { pair: PairedLine }) => (
  <td className="rule-l sub small" title={taxLabels(pair).join(' ／ ')}>
    {taxText(pair)}
  </td>
)
