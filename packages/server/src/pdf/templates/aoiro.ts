import type { FormRect } from '../formPage.js'
import type { Span } from './kakutei.js'

/**
 * 青色申告決算書（一般用・4ページ・横長）の欄の位置（年分ごと）。
 *
 * 座標は様式画像（3508×2481px・左上原点）の罫線の実測値。表は [列の左右] × [行の上下] の
 * 組み合わせで表す。様式による違い（行数・見出しの位置）はすべてここに持ち、描画は aoiroForm.ts に1つだけ置く。
 */
export const AOIRO_WIDTH = 3508

const rect = (x: Span, y: Span): FormRect => ({ x0: x[0], x1: x[1], y0: y[0], y1: y[1] })

/** 列（左右）と行の境界（上から）で表した表。 */
export interface GridDef<C extends string> {
  cols: Record<C, Span>
  /** 行の境界。i 行目は rows[i]〜rows[i+1]。 */
  rows: readonly number[]
}

export function cell<C extends string>(grid: GridDef<C>, col: C, row: number): FormRect {
  return rect(grid.cols[col], [grid.rows[row], grid.rows[row + 1]])
}

const BLANK_COUNT = 6
const blanks = Array.from({ length: BLANK_COUNT }, (_, i) => `AOIRO.PL.EXP_BLANK_${i + 1}`)

/** 損益計算書の金額欄（17行・等間隔・3列）。 */
function amountFields(g: {
  top: number
  height: number
  left: Span
  mid: Span
  midLabel: Span
  right: Span
}) {
  const row = (x: Span, i: number): FormRect =>
    rect(x, [g.top + g.height * i, g.top + g.height * (i + 1)])
  const inOrder = (codes: readonly string[], x: Span, first = 0): [string, FormRect][] =>
    codes.map((code, i) => [code, row(x, first + i)])
  return {
    amounts: Object.fromEntries([
      ...inOrder(
        [
          'AOIRO.PL.SALES', // ①
          'AOIRO.PL.OPEN_STOCK',
          'AOIRO.PL.PURCHASE',
          'AOIRO.PL.SUBTOTAL_COST',
          'AOIRO.PL.CLOSE_STOCK',
          'AOIRO.PL.COST',
          'AOIRO.PL.GROSS', // ⑦
          'AOIRO.PL.EXP_TAX',
          'AOIRO.PL.EXP_PACK',
          'AOIRO.PL.EXP_UTIL',
          'AOIRO.PL.EXP_TRAVEL',
          'AOIRO.PL.EXP_COMM',
          'AOIRO.PL.EXP_AD',
          'AOIRO.PL.EXP_ENT',
          'AOIRO.PL.EXP_INS',
          'AOIRO.PL.EXP_REPAIR', // ⑯
        ],
        g.left,
      ),
      ...inOrder(
        [
          'AOIRO.PL.EXP_SUPPLY', // ⑰
          'AOIRO.PL.EXP_DEP',
          'AOIRO.PL.EXP_WELFARE',
          'AOIRO.PL.EXP_SALARY',
          'AOIRO.PL.EXP_OUTSRC',
          'AOIRO.PL.EXP_INTEREST',
          'AOIRO.PL.EXP_RENT',
          'AOIRO.PL.EXP_BADDEBT', // ㉔
          ...blanks, // ㉕〜㉚
          'AOIRO.PL.EXP_MISC', // ㉛
          'AOIRO.PL.EXP_TOTAL', // ㉜
          'AOIRO.PL.NET_BEFORE_ADJ', // ㉝
        ],
        g.mid,
      ),
      ['AOIRO.PL.RESERVE_BACK', row(g.right, 0)], // ㉞
      ['RESERVE_BACK_TOTAL', row(g.right, 3)], // ㊲
      ['AOIRO.PL.SENJU', row(g.right, 4)], // ㊳
      ['AOIRO.PL.RESERVE_IN', row(g.right, 5)], // ㊴
      ['RESERVE_IN_TOTAL', row(g.right, 8)], // ㊷
      ['AOIRO.PL.INCOME_BEFORE', row(g.right, 9)], // ㊸
      ['AOIRO.PL.BLUE_DEDUCT', row(g.right, 10)], // ㊹
      ['AOIRO.PL.INCOME', row(g.right, 11)], // ㊺
    ]) as Record<string, FormRect>,
    /** 空欄行の科目名。 */
    blankLabels: Object.fromEntries(inOrder(blanks, g.midLabel, 8)) as Record<string, FormRect>,
  }
}

