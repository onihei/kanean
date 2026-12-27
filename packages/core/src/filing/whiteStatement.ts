import {
  yen,
  type BlueStatementReport,
  type FilingSheetGroup,
  type FilingSheetItem,
  type FormBox,
  type Yen,
} from '@kanean/shared'
import { assetGroups } from './assets.js'
import { ask, box, money, screen, tableRow } from './items.js'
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

/**
 * 白色申告の収支内訳書（一般用・営業等）。青色申告決算書と違い、売上と仕入は月別ではなく取引先ごとに入れ、
 * 棚卸は仕入の画面に入れる。貸借対照表は無い。
 */
export function whiteStatementGroups(
  bs: BlueStatementReport,
  profile: FilingProfile,
  year: number,
): FilingSheetGroup[] {
  const { pl, summary } = bs
  const { beforeFamily } = whiteTotals(bs)
  return [
    startScreen(year, '収支内訳書', askSubmission),
    screen('statement', 'sales', '収入金額の入力', salesItems(bs), {
      guide: '「1 売上（収入）金額」の［入力］で開く。入れたら［次へ進む］で戻る',
    }),
    screen('statement', 'purchases', '仕入金額の入力', purchaseItems(bs), {
      guide: '「6 仕入金額」の［入力］で開く',
    }),
    screen(
      'statement',
      'salary',
      '給料賃金の入力',
      wageItems('給料賃金', bs.salary, { count: 3, pay: '給料賃金', about: '年齢・従事月数' }),
      { guide: '「11 給料賃金」の［入力］で開く。3人まで1人ずつ、残りは「その他」にまとめる' },
    ),
    ...assetGroups(bs.depreciation.rows, year, '13 減価償却費'),
    screen('statement', 'rent', '地代家賃の入力', rentItems(bs), {
      guide: '「15 地代家賃」の［入力］で開く。入れられるのは2件まで',
    }),
    screen('statement', 'interest', '利子割引料の入力', interestItems(bs), {
      guide: '「16 利子割引料」の［入力］で開く',
    }),
    screen('statement', 'fees', '税理士・弁護士等の報酬・料金の入力', feeItems(bs), {
      guide: FEE_GUIDE,
    }),
    screen('statement', 'family', '事業専従者の氏名等の入力', familyItems(bs), {
      guide: '「事業専従者の氏名等」の［入力］で開く',
    }),
    screen('statement', 'pl', '収支内訳書（一般用・営業等）の入力', incomeStatementItems(bs), {
      guide: '金額の見出しを押すと欄が開く。合計が帳簿と同じになったら［次へ進む］',
    }),
    screen('statement', 'income', '所得金額の確認', [
      money('verify', '専従者控除前の所得金額', beforeFamily),
      ...(summary.familyDeduction !== 0
        ? [money('verify', '専従者控除', summary.familyDeduction)]
        : []),
      money('verify', '所得金額', pl.income.amount),
    ]),
    ownerScreen(profile),
  ]
}

/** 青色申告決算書では経費の下で足し引きする貸倒引当金の戻入と繰入を、収入（その他の収入）と経費に入れたときの合計。 */
function whiteTotals({ pl }: BlueStatementReport): {
  revenue: Yen
  expense: Yen
  beforeFamily: Yen
} {
  return {
    revenue: yen(pl.sales.amount + pl.reserveBack.amount),
    expense: yen(pl.expenseTotal.amount + pl.reserveIn.amount),
    beforeFamily: yen(pl.netBeforeAdjust.amount + pl.reserveBack.amount - pl.reserveIn.amount),
  }
}

function salesItems({
  monthly: m,
  salesPartners,
  pl: { reserveBack },
}: BlueStatementReport): FilingSheetItem[] {
  const sales = yen(m.salesTotal - m.homeConsumption - m.miscIncome)
  const partners = partnerItems('売上先', '売上（収入）金額', salesPartners, 4)
  return [
    ...(partners.length > 0
      ? partners
      : [
          money(
            'input',
            '上記以外の売上先の計',
            sales,
            '売上の仕訳に取引先を付けると、売上先ごとに出る',
          ),
        ]),
    money('verify', '売上（収入）金額の合計', sales),
    money('input', '売上（収入）金額の合計のうち軽減税率対象', m.reducedSales),
    money('input', '家事消費', m.homeConsumption),
    money(
      'input',
      'その他の収入',
      yen(m.miscIncome + reserveBack.amount),
      reserveBack.amount !== 0
        ? `貸倒引当金の戻入（${reserveBack.amount.toLocaleString('ja-JP')}円）を含む`
        : null,
    ),
  ]
}

function purchaseItems({
  monthly: m,
  purchasePartners,
  pl,
}: BlueStatementReport): FilingSheetItem[] {
  if ([pl.openStock, pl.purchase, pl.closeStock].every((b) => b.amount === 0)) return []
  const partners = partnerItems('仕入先', '仕入金額', purchasePartners, 4)
  return [
    money('input', '期首商品（製品）棚卸高', pl.openStock.amount),
    ...(partners.length > 0
      ? partners
      : [
          money(
            'input',
            '上記以外の仕入先の計',
            pl.purchase.amount,
            '仕入の仕訳に取引先を付けると、仕入先ごとに出る',
          ),
        ]),
    money('verify', '仕入金額の合計', pl.purchase.amount),
    money('input', '仕入金額の合計のうち軽減税率対象', m.reducedPurchases),
    money('input', '期末商品（製品）棚卸高', pl.closeStock.amount),
  ]
}

