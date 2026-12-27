import type { GeneralLedger, LedgerRow, SubLedger } from '../api.js'
import { monthDay } from '../lib/date.js'
import { yenText } from '../lib/format.js'
import { remarkText, shortCompany, tableTaxLabel } from '../lib/labels.js'
import { ledgerPeriod } from '../lib/ledger.js'
import { TextCol, YenCol } from '../ui/cols.js'
import { Money } from '../ui/Money.js'
import { AccountName, nameText } from './JournalTable.js'

/** 元帳の表。繰越から始めて、月計・累計をはさみながら残高を追う。month が null なら1年分。 */
export function LedgerTable({
  ledger,
  month,
  paper,
  selectedId,
  onOpen,
}: {
  ledger: GeneralLedger | SubLedger
  month: string | null
  /**
   * 紙に刷る表。行を押して仕訳を開けないので、仕訳帳の No. を出す。
   * 続けて何科目も刷るときは、ページが替わっても分かるように、科目の名前（name）を列の見出しの上に置く。
   */
  paper?: { name?: string }
  selectedId?: number | null
  onOpen?: (entryId: number) => void
}) {
  const { months, opening, closing } = ledgerPeriod(ledger, month)
  const rows = months.flatMap((m) => m.rows)
  // どの行も同じ補助科目なら、列にしない（題の下に書く。補助元帳では題にある）。
  const showSub = commonSub(ledger) === undefined
  const showTax = ledger.rows.some((r) => taxText(r) !== '')
  const lead = 3 + [paper, showSub, showTax].filter(Boolean).length
  // 紙では、続けて刷るどの科目の表も、列の位置をそろえる。
  const [name, yen] = paper ? ['var(--col-name)', '90px'] : ['96px', '76px']
  return (
    <div className="tbl-wrap sticky-head">
      <table
        className={['tbl fixed book', showSub && 'with-sub', showTax && 'with-tax']
          .filter(Boolean)
          .join(' ')}
      >
        <colgroup>
          <col className="day" />
          {paper && <TextCol least="44px" texts={rows.map(numberOf)} />}
          <TextCol
            least={name}
            most="var(--col-name)"
            texts={rows.map((r) => nameText(r.counterAccount, r.counterSubAccount))}
          />
          {showSub && (
            <TextCol
              least="68px"
              most="var(--col-sub)"
              texts={rows.map((r) => r.subAccountName && shortCompany(r.subAccountName))}
            />
          )}
          <col />
          {showTax && <TextCol least="58px" most="var(--col-tax)" texts={rows.map(taxText)} />}
          <YenCol least={yen} values={months.map((m) => m.cumulativeDebit)} />
          <YenCol least={yen} values={months.map((m) => m.cumulativeCredit)} />
          <YenCol least={yen} values={[opening, closing, ...rows.map((r) => r.balance)]} />
        </colgroup>
        <thead>
          {paper?.name && (
            <tr className="of">
              <th colSpan={lead + 3}>{paper.name}</th>
            </tr>
          )}
          <tr>
            <th>日付</th>
            {paper && <th>No.</th>}
            <th>相手科目</th>
            {showSub && <th>補助科目</th>}
            <th>摘要</th>
            {showTax && <th>税区分</th>}
            <th className="num">借方</th>
            <th className="num">貸方</th>
            <th className="num">残高</th>
          </tr>
        </thead>
        <tbody>
          <tr className="group">
            <td colSpan={lead + 2}>{month ? '前月繰越' : '前期繰越'}</td>
            <td className="num">
              <Money v={opening} />
            </td>
          </tr>
        </tbody>
        {months.map((m) => (
          <tbody key={m.month}>
            {m.rows.map((r, i) => (
              <Row
                key={`${r.entryId}-${i}`}
                row={r}
                show={{ no: paper !== undefined, sub: showSub, tax: showTax }}
                selected={r.entryId === selectedId}
                onOpen={onOpen}
              />
            ))}
            <tr className="subtotal">
              <td colSpan={lead}>{Number(m.month.slice(5))}月計</td>
              <td className="num">{yenText(m.debit)}</td>
              <td className="num">{yenText(m.credit)}</td>
              <td />
            </tr>
            {(m.cumulativeDebit !== m.debit || m.cumulativeCredit !== m.credit) && (
              <tr className="cumulative">
                <td colSpan={lead}>累計</td>
                <td className="num">{yenText(m.cumulativeDebit)}</td>
                <td className="num">{yenText(m.cumulativeCredit)}</td>
                <td />
              </tr>
            )}
          </tbody>
        ))}
        {months.length === 0 && (
          <tbody>
            <tr>
              <td colSpan={lead + 3} className="center muted">
                この期間の動きはありません
              </td>
            </tr>
          </tbody>
        )}
        <tbody>
          <tr className="total">
            <td colSpan={lead + 2}>{month ? '次月繰越' : '期末残高'}</td>
            <td className="num">
              <Money v={closing} />
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  )
}