type PartnerGrid = GridDef<'name' | 'address' | 'amount'> & {
  /** 登録番号（上段）。取引先を書ける行の数だけある。 */
  regNo: FormRect[]
}

/** 取引先の行（等間隔）＋「上記以外の計」＋「計」。 */
function partnerGrid(
  cols: Record<'name' | 'address' | 'amount' | 'regNo', Span>,
  g: { top: number; height: number; count: number; others: number; total: number },
): PartnerGrid {
  const tops = Array.from({ length: g.count }, (_, i) => g.top + g.height * i)
  return {
    cols,
    rows: [...tops, g.top + g.height * g.count, g.others, g.total],
    regNo: tops.map((y) => rect(cols.regNo, [y, y + g.height / 2])),
  }
}

export type DepreciationCol =
  | 'name'
  | 'era'
  | 'year'
  | 'month'
  | 'quantity'
  | 'cost'
  | 'basis'
  | 'method'
  | 'life'
  | 'rate'
  | 'months'
  | 'amount'
  | 'special'
  | 'total'
  | 'ratio'
  | 'expense'
  | 'closing'
  | 'note'

/** 「月」「日」の2つの枠。 */
type MonthDay = readonly [FormRect, FormRect]

export interface AoiroLayout {
  /** assets/forms/ のファイル名。 */
  template: string
  /** ページ1 損益計算書。 */
  statement: {
    year: FormRect
    address: FormRect
    industry: FormRect
    businessName: FormRect
    name: FormRect
    nameKana: FormRect
    phone: FormRect
    periodFrom: MonthDay
    periodTo: MonthDay
  } & ReturnType<typeof amountFields>
  /** ページ2 月別売上・仕入。0〜11=1〜12月 / 12=家事消費等 / 13=雑収入 / 14=計 / 15=うち軽減税率対象。 */
  monthly: GridDef<'sales' | 'purchases'>
  /** 給料賃金の内訳。0〜3=従業員 / 4=その他（others=人数） / 5=計。 */
  salary: GridDef<'name' | 'others' | 'pay' | 'total'>
  /** 専従者給与の内訳。0〜3=専従者 / 4=計。 */
  family: GridDef<'name' | 'pay' | 'total'>
  /** 地代家賃の内訳（2件）。 */
  rent: GridDef<'payee' | 'paid' | 'expense'>
  /** 貸倒引当金繰入額の計算 ①〜⑤。 */
  reserve: GridDef<'value'>
  /** 青色申告特別控除額の計算。0=⑥ / 1=⑦ / 2=⑧（65・55万円） / 3=⑨ / 4=⑧（10万円） / 5=⑨。 */
  deduction: GridDef<'value'>
  /** ページ3 売上先・仕入先の明細。 */
  partners: Record<'sales' | 'purchase', PartnerGrid>
  /** 減価償却費の計算。0〜6=資産 / 7=計。 */
  depreciation: GridDef<DepreciationCol> & {
    /** 資産の行のうち、取得年月・取得価額を書く上段の高さ。 */
    upper: number
  }
  /** 利子割引料の内訳（2行）。 */
  interest: GridDef<'payee' | 'outstanding' | 'paid' | 'expense'>
  /** 税理士・弁護士等の報酬・料金の内訳（2行）。 */
  fees: GridDef<'payee' | 'paid' | 'expense' | 'withholding'>
  /** 本年中における特殊事情。 */
  specialNotes: FormRect
  /** 損益計算書以外で年分・氏名を書く見出し。様式によって3ページか4ページにある。 */
  heading: { page: 2 | 3; year: FormRect; name: FormRect }
  /** ページ4 貸借対照表。 */
  sheet: GridDef<
    'assetLabel' | 'assetOpening' | 'assetClosing' | 'liabLabel' | 'liabOpening' | 'liabClosing'
  > & {
    /** blueBalanceSheet の様式行（1..24）→ 印字行（0始まり）。 */
    rowOf: (row: number) => number
    totalRow: number
    /** （令和 年 月 日現在）。 */
    asOf: readonly [FormRect, FormRect, FormRect]
    /** 期首・期末の 月 日。 */
    dates: Record<'assetOpening' | 'assetClosing' | 'liabOpening' | 'liabClosing', MonthDay>
  }
}

