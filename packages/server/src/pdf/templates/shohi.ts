import type { TemplatePage } from '../assets.js'
import type { FormRect } from '../formPage.js'
import type { Span } from './kakutei.js'

/**
 * 消費税及び地方消費税の申告書（第一表・第二表）と付表4-3・5-3・6 の欄の位置。
 *
 * 座標は様式画像（2481×3508px・左上原点）の罫線の実測値。個人の令和5〜8年分に使う
 * （令和9年分からは、飲食料品の税率 1% の欄が加わった別の様式になる）。
 * - shohi_r08.pdf … 第一表 簡易課税用・第一表 一般用・第二表・付表6 の順
 * - shohi_fuhyo_kani.pdf … 付表4-3（1ページ）と付表5-3（2ページ）
 */
export const SHOHI_WIDTH = 2481

const rect = (x: Span, y: Span): FormRect => ({ x0: x[0], x1: x[1], y0: y[0], y1: y[1] })
/** 続いた行の境界から、行ごとの上下を作る。 */
const spans = (edges: readonly number[]): Span[] =>
  edges.slice(1).map((y, i): Span => [edges[i], y])

/** 印字済みの末尾の 0（千円未満・百円未満）と、その左端の x。 */
export interface PrintedZeros {
  count: 2 | 3
  left: number
}

/** 元号・年・月・日の4つの枠。 */
export type DateCells = readonly [FormRect, FormRect, FormRect, FormRect]
const dateCells = (edges: readonly [number, number, number, number, number], y: Span): DateCells =>
  spans(edges).map((x) => rect(x, y)) as unknown as DateCells

// --- 第一表 ------------------------------------------------------------------

/** 第一表の金額欄（①〜㉖の G 番号）。末尾の 0 が印字されている欄は zeros を持つ。 */
const FIRST_AMOUNT: Span = [572, 1408]
const FIRST_NATIONAL = spans([
  1423, 1497, 1570, 1644, 1717, 1790, 1863, 1937, 2010, 2084, 2157, 2231, 2304, 2378, 2451, 2525,
  2598,
])
const FIRST_LOCAL = spans([2647, 2721, 2794, 2868, 2941, 3015, 3088, 3162, 3235, 3309])
const THOUSAND: PrintedZeros = { count: 3, left: 1298 }
const HUNDRED: PrintedZeros = { count: 2, left: 1332 }

export interface AmountField {
  rect: FormRect
  zeros?: PrintedZeros
}

const national = (box: number, zeros?: PrintedZeros): AmountField => ({
  rect: rect(FIRST_AMOUNT, FIRST_NATIONAL[box - 1]),
  zeros,
})
const local = (box: number, zeros?: PrintedZeros): AmountField => ({
  rect: rect(FIRST_AMOUNT, FIRST_LOCAL[box - 17]),
  zeros,
})

const FIRST_AMOUNTS = {
  taxBase: national(1, THOUSAND),
  salesTax: national(2),
  recoveredTax: national(3),
  purchaseCredit: national(4),
  returnTax: national(5),
  badDebtTax: national(6),
  creditTotal: national(7),
  nationalRefund: national(8),
  nationalTax: national(9, HUNDRED),
  interimNational: national(10, HUNDRED),
  nationalPayable: national(11, HUNDRED),
  nationalInterimRefund: national(12, HUNDRED),
  periodSales: national(15),
  basePeriodSales: national(16),
  localBaseRefund: local(17),
  localBase: local(18, HUNDRED),
  localRefund: local(19),
  localTax: local(20, HUNDRED),
  interimLocal: local(21, HUNDRED),
  localPayable: local(22, HUNDRED),
  localInterimRefund: local(23, HUNDRED),
} as const

const HEADER: Span = [426, 1250]
const FIRST_HEADER = {
  taxOffice: rect([643, 1050], [26, 125]),
  postalLeft: rect([355, 570], [125, 198]),
  postalRight: rect([618, 829], [125, 198]),
  address: rect(HEADER, [271, 419]),
  phone: [
    rect([426, 672], [419, 492]),
    rect([708, 935], [419, 492]),
    rect([971, 1250], [419, 492]),
  ],
  businessName: rect(HEADER, [566, 688]),
  nameKana: rect(HEADER, [786, 860]),
  name: rect(HEADER, [860, 982]),
  from: dateCells([230, 355, 476, 608, 743], [1080, 1154]),
  to: dateCells([230, 355, 476, 608, 743], [1203, 1276]),
  returnTypeText: rect([829, 1250], [1105, 1178]),
  returnType: rect([900, 975], [1178, 1252]),
} as const

