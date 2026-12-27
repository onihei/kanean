import {
  eraOf,
  type BlueStatementReport,
  type BusinessSettingsView,
  type DepreciationBreakdown,
  type DepreciationRow,
  type PartnerBreakdown,
  type PersonBreakdown,
} from '@kanean/shared'
import type { DataDb } from '../db/router.js'
import { requireFiscalYear } from '../db/lookups.js'
import { getBusinessSettings } from '../masters/businessSettings.js'
import { buildBlueStatementReport } from '../taxreturn/blueStatement.js'
import { loadOverlay, UnsupportedFormYearError } from './assets.js'
import { METHOD_SHORT, ratioText } from './depreciationText.js'
import { FormPage, monthDay, type FormRect, type TextOptions } from './formPage.js'
import {
  AOIRO_WIDTH,
  aoiroLayout,
  cell,
  type AoiroLayout,
  type DepreciationCol,
  type GridDef,
} from './templates/aoiro.js'

/**
 * 青色申告決算書（一般用・官製様式4ページ）への記入。欄の位置は年分ごとに templates/aoiro.ts が持つ。
 *
 * 数値は reports / taxreturn の組成が正で、ここでは計算しない。帳簿から分からない欄
 * （従業員の年齢・従事月数・源泉徴収税額、賃借物件など）は空欄のまま残す。
 *
 * ⚠️ legalRisk:high — 提出可否は税理士サインオフ対象。本 PDF は確認用の参考帳票。
 */
export async function renderAoiroForm(db: DataDb, fiscalYearId: number): Promise<Uint8Array> {
  const year = yearInfo(db, fiscalYearId)
  const layout = aoiroLayout(year.year)
  if (!layout) throw new UnsupportedFormYearError('青色申告決算書', year.year)
  const { doc, font, pages } = await loadOverlay(layout.template, 'ipaexg.ttf')
  const forms = pages.map((p) => new FormPage(p, font, AOIRO_WIDTH))
  const report = buildBlueStatementReport(db, fiscalYearId)
  const settings = getBusinessSettings(db)
  drawIncomeStatement(forms[0], layout.statement, report, settings, year)
  drawBreakdowns(forms[1], layout, report)
  drawPartners(forms[2], layout.partners.sales, report.salesPartners)
  drawPartners(forms[2], layout.partners.purchase, report.purchasePartners)
  drawDepreciation(forms[2], layout.depreciation, report.depreciation)
  drawPayees(
    forms[2],
    layout.interest,
    report.interest.rows,
    ['outstanding', 'paid', 'expense'],
    (r) => ({ outstanding: r.outstanding ?? 0, paid: r.paid, expense: r.amount }),
  )
  drawPayees(
    forms[2],
    layout.fees,
    report.professionalFees.rows,
    ['paid', 'expense', 'withholding'],
    (r) => ({ paid: r.paid, expense: r.amount, withholding: r.withholding }),
  )
  forms[2].paragraph(layout.specialNotes, report.specialNotes)
  drawBalanceSheet(forms[3], layout.sheet, report, year)
  const { heading } = layout
  forms[heading.page].text(heading.year, String(year.year - 2018), {
    align: 'center',
    size: 13,
    pad: 2,
  })
  forms[heading.page].text(heading.name, settings.ownerName, { size: 11 })
  return doc.save()
}

const center: TextOptions = { align: 'center', size: 11, pad: 2 }
/** 欄の右上に印字済みの「円」を避けるための、右の余白（px）。 */
const YEN_MARK_PAD = 30

interface YearInfo {
  /** 年分（西暦）。 */
  year: number
  startDate: string
  endDate: string
}

function yearInfo(db: DataDb, fiscalYearId: number): YearInfo {
  const fy = requireFiscalYear(db, fiscalYearId)
  return { year: Number(fy.startDate.slice(0, 4)), startDate: fy.startDate, endDate: fy.endDate }
}