const steps = (top: number, height: number, count: number): number[] =>
  Array.from({ length: count + 1 }, (_, i) => top + height * i)

const monthDay = (y: Span, month: Span, day: Span): MonthDay => [rect(month, y), rect(day, y)]

/** 令和5年分以降用（令和5〜7年分）。 */
const R05: AoiroLayout = {
  template: 'aoiro_r05.pdf',
  statement: {
    ...amountFields({
      top: 878.5,
      height: 85.06,
      left: [712.5, 1193.5],
      mid: [1789.5, 2270.5],
      midLabel: [1247.5, 1627.5],
      right: [2897.5, 3379.5],
    }),
    year: rect([1140.5, 1316.5], [110, 218]),
    address: rect([1033.5, 1842.5], [304.5, 416.5]),
    industry: rect([1033.5, 1364.5], [528.5, 640.5]),
    businessName: rect([1510.5, 1842.5], [528.5, 640.5]),
    name: rect([2003.5, 2663.5], [338, 416.5]),
    nameKana: rect([2003.5, 2663.5], [304.5, 342]),
    phone: rect([2128, 2663.5], [474, 528.5]),
    periodFrom: monthDay([733.5, 805.5], [2502.5, 2609.5], [2609.5, 2716.5]),
    periodTo: monthDay([733.5, 805.5], [3058.5, 3165.5], [3165.5, 3272.5]),
  },
  monthly: {
    cols: { sales: [380.5, 819.5], purchases: [916.5, 1354.5] },
    rows: steps(378.5, 77.9, 16),
  },
  salary: {
    cols: {
      name: [1484.5, 1967.5],
      others: [1645, 1755],
      pay: [2181.5, 2448.5],
      total: [2706.5, 2973.5],
    },
    rows: steps(378.5, 77.5, 6),
  },
  family: {
    cols: { name: [1484.5, 1860.5], pay: [2181.5, 2448.5], total: [2706.5, 2973.5] },
    rows: steps(979.5, 78.2, 5),
  },
  rent: {
    cols: { payee: [1387.5, 2395.5], paid: [2706.5, 3027.5], expense: [3027.5, 3348.5] },
    rows: [1507.5, 1624.5, 1741.5],
  },
  reserve: {
    cols: { value: [969.5, 1354.5] },
    rows: [1933.5, 2020.5, 2097.5, 2182.5, 2267.5, 2344.5],
  },
  deduction: {
    cols: { value: [2973.5, 3348.5] },
    rows: [1847.5, 1933.5, 2020.5, 2097.5, 2182.5, 2267.5, 2344.5],
  },
  partners: (() => {
    const cols = {
      name: [242.5, 669.5],
      address: [730.5, 1300.5],
      regNo: [1361.5, 1819.5],
      amount: [1880.5, 2277.5],
    } as const
    return {
      sales: partnerGrid(cols, { top: 124.5, height: 112, count: 4, others: 630.5, total: 688.5 }),
      purchase: partnerGrid(cols, {
        top: 744.5,
        height: 112,
        count: 4,
        others: 1251.5,
        total: 1309.5,
      }),
    }
  })(),
  depreciation: {
    cols: {
      name: [242.5, 578.5],
      era: [639.5, 761.5],
      year: [761.5, 822.5],
      month: [822.5, 883.5],
      quantity: [578.5, 883.5],
      cost: [944.5, 1208.5],
      basis: [1208.5, 1483.5],
      method: [1483.5, 1605.5],
      life: [1605.5, 1696.5],
      rate: [1696.5, 1819.5],
      months: [1819.5, 1941.5],
      amount: [1941.5, 2155.5],
      special: [2155.5, 2368.5],
      total: [2368.5, 2582.5],
      ratio: [2582.5, 2673.5],
      expense: [2673.5, 2887.5],
      closing: [2887.5, 3131.5],
      note: [3131.5, 3375.5],
    },
    rows: [...steps(1436.5, 94.57, 7), 2160.5],
    upper: 52,
  },
  interest: {
    cols: {
      payee: [181.5, 852.5],
      outstanding: [852.5, 1157.5],
      paid: [1157.5, 1452.5],
      expense: [1452.5, 1757.5],
    },
    rows: [2309.5, 2364, 2418.5],
  },
  fees: {
    cols: {
      payee: [1788.5, 2459.5],
      paid: [2459.5, 2764.5],
      expense: [2764.5, 3069.5],
      withholding: [3069.5, 3374.5],
    },
    rows: [2309.5, 2364, 2418.5],
  },
  specialNotes: rect([2367.5, 3374.5], [348.5, 1308.5]),
  heading: { page: 3, year: rect([258, 375], [98, 160]), name: rect([735, 1377], [102, 154]) },
  sheet: {
    cols: {
      assetLabel: [151.5, 526.5],
      assetOpening: [590.5, 886.5],
      assetClosing: [950.5, 1242.5],
      liabLabel: [1250.5, 1620.5],
      liabOpening: [1682.5, 1979.5],
      liabClosing: [2040.5, 2336.5],
    },
    rows: steps(508.5, 71.52, 25),
    rowOf: (row) => row - 1,
    totalRow: 24,
    asOf: [
      rect([1874, 1948], [322, 362]),
      rect([1990, 2063], [322, 362]),
      rect([2100, 2182], [322, 362]),
    ],
    dates: {
      assetOpening: monthDay([446, 498], [530, 578], [612, 658]),
      assetClosing: monthDay([446, 498], [890, 938], [972, 1020]),
      liabOpening: monthDay([446, 498], [1624, 1671], [1705, 1751]),
      liabClosing: monthDay([446, 498], [1983, 2029], [2063, 2109]),
    },
  },
}