const RIGHT: Span = [2230, 2378]
/** 付記事項（割賦基準・延払基準・工事進行基準・現金主義会計）の4行。 */
const NOTES = spans([1325, 1423, 1497, 1570, 1644]).map((y) => rect(RIGHT, y))
/** 事業区分（第1種〜第6種）の6行。 */
const CATEGORY_ROWS = spans([1790, 1863, 1937, 2010, 2084, 2157, 2231])

// --- 付表（A・B・C の3列） ----------------------------------------------------

/** 付表の1行。C 欄は転記先の注記があるぶん、記入できる範囲が狭いことがある。 */
export interface ScheduleRow {
  reduced: FormRect
  standard: FormRect
  total: FormRect
  /** 末尾の 000 が印字されている（課税標準額の行）。 */
  thousands?: boolean
}

/** 付表に印字された 000 / 00 の左端の、列の右端からの距離。 */
export const SCHEDULE_THOUSANDS_INSET = 55
export const SCHEDULE_HUNDREDS_INSET = 38

interface Columns {
  reduced: Span
  standard: Span
  total: Span
}

const row = (cols: Columns, y: Span, totalY: Span = y, thousands?: boolean): ScheduleRow => ({
  reduced: rect(cols.reduced, y),
  standard: rect(cols.standard, y),
  total: rect(cols.total, totalY),
  thousands,
})

export interface ScheduleHeader {
  from: DateCells
  to: DateCells
  name: FormRect
}

const COLS43: Columns = { reduced: [794, 1238], standard: [1312, 1756], total: [1830, 2274] }
const SCHEDULE43 = {
  header: {
    from: dateCells([387, 498, 572, 646, 720], [370, 446]),
    to: dateCells([868, 979, 1053, 1127, 1201], [370, 446]),
    name: rect([1423, 1978], [332, 446]),
  } satisfies ScheduleHeader,
  taxBase: row(COLS43, [625, 763], undefined, true), // ①
  taxableSales: row(COLS43, [809, 947]), // ①-1
  salesTax: row(COLS43, [1015, 1130]), // ②
  recoveredTax: row(COLS43, [1172, 1321], [1206, 1321]), // ③
  purchaseCredit: row(COLS43, [1363, 1512], [1397, 1512]), // ④
  returnTax: row(COLS43, [1554, 1709], [1594, 1709]), // ⑤
  badDebtTax: row(COLS43, [1709, 1892], [1754, 1892]), // ⑥
  creditTotal: row(COLS43, [1892, 2076], [1938, 2076]), // ⑦
  // ⑧以降は合計欄だけ。⑨⑪⑬ は末尾の 00 が印字されている。
  nationalRefund: rect(COLS43.total, [2122, 2237]),
  nationalTax: rect(COLS43.total, [2283, 2398]),
  localBaseRefund: rect(COLS43.total, [2466, 2586]),
  localBase: rect(COLS43.total, [2654, 2774]),
  localRefund: rect(COLS43.total, [2842, 2962]),
  localTax: rect(COLS43.total, [3030, 3150]),
} as const