/** ページ1 損益計算書。 */
function drawIncomeStatement(
  page: FormPage,
  f: AoiroLayout['statement'],
  { pl, period }: BlueStatementReport,
  settings: BusinessSettingsView,
  year: YearInfo,
): void {
  page.text(f.year, String(year.year - 2018), { align: 'center', size: 16 })
  page.text(f.address, settings.address, { size: 10 })
  page.text(f.industry, settings.industry, { size: 9 })
  page.text(f.businessName, settings.businessName, { size: 9 })
  page.text(f.nameKana, settings.ownerNameKana, { size: 7 })
  page.text(f.name, settings.ownerName, { size: 12 })
  page.text(f.phone, settings.phone, { size: 9 })
  monthDay(page, f.periodFrom, period.from)
  monthDay(page, f.periodTo, period.to)

  const size = { size: 11 }
  const boxes = [
    pl.sales,
    pl.openStock,
    pl.purchase,
    pl.subtotalCost,
    pl.closeStock,
    pl.costOfSales,
    pl.grossProfit,
    ...pl.expenses,
    pl.expenseTotal,
    pl.netBeforeAdjust,
    pl.reserveBack,
    pl.senju,
    pl.reserveIn,
    pl.incomeBeforeDeduction,
    pl.blueDeduction,
    pl.income,
  ]
  for (const box of boxes) {
    page.amount(f.amounts[box.code], box.amount, size)
    const label = f.blankLabels[box.code]
    if (label && box.amount !== 0) page.text(label, box.label, { align: 'center', size: 10 })
  }
  page.amount(f.amounts.RESERVE_BACK_TOTAL, pl.reserveBack.amount, size)
  page.amount(f.amounts.RESERVE_IN_TOTAL, pl.senju.amount + pl.reserveIn.amount, size)
}

/** ページ2 月別売上・仕入と各種内訳。 */
function drawBreakdowns(page: FormPage, f: AoiroLayout, report: BlueStatementReport): void {
  const m = report.monthly
  m.rows.forEach((r, i) => {
    page.amount(cell(f.monthly, 'sales', i), r.sales)
    page.amount(cell(f.monthly, 'purchases', i), r.purchases)
  })
  page.amount(cell(f.monthly, 'sales', 12), m.homeConsumption)
  page.amount(cell(f.monthly, 'sales', 13), m.miscIncome)
  page.amount(cell(f.monthly, 'sales', 14), m.salesTotal)
  page.amount(cell(f.monthly, 'purchases', 14), m.purchasesTotal)
  page.amount(cell(f.monthly, 'sales', 15), m.reducedSales)
  page.amount(cell(f.monthly, 'purchases', 15), m.reducedPurchases)

  drawPeople(page, f.salary, report.salary)
  drawPeople(page, f.family, report.senju)

  const rent = report.rent.rows
  const rentSlots = f.rent.rows.length - 1
  rent.slice(0, rentSlots).forEach((r, i) => {
    // 入りきらない支払先は最後の行にまとめる（合計が損益㉓と合うようにする）。
    const rows = i === rentSlots - 1 ? rent.slice(i) : [r]
    const name = rows.length > 1 ? `${r.name ?? ''} ほか${rows.length - 1}件` : r.name
    const { x0, x1, y0, y1 } = cell(f.rent, 'payee', i)
    const middle = r.address ? (y0 + y1) / 2 : y0
    page.text({ x0, x1, y0, y1: middle }, r.address, { size: 9 })
    page.text({ x0, x1, y0: middle, y1 }, name, { size: 10 })
    const paid = cell(f.rent, 'paid', i)
    page.amount(
      { ...paid, y0: (paid.y0 + paid.y1) / 2 },
      rows.reduce((t, x) => t + x.paid, 0),
      { pad: YEN_MARK_PAD },
    )
    page.amount(
      cell(f.rent, 'expense', i),
      rows.reduce((t, x) => t + x.amount, 0),
      { pad: YEN_MARK_PAD },
    )
  })

  const s = report.summary
  // ⑦欄は上に「（赤字のときは0）」が印字されているので、下に寄せる。
  const before = cell(f.deduction, 'value', 1)
  page.amount({ ...before, y0: before.y0 + 26 }, Math.max(0, s.incomeBeforeDeduction), {
    pad: YEN_MARK_PAD,
  })
  if (s.deductionLimit > 0) {
    page.amount(cell(f.deduction, 'value', s.deductionLimit > 100_000 ? 3 : 5), s.deduction, {
      pad: YEN_MARK_PAD,
    })
  }

  const reserve = report.reserveAllowance
  if (reserve.total > 0) {
    const values = [
      reserve.individual,
      reserve.grossReceivables,
      reserve.limit,
      reserve.lumpReserve,
      reserve.total,
    ]
    values.forEach((v, i) => page.amount(cell(f.reserve, 'value', i), v, { pad: YEN_MARK_PAD }))
  }
}