/** 事業専従者。控除額はコーナーが計算する。 */
function familyItems({ summary: { familyWorkers: f } }: BlueStatementReport): FilingSheetItem[] {
  const people = [
    ...(f.spouse ? ['配偶者'] : []),
    ...Array.from({ length: f.others }, (_, i) =>
      f.others === 1 ? 'そのほかの家族' : `そのほかの家族 ${i + 1}人目`,
    ),
  ]
  return people.map((who) => tableRow('事業専従者', who).ask('氏名・続柄・生年月日・従事月数'))
}

/** 収支内訳書の経費の欄。並びも青色申告決算書と違う。verify は、専用の画面から入れるもの。 */
const EXPENSES: readonly { code: string; box: string; kind: 'input' | 'verify' }[] = [
  { code: 'EXP_SALARY', box: '⑪', kind: 'verify' },
  { code: 'EXP_OUTSRC', box: '⑫', kind: 'input' },
  { code: 'EXP_DEP', box: '⑬', kind: 'verify' },
  { code: 'EXP_BADDEBT', box: '⑭', kind: 'input' },
  { code: 'EXP_RENT', box: '⑮', kind: 'verify' },
  { code: 'EXP_INTEREST', box: '⑯', kind: 'verify' },
  { code: 'EXP_TAX', box: 'イ', kind: 'input' },
  { code: 'EXP_PACK', box: 'ロ', kind: 'input' },
  { code: 'EXP_UTIL', box: 'ハ', kind: 'input' },
  { code: 'EXP_TRAVEL', box: 'ニ', kind: 'input' },
  { code: 'EXP_COMM', box: 'ホ', kind: 'input' },
  { code: 'EXP_AD', box: 'ヘ', kind: 'input' },
  { code: 'EXP_ENT', box: 'ト', kind: 'input' },
  { code: 'EXP_INS', box: 'チ', kind: 'input' },
  { code: 'EXP_REPAIR', box: 'リ', kind: 'input' },
  { code: 'EXP_SUPPLY', box: 'ヌ', kind: 'input' },
  { code: 'EXP_WELFARE', box: 'ル', kind: 'input' },
]
/** 科目名を自分で書く行（ヲ〜タ）の数。 */
const BLANK_LINES = 5

function incomeStatementItems(bs: BlueStatementReport): FilingSheetItem[] {
  const { pl, summary } = bs
  const used = (b: FormBox): boolean => b.amount !== 0
  const { revenue, expense, beforeFamily } = whiteTotals(bs)
  const lines = [
    { ...pl.reserveIn, code: 'AOIRO.PL.EXP_BLANK_RESERVE', label: '貸倒引当金繰入額' },
    ...withoutFees(bs),
  ]
  const lineOf = (code: string) => lines.find((e) => e.code === `AOIRO.PL.${code}`)
  const total = (of: readonly FormBox[]) => yen(of.reduce((sum, e) => sum + e.amount, 0))
  const fees = feeLine(bs)
  const blankLines = BLANK_LINES - fees.length
  const blanks = lines.filter((e) => e.code.startsWith('AOIRO.PL.EXP_BLANK_') && used(e))
  const overflow = blanks.slice(blankLines)
  const misc = total([...overflow, ...lines.filter((e) => e.code === 'AOIRO.PL.EXP_MISC')])
  const own = EXPENSES.filter((e) => /^[⑪-⑯]$/.test(e.box)).flatMap((e) => lineOf(e.code) ?? [])
  return [
    periodItem(bs),
    money('verify', '④ 収入金額の合計', revenue),
    ...(used(pl.costOfSales) ? [money('verify', '⑨ 差引原価', pl.costOfSales.amount)] : []),
    ...EXPENSES.flatMap(({ code, box: number, kind }) => {
      const line = lineOf(code)
      return line && used(line) ? [box(kind, { ...line, box: number })] : []
    }),
    ...fees,
    ...blanks.slice(0, blankLines).map((e) => box('input', { ...e, box: null }, BLANK_LINE_NOTE)),
    ...(misc !== 0
      ? [
          money(
            'input',
            'レ 雑費',
            misc,
            overflow.length > 0
              ? `書ききれない${overflow.map((e) => e.label).join('・')}を含む`
              : null,
          ),
        ]
      : []),
    money('verify', '⑰ その他の経費の小計', yen(expense - total(own))),
    money('verify', '⑱ 経費計', expense),
    money('verify', '⑲ 専従者控除前の所得金額', beforeFamily),
    ...(summary.familyDeduction !== 0
      ? [money('verify', '⑳ 専従者控除', summary.familyDeduction)]
      : [
          ask(
            '事業専従者の氏名等',
            '専ら事業に従事している家族がいれば、「決算書」の画面に人数を入れてから、ここで氏名などを入れる',
          ),
        ]),
    money('verify', '㉑ 所得金額', pl.income.amount),
    ...specialNoteItems(bs),
  ]
}