const COLS53: Columns = { reduced: [949, 1324], standard: [1399, 1774], total: [1849, 2316] }
const COLS53_SALES: Columns = { ...COLS53, total: [1849, 2149] }
const COLS53B: Columns = { reduced: [1282, 1582], standard: [1657, 1957], total: [2032, 2332] }
const SCHEDULE53 = {
  header: {
    from: dateCells([349, 461, 536, 611, 686], [289, 367]),
    to: dateCells([836, 949, 1024, 1099, 1174], [289, 367]),
    name: rect([1399, 1961], [238, 367]),
  } satisfies ScheduleHeader,
  salesTax: row(COLS53, [543, 621]), // ①
  recoveredTax: row(COLS53, [660, 738]), // ②
  returnTax: row(COLS53, [777, 855]), // ③
  creditBase: row(COLS53, [855, 972]), // ④
  onlyCategory: rect([499, 574], [1128, 1245]), // みなし仕入率の番号
  onlyCredit: row(COLS53, [1167, 1245]), // ⑤
  salesTotal: row(COLS53_SALES, [1498, 1596]), // ⑥
  /** ⑦〜⑫ 事業区分別の課税売上高（税抜き）。 */
  sales: spans([1596, 1713, 1830, 1947, 2064, 2181, 2297]).map((y) =>
    row(COLS53_SALES, y, [y[0] + 38, y[1]]),
  ),
  shares: spans([1596, 1713, 1830, 1947, 2064, 2181, 2297]).map((y) => rect([2224, 2316], y)),
  salesTaxTotal: row(COLS53, [2472, 2570]), // ⑬
  /** ⑭〜⑲ 事業区分別の消費税額。 */
  categoryTax: spans([2570, 2688, 2805, 2922, 3039, 3156, 3272]).map((y) => row(COLS53, y)),
} as const

/** 付表5-3 の2枚目（控除対象仕入税額の計算式区分）。欄番号 ⑳〜㊱ をキーにする。 */
const SCHEDULE53B = {
  principle: row(COLS53B, [479, 674]), // ⑳
  one75Category: rect([1057, 1132], [966, 1064]),
  one75: row(COLS53B, [927, 1064]), // ㉑
  two75: Object.fromEntries(
    spans([
      1239, 1317, 1434, 1551, 1668, 1784, 1901, 2018, 2135, 2252, 2369, 2486, 2603, 2720, 2837,
      2954,
    ]).map((y, i): [string, ScheduleRow] => [
      [...'㉒㉓㉔㉕㉖㉗㉘㉙㉚㉛㉜㉝㉞㉟㊱'][i],
      row(COLS53B, y),
    ]),
  ),
  selected: row(COLS53B, [3130, 3227]), // ㊲
} as const

interface Schedule6 {
  header: ScheduleHeader
  taxableSales: ScheduleRow
  taxBase: ScheduleRow
  salesTax: ScheduleRow
  recoveredTax: ScheduleRow
  returnTax: ScheduleRow
  creditBase: ScheduleRow
  specialCredit: ScheduleRow
  badDebtTax: ScheduleRow
}

const COLS6: Columns = { reduced: [788, 1238], standard: [1313, 1763], total: [1838, 2288] }
const SCHEDULE6: Schedule6 = {
  header: {
    from: dateCells([376, 488, 563, 638, 713], [400, 478]),
    to: dateCells([863, 976, 1051, 1126, 1201], [400, 478]),
    name: rect([1426, 1988], [336, 478]),
  },
  taxableSales: row(COLS6, [856, 1021]), // ①
  taxBase: row(COLS6, [1068, 1209], undefined, true), // ②
  salesTax: row(COLS6, [1279, 1420], [1256, 1420]), // ③
  recoveredTax: row(COLS6, [1420, 1608], [1467, 1608]), // ④
  returnTax: row(COLS6, [1608, 1795], [1655, 1795]), // ⑤
  creditBase: row(COLS6, [1795, 1983]), // ⑥
  specialCredit: row(COLS6, [2253, 2441], [2300, 2441]), // ⑦
  badDebtTax: row(COLS6, [2710, 2898], [2757, 2898]), // ⑧
}

// --- 第二表 ------------------------------------------------------------------