/** 給料賃金・専従者給与の内訳。氏名と支給額だけが帳簿から分かる。 */
function drawPeople(
  page: FormPage,
  /** others は「その他（人分）」の人数欄。氏名の行の次にあり、無い表もある。 */
  grid: GridDef<'name' | 'pay' | 'total'> & {
    cols: { others?: AoiroLayout['salary']['cols']['others'] }
  },
  breakdown: PersonBreakdown,
): void {
  const slots = 4
  const totalRow = grid.rows.length - 2
  const line = (row: number, amount: number): void => {
    page.amount(cell(grid, 'pay', row), amount, { pad: YEN_MARK_PAD })
    page.amount(cell(grid, 'total', row), amount, { pad: YEN_MARK_PAD })
  }
  breakdown.rows.slice(0, slots).forEach((r, i) => {
    page.text(cell(grid, 'name', i), r.name, { size: 10 })
    line(i, r.amount)
  })
  const rest = breakdown.rows.slice(slots)
  if (grid.cols.others && rest.length > 0) {
    const [x0, x1] = grid.cols.others
    page.text({ ...cell(grid, 'name', slots), x0, x1 }, String(rest.length), center)
    line(
      slots,
      rest.reduce((s, r) => s + r.amount, 0),
    )
  }
  line(totalRow, breakdown.total)
}

/** ページ3 売上先・仕入先の明細。行に入らない取引先は「上記以外の計」に入る。 */
function drawPartners(
  page: FormPage,
  grid: AoiroLayout['partners']['sales'],
  b: PartnerBreakdown,
): void {
  const slots = grid.regNo.length
  const top = b.rows.slice(0, slots)
  top.forEach((r, i) => {
    page.text(cell(grid, 'name', i), r.name, { size: 9 })
    page.text(cell(grid, 'address', i), r.address, { size: 9 })
    page.text(grid.regNo[i], r.invoiceRegNo?.replace(/^T/, ''), { size: 9 })
    page.amount(cell(grid, 'amount', i), r.amount)
  })
  page.amount(cell(grid, 'amount', slots), b.total - top.reduce((s, r) => s + r.amount, 0))
  page.amount(cell(grid, 'amount', slots + 1), b.total)
}

/** ページ3 利子割引料と報酬の内訳。行に入らない支払先は、最後の行にまとめる。 */
function drawPayees<C extends string, R extends { name: string | null; address: string | null }>(
  page: FormPage,
  grid: GridDef<'payee' | C>,
  rows: readonly R[],
  columns: readonly C[],
  amountsOf: (r: R) => Record<C, number>,
): void {
  const slots = grid.rows.length - 1
  rows.slice(0, slots).forEach((r, i) => {
    const shown = i === slots - 1 ? rows.slice(i) : [r]
    const payee =
      shown.length > 1
        ? `${r.name ?? ''} ほか${shown.length - 1}件`
        : [r.address, r.name].filter(Boolean).join('　')
    page.text(cell<'payee' | C>(grid, 'payee', i), payee, { size: 8 })
    for (const column of columns)
      page.amount(
        cell<'payee' | C>(grid, column, i),
        shown.reduce((sum, x) => sum + amountsOf(x)[column], 0),
        { pad: YEN_MARK_PAD },
      )
  })
}

/** ページ3 減価償却費の計算。 */
function drawDepreciation(
  page: FormPage,
  grid: AoiroLayout['depreciation'],
  { rows }: DepreciationBreakdown,
): void {
  const slots = grid.rows.length - 2
  const fits = rows.length <= slots
  const shown = fits ? rows : rows.slice(0, slots - 1)
  shown.forEach((r, i) => drawAsset(page, grid, r, i))
  const sums = (of: readonly DepreciationRow[], row: number): void => {
    const columns: [DepreciationCol, (r: DepreciationRow) => number][] = [
      ['amount', ordinary],
      ['special', (r) => r.specialDepreciation ?? 0],
      ['total', (r) => ordinary(r) + (r.specialDepreciation ?? 0)],
      ['expense', (r) => r.businessAmount],
      ['closing', (r) => r.closingBookValue],
    ]
    for (const [col, pick] of columns)
      page.amount(
        cell(grid, col, row),
        of.reduce((s, r) => s + pick(r), 0),
        { size: 8 },
      )
  }
  if (!fits) {
    // 入りきらない分は最後の行にまとめる（計が損益⑱と合うようにする。内訳は固定資産台帳を添える）。
    const rest = rows.slice(slots - 1)
    page.text(cell(grid, 'name', slots - 1), `ほか${rest.length}件`, { size: 8 })
    sums(rest, slots - 1)
    page.text(cell(grid, 'note', slots - 1), '別紙のとおり', { size: 7 })
  }
  if (rows.length > 0) sums(rows, slots)
}

