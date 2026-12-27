import {
  BS_ASSET_ROW_LABELS,
  BS_LIAB_ROW_LABELS,
  type BlueStatementReport,
  type BsFormRow,
  type FilingSheetGroup,
  type FilingSheetItem,
  type FormBox,
  type Yen,
} from '@kanean/shared'
import { assetGroups } from './assets.js'
import { box, money, screen, tableRow, text } from './items.js'
import type { FilingProfile } from './sheet.js'
import {
  askSubmission,
  BLANK_LINE_NOTE,
  FEE_GUIDE,
  feeItems,
  feeLine,
  interestItems,
  ownerScreen,
  partnerItems,
  periodItem,
  rentItems,
  specialNoteItems,
  startScreen,
  wageItems,
  withoutFees,
} from './statementItems.js'
import { whiteStatementGroups } from './whiteStatement.js'

const ASSETS = '資産の部'
const LIABILITIES = '負債・資本の部'

/** 決算書。［入力］で開く画面を先に済ませ、最後に全体の画面で合計を見比べる。 */
export function statementGroups(
  bs: BlueStatementReport,
  profile: FilingProfile,
  year: number,
): FilingSheetGroup[] {
  const groups =
    bs.summary.filingType === 'white'
      ? whiteStatementGroups(bs, profile, year)
      : blueStatementGroups(bs, profile, year)
  return groups.filter((g) => g.items.length > 0)
}

function blueStatementGroups(
  bs: BlueStatementReport,
  profile: FilingProfile,
  year: number,
): FilingSheetGroup[] {
  const { pl, summary } = bs
  return [
    startScreen(
      year,
      '青色申告決算書',
      summary.eTax
        ? text(
            'select',
            '提出方法',
            'e-Tax',
            '青色申告特別控除の額が、期限までに e-Tax で送ることを前提にしている',
          )
        : askSubmission,
    ),
    screen('statement', 'sales', '売上（収入）金額・仕入金額の入力', monthlyItems(bs), {
      guide: '「1 売上（収入）金額」の［入力］で開く。月別に入れて［次へ進む］で戻る',
    }),
    screen(
      'statement',
      'sales-partners',
      '売上（収入）金額の明細の入力',
      partnerItems('売上先', '売上（収入）金額', bs.salesPartners, 3),
      {
        guide: '売上（収入）金額・仕入金額の入力の画面で［売上先を入力する］',
      },
    ),
    screen(
      'statement',
      'purchase-partners',
      '仕入金額の明細の入力',
      partnerItems('仕入先', '仕入金額', bs.purchasePartners, 3),
      {
        guide: '売上（収入）金額・仕入金額の入力の画面で［仕入先を入力する］',
      },
    ),
    ...assetGroups(bs.depreciation.rows, year, '18 減価償却費'),
    screen(
      'statement',
      'salary',
      '給料賃金の入力',
      wageItems('給料賃金', bs.salary, { count: 4, pay: '給料賃金', about: '年齢・従事月数' }),
      { guide: '「20 給料賃金」の［入力］で開く。4人まで1人ずつ、残りは「その他」にまとめる' },
    ),
    screen('statement', 'interest', '利子割引料の入力', interestItems(bs), {
      guide: '「22 利子割引料」の［入力］で開く',
    }),
    screen('statement', 'rent', '地代家賃の入力', rentItems(bs), {
      guide: '「23 地代家賃」の［入力］で開く。入れられるのは2件まで',
    }),
    screen('statement', 'fees', '税理士・弁護士等の報酬・料金の入力', feeItems(bs), {
      guide: FEE_GUIDE,
    }),
    screen('statement', 'reserve', '貸倒引当金の入力', reserveItems(bs), {
      guide: '「39 貸倒引当金」の［入力］で開く',
    }),
    screen(
      'statement',
      'family',
      '専従者給与の入力',
      wageItems('専従者給与', bs.senju, { pay: '給料', about: '続柄・生年月日・従事月数' }),
      { guide: '「38 専従者給与」の［入力］で開く' },
    ),
    screen('statement', 'pl', '決算書（一般用）の入力', incomeStatementItems(bs), {
      guide: '金額の見出しを押すと欄が開く。合計が帳簿と同じになったら［次へ進む］',
    }),
    screen('statement', 'deduction', '青色申告特別控除の入力', deductionItems(bs), {
      guide: '種類選択の画面で［次へ進む］。先に出る説明は閉じる',
    }),
    screen('statement', 'balance', '貸借対照表（一般用）の入力', balanceSheetItems(bs), {
      guide: '期首と期末のどちらも「一致」と出たら［次へ進む］',
    }),
    screen('statement', 'income', '所得金額の確認', [
      money('verify', '青色申告特別控除前の所得金額', pl.incomeBeforeDeduction.amount),
      money('verify', '青色申告特別控除額', pl.blueDeduction.amount),
      money('verify', '所得金額', pl.income.amount),
    ]),
    ownerScreen(profile),
  ]
}