/** 元帳のどの行にも付いている補助科目。補助科目を使っていなければ null、行によって違えば undefined。 */
export function commonSub(ledger: GeneralLedger | SubLedger): string | null | undefined {
  const names = new Set(ledger.rows.map((r) => r.subAccountName))
  return names.size > 1 ? undefined : ([...names][0] ?? null)
}

/** 題の下に書く、補助科目のこと。動きの無い補助科目の残高も、繰越と残高には入っているので、そう断る。 */
export function subNote(ledger: GeneralLedger | SubLedger): string | null {
  const sub = 'subAccountName' in ledger ? null : commonSub(ledger)
  if (!sub) return null
  const others = 'openingSubs' in ledger && ledger.openingSubs.some((name) => name !== sub)
  return others ? `動きは「${sub}」だけ（残高は補助科目の合計）` : `補助科目: ${sub}`
}

const numberOf = (r: LedgerRow): string => r.slipNo || String(r.entryId)

const taxText = (r: LedgerRow): string => tableTaxLabel(r.taxCategoryLabel)

function Row({
  row,
  show,
  selected,
  onOpen,
}: {
  row: LedgerRow
  show: { no: boolean; sub: boolean; tax: boolean }
  selected: boolean
  onOpen?: (entryId: number) => void
}) {
  // 売掛金のように補助科目が取引先ごとなら、その名前は補助科目か相手科目の欄（か題）にある。
  const { counterpartyName: partner, description } = row
  const named =
    partner !== null &&
    ([row.subAccountName, row.counterSubAccount].includes(partner) ||
      description?.includes(partner))
  const text = [!named && partner, description && remarkText(description)]
    .filter(Boolean)
    .join('　')
  const day = monthDay(row.entryDate)
  return (
    <tr
      data-entry={row.entryId}
      className={
        [onOpen && 'clickable', selected && 'selected'].filter(Boolean).join(' ') || undefined
      }
      onClick={onOpen && (() => onOpen(row.entryId))}
    >
      <td className="sub">
        {onOpen ? (
          <button
            type="button"
            className="btn-link quiet"
            aria-label={`${day} ${text || row.counterAccount} の仕訳を開く`}
          >
            {day}
          </button>
        ) : (
          day
        )}
      </td>
      {show.no && <td className="muted">{numberOf(row)}</td>}
      <td title={[row.counterAccount, row.counterSubAccount].filter(Boolean).join(' ／ ')}>
        <AccountName account={row.counterAccount} sub={row.counterSubAccount} />
      </td>
      {show.sub && (
        <td className="muted" title={row.subAccountName ?? undefined}>
          {row.subAccountName && shortCompany(row.subAccountName)}
        </td>
      )}
      <td title={text}>{text}</td>
      {show.tax && <td className="sub small">{taxText(row)}</td>}
      <td className="num">
        <Money v={row.debit} zero="" />
      </td>
      <td className="num">
        <Money v={row.credit} zero="" />
      </td>
      <td className="num">
        <Money v={row.balance} />
      </td>
    </tr>
  )
}