/** 取得価額をそのまま経費にする資産（少額特例）。償却はしないので、償却の欄は空けておく。 */
const isExpensed = (r: DepreciationRow): boolean => r.depreciationMethod === 'minor_special'

/** ホ 本年分の普通償却費。 */
const ordinary = (r: DepreciationRow): number => (isExpensed(r) ? 0 : r.depreciationAmount)

function drawAsset(
  page: FormPage,
  grid: AoiroLayout['depreciation'],
  r: DepreciationRow,
  row: number,
): void {
  const at = (col: DepreciationCol): FormRect => cell(grid, col, row)
  const upper = (col: DepreciationCol): FormRect => ({ ...at(col), y1: at(col).y0 + grid.upper })
  const lower = (col: DepreciationCol): FormRect => ({ ...at(col), y0: at(col).y0 + grid.upper })
  const size = { size: 8 }
  const middle: TextOptions = { align: 'center', size: 8, pad: 3 }
  const special = r.specialDepreciation ?? 0

  page.text(at('name'), r.name, size)
  if (r.acquiredDate) {
    const { era, year } = eraOf(r.acquiredDate)
    page.text(upper('era'), era, middle)
    page.text(upper('year'), String(year), middle)
    page.text(upper('month'), String(Number(r.acquiredDate.slice(5, 7))), middle)
  }
  // 繰延資産（開業費・礼金など）は物ではないので、数量を書かない。
  page.text(
    lower('quantity'),
    r.kind === 'deferred' || r.kind === 'prepaid' ? '' : String(r.quantityOrArea),
    { align: 'right', size: 7 },
  )
  page.amount(upper('cost'), r.acquisitionCost, size)
  // 下段の括弧は印字済み。償却保証額は括弧の中に入れる。
  if (r.guaranteeAmount != null) page.amount(lower('cost'), r.guaranteeAmount, { size: 7, pad: 42 })
  if (!isExpensed(r)) {
    page.amount(at('basis'), r.basis, size)
    page.text(at('method'), METHOD_SHORT[r.depreciationMethod] ?? '', middle)
    page.text(at('life'), r.usefulLife == null ? '' : String(r.usefulLife), middle)
    page.text(at('rate'), r.rateText, middle)
    // 「／12」は様式に印字済み。分子の月数だけを上半分に書く。
    page.text(upper('months'), r.months == null ? '' : String(r.months), middle)
    page.amount(at('amount'), r.depreciationAmount, size)
    page.amount(at('special'), special, size)
    page.amount(at('total'), r.depreciationAmount + special, size)
    page.amount(at('closing'), r.closingBookValue, size)
  }
  page.text(at('ratio'), ratioText(r.businessUseRatio), middle)
  page.amount(at('expense'), r.businessAmount, size)
  page.text(at('note'), r.note, { size: 7 })
}

/** ページ4 貸借対照表。 */
function drawBalanceSheet(
  page: FormPage,
  f: AoiroLayout['sheet'],
  { balanceSheet: sheet }: BlueStatementReport,
  { year, startDate, endDate }: YearInfo,
): void {
  const small: TextOptions = { align: 'center', size: 9, pad: 0 }
  page.text(f.asOf[0], String(year - 2018), small)
  monthDay(page, [f.asOf[1], f.asOf[2]], endDate, small)
  monthDay(page, f.dates.assetOpening, startDate, small)
  monthDay(page, f.dates.liabOpening, startDate, small)
  monthDay(page, f.dates.assetClosing, endDate, small)
  monthDay(page, f.dates.liabClosing, endDate, small)

  const label: TextOptions = { align: 'center', size: 9 }
  for (const r of sheet.assets) {
    const row = f.rowOf(r.row)
    page.text(cell(f, 'assetLabel', row), r.label, label)
    page.amount(cell(f, 'assetOpening', row), r.opening)
    page.amount(cell(f, 'assetClosing', row), r.closing)
  }
  for (const r of sheet.liabilities) {
    const row = f.rowOf(r.row)
    page.text(cell(f, 'liabLabel', row), r.label, label)
    page.amount(cell(f, 'liabOpening', row), r.opening)
    page.amount(cell(f, 'liabClosing', row), r.closing)
  }
  page.amount(cell(f, 'assetOpening', f.totalRow), sheet.assetTotal.opening)
  page.amount(cell(f, 'assetClosing', f.totalRow), sheet.assetTotal.closing)
  page.amount(cell(f, 'liabOpening', f.totalRow), sheet.liabTotal.opening)
  page.amount(cell(f, 'liabClosing', f.totalRow), sheet.liabTotal.closing)
}