/** 月別の売上と仕入。年計はコーナーが計算する。 */
function monthlyItems({ monthly: m }: BlueStatementReport): FilingSheetItem[] {
  const table = '月別の入力'
  const row = (name: string) => tableRow(table, name)
  const both = (kind: 'input' | 'verify', name: string, sales: Yen, purchases: Yen) => [
    row(name).money(kind, '売上（収入）金額', sales),
    row(name).money(kind, '仕入金額', purchases),
  ]
  return [
    ...m.rows.flatMap((r) => both('input', `${r.month}月`, r.sales, r.purchases)),
    row('家事消費等').money('input', '売上（収入）金額', m.homeConsumption),
    row('雑収入').money('input', '売上（収入）金額', m.miscIncome),
    ...both('verify', '合計', m.salesTotal, m.purchasesTotal),
    ...both('input', 'うち軽減税率対象', m.reducedSales, m.reducedPurchases),
  ]
}

function reserveItems({ reserveAllowance: r }: BlueStatementReport): FilingSheetItem[] {
  if (r.total === 0) return []
  return [
    money(
      'input',
      '年末における一括評価による貸倒引当金の繰入れの対象となる貸金の合計額',
      r.grossReceivables,
    ),
    money('verify', '本年分繰入限度額', r.limit, `貸金の合計額の${r.rate * 100}%`),
    money('input', '本年分繰入額', r.lumpReserve),
  ]
}

const MISC = 'AOIRO.PL.EXP_MISC'
/** 専用の画面から入れる経費。「決算書（一般用）の入力」では、合計だけ見比べる。 */
const OWN_SCREEN = new Set([
  'AOIRO.PL.EXP_DEP',
  'AOIRO.PL.EXP_SALARY',
  'AOIRO.PL.EXP_INTEREST',
  'AOIRO.PL.EXP_RENT',
])

function incomeStatementItems(bs: BlueStatementReport): FilingSheetItem[] {
  const { pl } = bs
  const used = (b: FormBox): boolean => b.amount !== 0
  const lines = withoutFees(bs).filter(used)
  const isBlank = (e: FormBox): boolean => e.code.startsWith('AOIRO.PL.EXP_BLANK_')
  return [
    periodItem(bs),
    box('verify', pl.sales),
    ...(used(pl.openStock) ? [box('input', pl.openStock)] : []),
    ...(used(pl.purchase) ? [box('verify', pl.purchase)] : []),
    ...(used(pl.closeStock) ? [box('input', pl.closeStock)] : []),
    ...lines
      .filter((e) => !isBlank(e) && e.code !== MISC)
      .map((e) => box(OWN_SCREEN.has(e.code) ? 'verify' : 'input', e)),
    ...feeLine(bs),
    ...lines.filter(isBlank).map((e) => box('input', e, BLANK_LINE_NOTE)),
    ...lines.filter((e) => e.code === MISC).map((e) => box('input', e)),
    box('verify', pl.expenseTotal),
    box('verify', pl.netBeforeAdjust),
    ...(used(pl.reserveBack) ? [box('input', pl.reserveBack)] : []),
    ...[pl.senju, pl.reserveIn].filter(used).map((b) => box('verify', b)),
    box('verify', pl.incomeBeforeDeduction),
    ...specialNoteItems(bs),
  ]
}

function deductionItems({ summary }: BlueStatementReport): FilingSheetItem[] {
  return [
    text('select', '青色申告特別控除額', `${summary.deductionLimit / 10_000}万円`, summary.basis),
    text(
      'select',
      '優良な電子帳簿の要件を満たし、届出書を出しているか',
      summary.qualifiedBooks ? 'はい' : 'いいえ',
    ),
    text('select', '引き続き貸借対照表を作成するか', 'はい'),
  ]
}

/** 貸借対照表の、様式に印字のある行。 */
const OWNER_DRAW_ROW = 24
const OWNER_PAID_ROW = 22
const INCOME_ROW = 24

function balanceSheetItems({ balanceSheet: sheet }: BlueStatementReport): FilingSheetItem[] {
  const side = (
    table: string,
    rows: readonly BsFormRow[],
    labels: Readonly<Record<number, string>>,
    closingOnly: number,
    total: { opening: Yen; closing: Yen },
  ) => [
    ...rows.flatMap((r) => {
      const at = tableRow(table, r.label ?? labels[r.row] ?? `${r.row}行目`)
      if (table === LIABILITIES && r.row === INCOME_ROW && !r.label)
        return [at.money('verify', '期末', r.closing)]
      const closing = at.money('input', '期末', r.closing)
      return r.row === closingOnly && !r.label
        ? [closing]
        : [at.money('input', '期首', r.opening), closing]
    }),
    tableRow(table, '合計', `${table}の合計`).money('verify', '期首', total.opening),
    tableRow(table, '合計', `${table}の合計`).money('verify', '期末', total.closing),
  ]
  return [
    ...side(ASSETS, sheet.assets, BS_ASSET_ROW_LABELS, OWNER_DRAW_ROW, sheet.assetTotal),
    ...side(LIABILITIES, sheet.liabilities, BS_LIAB_ROW_LABELS, OWNER_PAID_ROW, sheet.liabTotal),
  ]
}