/** 令和8年分以降用。 */
const R08: AoiroLayout = {
  template: 'aoiro_r08.pdf',
  statement: {
    ...amountFields({
      top: 824.5,
      height: 85.06,
      left: [740.5, 1223.5],
      mid: [1812.5, 2295.5],
      midLabel: [1286.5, 1664.5],
      right: [2883.5, 3367.5],
    }),
    year: rect([1097.5, 1265.5], [107, 212]),
    address: rect([299.5, 908.5], [299.5, 404.5]),
    industry: rect([299.5, 488.5], [509.5, 614.5]),
    businessName: rect([656.5, 908.5], [509.5, 614.5]),
    name: rect([1076.5, 1580.5], [330, 404.5]),
    nameKana: rect([1076.5, 1580.5], [299.5, 335]),
    phone: rect([1200, 1580.5], [457, 509.5]),
    periodFrom: monthDay([684, 737], [2505.5, 2610.5], [2610.5, 2715.5]),
    periodTo: monthDay([684, 737], [3030.5, 3135.5], [3135.5, 3240.5]),
  },
  monthly: {
    cols: { sales: [391.5, 825.5], purchases: [930.5, 1363.5] },
    rows: [
      394.5, 465.5, 537.5, 608.5, 680.5, 751.5, 823.5, 893.5, 963.5, 1033.5, 1103.5, 1173.5, 1244,
      1324.5, 1404.5, 1484.5, 1564.5,
    ],
  },
  salary: {
    cols: {
      name: [1502.5, 1976.5],
      others: [1655, 1765],
      pay: [2186.5, 2448.5],
      total: [2711.5, 2973.5],
    },
    rows: steps(394.5, 71.5, 6),
  },
  family: {
    cols: { name: [1502.5, 1871.5], pay: [2186.5, 2448.5], total: [2711.5, 2973.5] },
    rows: [...steps(945.5, 70, 4), 1304.5],
  },
  rent: {
    cols: { payee: [1397.5, 2396.5], paid: [2711.5, 3026.5], expense: [3026.5, 3341.5] },
    rows: [1444.5, 1564.5, 1684.5],
  },
  reserve: {
    cols: { value: [982.5, 1363.5] },
    rows: [1883.5, 1974.5, 2056.5, 2144.5, 2232.5, 2314.5],
  },
  deduction: {
    cols: { value: [2973.5, 3341.5] },
    rows: [1795.5, 1883.5, 1974.5, 2056.5, 2144.5, 2232.5, 2314.5],
  },
  partners: (() => {
    const cols = {
      name: [321.5, 727.5],
      address: [785.5, 1336.5],
      regNo: [1394.5, 1830.5],
      amount: [1888.5, 2265.5],
    } as const
    return {
      sales: partnerGrid(cols, { top: 287.5, height: 95, count: 3, others: 631.5, total: 692 }),
      purchase: partnerGrid(cols, {
        top: 750.5,
        height: 95,
        count: 3,
        others: 1094.5,
        total: 1155,
      }),
    }
  })(),
  depreciation: {
    cols: {
      name: [321.5, 640.5],
      era: [698.5, 814.5],
      year: [814.5, 872.5],
      month: [872.5, 930.5],
      quantity: [640.5, 930.5],
      cost: [989.5, 1249.5],
      basis: [1249.5, 1510.5],
      method: [1510.5, 1626.5],
      life: [1626.5, 1713.5],
      rate: [1713.5, 1830.5],
      months: [1830.5, 1946.5],
      amount: [1946.5, 2149.5],
      special: [2149.5, 2352.5],
      total: [2352.5, 2555.5],
      ratio: [2555.5, 2642.5],
      expense: [2642.5, 2845.5],
      closing: [2845.5, 3077.5],
      note: [3077.5, 3309.5],
    },
    rows: [...steps(1305.5, 98.57, 7), 2060.5],
    upper: 55,
  },
  interest: {
    cols: {
      payee: [263.5, 901.5],
      outstanding: [901.5, 1191.5],
      paid: [1191.5, 1481.5],
      expense: [1481.5, 1771.5],
    },
    rows: [2233.5, 2289.5, 2345.5],
  },
  fees: {
    cols: {
      payee: [1800.5, 2438.5],
      paid: [2438.5, 2728.5],
      expense: [2728.5, 3018.5],
      withholding: [3018.5, 3308.5],
    },
    rows: [2233.5, 2289.5, 2345.5],
  },
  specialNotes: rect([2351.5, 3308.5], [477.5, 1154.5]),
  heading: { page: 2, year: rect([370, 462], [110, 172]), name: rect([800, 1337], [112, 165]) },
  sheet: {
    cols: {
      assetLabel: [156.5, 513.5],
      assetOpening: [577.5, 868.5],
      assetClosing: [932.5, 1219.5],
      liabLabel: [1227.5, 1580.5],
      liabOpening: [1644.5, 1936.5],
      liabClosing: [2000.5, 2291.5],
    },
    rows: steps(511.5, 62.04, 23),
    // 空欄行が2行少ない分だけ、末尾の固定行が上がる。
    rowOf: (row) => (row >= 22 ? row - 3 : row - 1),
    totalRow: 22,
    asOf: [
      rect([1826, 1905], [325, 362]),
      rect([1941, 2020], [325, 362]),
      rect([2047, 2141], [325, 362]),
    ],
    dates: {
      assetOpening: monthDay([450, 502], [516, 562], [591, 644]),
      assetClosing: monthDay([450, 502], [871, 917], [946, 999]),
      liabOpening: monthDay([450, 502], [1583, 1629], [1658, 1711]),
      liabClosing: monthDay([450, 502], [1939, 1985], [2014, 2067]),
    },
  },
}

/** 年分に対応する様式。無ければ null。 */
export function aoiroLayout(year: number): AoiroLayout | null {
  if (year >= 2026) return R08
  return year >= 2023 ? R05 : null
}