const SECOND_AMOUNT: Span = [1480, 2262]
const SECOND_HEADER: Span = [517, 1284]
const second = (y0: number, y1: number): FormRect => rect(SECOND_AMOUNT, [y0, y1])
const SECOND = {
  postalLeft: rect([446, 660], [161, 234]),
  postalRight: rect([703, 913], [161, 234]),
  address: rect(SECOND_HEADER, [308, 455]),
  phone: [
    rect([517, 735], [455, 528]),
    rect([771, 1034], [455, 528]),
    rect([1071, 1284], [455, 528]),
  ],
  businessName: rect(SECOND_HEADER, [602, 700]),
  nameKana: rect(SECOND_HEADER, [700, 773]),
  name: rect(SECOND_HEADER, [773, 896]),
  from: dateCells([321, 446, 567, 667, 767], [1018, 1092]),
  to: dateCells([321, 446, 567, 667, 767], [1141, 1214]),
  returnTypeText: rect([1013, 1359], [1116, 1190]),
  returnType: rect([1084, 1159], [1190, 1263]),
  taxBase: { rect: second(1288, 1410), zeros: { count: 3, left: 2159 } as PrintedZeros },
  salesReduced: second(1704, 1777), // ⑤ 6.24%
  salesStandard: second(1777, 1850), // ⑥ 7.8%
  salesTotal: second(1850, 1924), // ⑦
  taxTotal: second(2218, 2315), // ⑪
  taxReduced: second(2535, 2609), // ⑮
  taxStandard: second(2609, 2682), // ⑯
  returnTotal: second(2756, 2853), // ⑰
  returnSales: second(2853, 2926), // ⑱
  localBaseTotal: second(3073, 3147), // ⑳
  localBase: second(3294, 3368), // ㉓
} as const

// --- 年分ごとの違い ------------------------------------------------------------

export interface ShohiLayout {
  pages: {
    firstSimplified: TemplatePage
    firstGeneral: TemplatePage
    second: TemplatePage
    schedule43: TemplatePage
    schedule53: readonly [TemplatePage, TemplatePage]
    schedule6: TemplatePage
  }
  first: {
    header: typeof FIRST_HEADER
    amounts: typeof FIRST_AMOUNTS
    /** ㉖ 合計税額。 */
    total: FormRect
    notes: readonly FormRect[]
  }
  /** 第一表 簡易課税用の右側。 */
  simplified: {
    categorySales: readonly FormRect[]
    categoryShares: readonly FormRect[]
    /** 特例計算適用（令57③）。 */
    ratioSpecial: FormRect
    /** 税額控除に係る経過措置（2割特例・3割特例）。 */
    relief: FormRect
  }
  /** 第一表 一般用の右側。 */
  general: {
    /** 控除税額の計算方法（8＝2割特例・3割特例）。 */
    creditMethod: FormRect
    /** 基準期間の課税売上高（千円）。 */
    basePeriodSales: FormRect
  }
  second: typeof SECOND
  schedule43: typeof SCHEDULE43
  schedule53: typeof SCHEDULE53
  schedule53b: typeof SCHEDULE53B
  schedule6: Schedule6
}

const page = (n: number): TemplatePage => ({ file: 'shohi_r08.pdf', page: n })
const schedule = (n: number): TemplatePage => ({ file: 'shohi_fuhyo_kani.pdf', page: n })

const LAYOUT: ShohiLayout = {
  pages: {
    firstSimplified: page(0),
    firstGeneral: page(1),
    second: page(2),
    schedule43: schedule(0),
    schedule53: [schedule(1), schedule(2)],
    schedule6: page(3),
  },
  first: {
    header: FIRST_HEADER,
    amounts: FIRST_AMOUNTS,
    total: rect(FIRST_AMOUNT, [3358, 3432]),
    notes: NOTES,
  },
  simplified: {
    categorySales: CATEGORY_ROWS.map((y) => rect([1736, 1988], y)),
    categoryShares: CATEGORY_ROWS.map((y) => rect([2059, 2378], y)),
    ratioSpecial: rect(RIGHT, [2231, 2304]),
    relief: rect(RIGHT, [2304, 2378]),
  },
  general: {
    creditMethod: rect(RIGHT, [1717, 2010]),
    basePeriodSales: rect([1842, 2230], [2010, 2084]),
  },
  second: SECOND,
  schedule43: SCHEDULE43,
  schedule53: SCHEDULE53,
  schedule53b: SCHEDULE53B,
  schedule6: SCHEDULE6,
}

/** その年分の様式。令和4年分以前と令和9年分以降は、欄の作りが違うので持たない。 */
export function shohiLayout(year: number): ShohiLayout | null {
  return year >= 2023 && year <= 2026 ? LAYOUT : null
}
