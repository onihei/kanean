import type { DeductionKey } from '@kanean/shared'
import type { DigitMetrics, FormRect } from '../formPage.js'

/**
 * 確定申告書 第一表・第二表の欄の位置（年分ごと）。
 *
 * 座標は様式画像（2481×3508px・左上原点）の罫線の実測値。欄の構成（番号・行の並び）は
 * 令和7年分以降用と令和8年分以降用で同じなので、描画は kakuteiForm.ts に1つだけ置く。
 */
export type Span = readonly [number, number]

export const KAKUTEI_WIDTH = 2481

const rect = (x: Span, y: Span): FormRect => ({ x0: x[0], x1: x[1], y0: y[0], y1: y[1] })

export interface AmountField {
  rect: FormRect
  /** 事前印字された末尾の 0 の数。 */
  zeros?: number
}

/** 第一表の金額行（38行・等間隔）の並び。左右の列で高さがそろっている。 */
interface AmountRows {
  top: number
  height: number
  left: Span
  right: Span
  /** 左列の「区分」の枠。 */
  type: Span
  /** 配偶者（特別）控除の「区分1」の枠。 */
  spouseType: Span
}

function amountFields(g: AmountRows) {
  const row = (x: Span, i: number): FormRect =>
    rect(x, [g.top + g.height * i, g.top + g.height * (i + 1)])
  const left = (i: number) => row(g.left, i)
  const right = (i: number) => row(g.right, i)
  /** 所得控除欄。`other` は様式に欄が無い。 */
  const deductions: Record<Exclude<DeductionKey, 'other'>, AmountField> = {
    socialInsurance: { rect: left(23) }, // ⑬
    smallBusinessMutualAid: { rect: left(24) }, // ⑭
    lifeInsurance: { rect: left(25) }, // ⑮
    earthquakeInsurance: { rect: left(26) }, // ⑯
    widowSingleParent: { rect: left(27), zeros: 4 }, // ⑰⑱
    studentDisability: { rect: left(28), zeros: 4 }, // ⑲⑳
    spouse: { rect: left(29), zeros: 4 }, // ㉑㉒
    dependents: { rect: left(30), zeros: 4 }, // ㉓
    specificRelatives: { rect: left(31), zeros: 4 }, // ㉔
    basic: { rect: left(32), zeros: 4 }, // ㉕
    casualtyLoss: { rect: left(34) }, // ㉗
    medical: { rect: left(35) }, // ㉘
    donation: { rect: left(36) }, // ㉙
  }
  return {
    bookkeepingType: row(g.type, 0), // 営業等: 1=優良な電子帳簿 / 2=会計ソフト
    singleParentType: row(g.type, 27), // 1=ひとり親
    spouseSpecialType: row(g.spouseType, 29), // 1=配偶者特別控除
    specificRelativeCount: row(g.type, 31), // 特定親族の人数
    selfMedicationType: row(g.type, 35), // 1=セルフメディケーション税制
    revenue: left(0), // ㋐
    salaryRevenue: left(4), // ㋔
    businessIncome: left(11), // ①
    salaryIncome: left(16), // ⑥
    totalIncome: left(22), // ⑫
    deductions,
    deductionSubtotal: left(33), // ㉖ ⑬〜㉕の計
    deductionTotal: left(37), // ㉚
    taxableIncome: right(0), // ㉛（000）
    baseTax: right(1), // ㉜
    housingLoanCredit: right(4), // ㉟（00）
    taxAfterCredits: right(7), // ㊷
    netTax: right(9), // ㊹
    surtax: right(10), // ㊺
    taxWithSurtax: right(11), // ㊻
    withholding: right(13), // ㊾
    declaredTax: right(14), // ㊿
    estimatedPrepaid: right(15), // 51
    payable: right(16), // 52（00）
    refund: right(17), // 53
    spouseIncome: right(21), // 57
    familySalary: right(22), // 58 専従者給与
    blueDeduction: right(23), // 59
    unpaidWithholding: right(25), // 61
    carriedLosses: right(26), // 62
  }
}

interface Page1Head {
  year: FormRect
  /** 申告の種類の番号（1=確定）と、その右の余白。 */
  returnType: FormRect
  returnTypeText: FormRect
  taxOffice: FormRect
  postalLeft: FormRect
  postalRight: FormRect
  address: FormRect
  nameKana: FormRect
  name: FormRect
  occupation: FormRect
  businessName: FormRect
  /** 青色=1。 */
  blue: FormRect
  /** 第四表（損失申告用）を付ける=1。 */
  loss: FormRect
  phone: FormRect[]
}

interface Page2 {
  year: FormRect
  returnTypeText: FormRect
  address: FormRect
  businessName: FormRect
  nameKana: FormRect
  name: FormRect
  /** 保険料等の種類・支払保険料等の計・うち年末調整等以外。 */
  insurance: {
    label: Span
    paid: Span
    outsideYearEnd: Span
    /** ⑬⑭ の3行。 */
    social: readonly number[]
    /** ⑮ 新生命・旧生命・新個人年金・旧個人年金・介護医療。 */
    life: readonly number[]
    /** ⑯ 地震・旧長期損害。 */
    earthquake: readonly number[]
  }
  /** 本人に関する事項の □。 */
  self: { widow: FormRect; singleParent: FormRect; student: FormRect }
  casualty: { loss: FormRect; reimbursed: FormRect; disasterRelated: FormRect }
  donation: FormRect
  /** 住民税の「都道府県、市区町村への寄附（特例控除対象）」。 */
  furusato: FormRect
  /** 事業税の「前年中の開（廃）業」（開始=1）と、その月日。 */
  opened: FormRect
  openedDay: readonly [FormRect, FormRect]
  /** 所得の内訳（4行＋合計）。 */
  income: {
    kind: Span
    item: Span
    payer: Span
    payerAddress: Span
    revenue: Span
    withholding: Span
    rows: readonly number[]
    total: FormRect
  }
  /** 事業専従者（2行）。 */
  family: { name: Span; amount: Span; rows: readonly number[] }
}

export interface KakuteiLayout {
  /** assets/forms/ のファイル名。 */
  template: string
  digits: DigitMetrics
  page1: Page1Head & ReturnType<typeof amountFields>
  page2: Page2
}

/** 令和7年分以降用。 */
const R07: KakuteiLayout = {
  template: 'kakutei_r07.pdf',
  digits: { pitch: 46.2, inset: 20 },
  page1: {
    ...amountFields({
      top: 805.5,
      height: 64.47,
      left: [828.5, 1243],
      right: [1975.5, 2389.5],
      type: [554.5, 644.5],
      spouseType: [359.5, 462.5],
    }),
    year: rect([451.5, 600.5], [154, 230.5]),
    returnType: rect([1471.5, 1563.5], [154, 230.5]),
    returnTypeText: rect([1580, 1925], [154, 228]),
    taxOffice: rect([1335.5, 1655.5], [320.5, 391.5]),
    postalLeft: rect([690.5, 835], [391.5, 462.5]),
    postalRight: rect([872, 1012.5], [391.5, 462.5]),
    address: rect([315.5, 1379.5], [462.5, 544.5]),
    nameKana: rect([1655.5, 2389.5], [462.5, 544.5]),
    name: rect([1655.5, 2389.5], [544.5, 626.5]),
    occupation: rect([1563.5, 1837.5], [626.5, 700.5]),
    businessName: rect([2021.5, 2389.5], [626.5, 700.5]),
    blue: rect([405.5, 508.5], [700.5, 779.5]),
    loss: rect([1104.5, 1197], [700.5, 779.5]),
    phone: [
      rect([1837.5, 1998], [700.5, 779.5]),
      rect([2034, 2196], [700.5, 779.5]),
      rect([2232, 2389.5], [700.5, 779.5]),
    ],
  },
  page2: {
    year: rect([152, 214], [85, 155]),
    returnTypeText: rect([935, 1080], [85, 155]),
    address: rect([292, 1141], [325, 377]),
    businessName: rect([292, 1141], [396, 456]),
    nameKana: rect([292, 1141], [462, 500]),
    name: rect([292, 1141], [492, 544]),
    insurance: {
      label: [152.5, 575.5],
      paid: [575.5, 900.5],
      outsideYearEnd: [900.5, 1236],
      social: [634.5, 710.5, 786.5, 862.5],
      life: [862.5, 931.5, 993.5, 1055.5, 1120.5, 1189.5],
      earthquake: [1189.5, 1258.5, 1330.5],
    },
    self: {
      widow: rect([1503, 1542], [355, 394]),
      singleParent: rect([1693, 1732], [405, 444]),
      student: rect([1972, 2011], [355, 394]),
    },
    casualty: {
      loss: rect([1283.5, 1663.5], [786.5, 862.5]),
      reimbursed: rect([1663.5, 2037.5], [786.5, 862.5]),
      disasterRelated: rect([2037.5, 2426], [786.5, 862.5]),
    },
    donation: rect([2135.5, 2426], [931.5, 1055.5]),
    furusato: rect([1662.5, 1918.5], [2839.5, 2919.5]),
    opened: rect([1117.5, 1186.5], [3210.5, 3309.5]),
    openedDay: [rect([1235.5, 1331.5], [3244.5, 3309.5]), rect([1331.5, 1423.5], [3244.5, 3309.5])],
    income: {
      kind: [103.5, 338.5],
      item: [338.5, 526.5],
      payer: [575.5, 1068.5],
      payerAddress: [1117.5, 1708.5],
      revenue: [1757.5, 2086.5],
      withholding: [2135.5, 2426],
      rows: [1515.5, 1591.5, 1667.5, 1743.5, 1820.5],
      total: rect([2135.5, 2426], [1820.5, 1896.5]),
    },
    family: { name: [103.5, 502.5], amount: [2086.5, 2426], rows: [2648.5, 2717.5, 2786.5] },
  },
}

/** 令和8年分以降用。 */
const R08: KakuteiLayout = {
  template: 'kakutei_r08.pdf',
  digits: { pitch: 38.2, inset: 16.5 },
  page1: {
    ...amountFields({
      top: 762.5,
      height: 66.03,
      left: [803.5, 1221.5],
      right: [1963.5, 2382.5],
      type: [518.5, 613.5],
      spouseType: [347.5, 442.5],
    }),
    year: rect([442.5, 556.5], [124, 194]),
    returnType: rect([1412.5, 1507.5], [124, 194]),
    returnTypeText: rect([1530, 1900], [124, 190]),
    taxOffice: rect([1317.5, 1640.5], [281.5, 351.5]),
    postalLeft: rect([670.5, 815], [351.5, 421.5]),
    postalRight: rect([855, 993.5], [351.5, 421.5]),
    address: rect([309.5, 1355.5], [421.5, 509.5]),
    nameKana: rect([1640.5, 2381.5], [421.5, 509.5]),
    name: rect([1640.5, 2381.5], [509.5, 596.5]),
    occupation: rect([1545.5, 1830.5], [596.5, 666.5]),
    businessName: rect([2020.5, 2381.5], [596.5, 666.5]),
    blue: rect([404.5, 499.5], [666.5, 745.5]),
    loss: rect([1088.5, 1184], [666.5, 745.5]),
    phone: [
      rect([1830.5, 1995], [666.5, 745.5]),
      rect([2040, 2185], [666.5, 745.5]),
      rect([2225, 2381.5], [666.5, 745.5]),
    ],
  },
  page2: {
    year: rect([150, 212], [55, 125]),
    returnTypeText: rect([945, 1100], [55, 125]),
    address: rect([290, 1140], [300, 352]),
    businessName: rect([290, 1140], [370, 430]),
    nameKana: rect([290, 1140], [440, 478]),
    name: rect([290, 1140], [470, 522]),
    insurance: {
      label: [147.5, 579.5],
      paid: [579.5, 890.5],
      outsideYearEnd: [890.5, 1233],
      social: [613.5, 691.5, 769.5, 847.5],
      life: [847.5, 917.5, 980.5, 1043.5, 1110.5, 1180.5],
      earthquake: [1180.5, 1250.5, 1322.5],
    },
    self: {
      widow: rect([1504, 1543], [330, 369]),
      singleParent: rect([1697, 1736], [380, 419]),
      student: rect([1958, 1997], [330, 369]),
    },
    casualty: {
      loss: rect([1281.5, 1669.5], [769.5, 847.5]),
      reimbursed: rect([1669.5, 2026.5], [769.5, 847.5]),
      disasterRelated: rect([2026.5, 2423], [769.5, 847.5]),
    },
    donation: rect([2126.5, 2423], [917.5, 1043.5]),
    furusato: rect([1668.5, 1904.5], [2859.5, 2941.5]),
    opened: rect([1111.5, 1182.5], [3237.5, 3339]),
    openedDay: [rect([1232.5, 1330.5], [3272.5, 3339]), rect([1330.5, 1424.5], [3272.5, 3339])],
    income: {
      kind: [97.5, 337.5],
      item: [337.5, 529.5],
      payer: [579.5, 1061.5],
      payerAddress: [1111.5, 1694.5],
      revenue: [1740.5, 2076.5],
      withholding: [2126.5, 2423],
      rows: [1511.5, 1589.5, 1667.5, 1746, 1824.5],
      total: rect([2126.5, 2423], [1824.5, 1902]),
    },
    family: { name: [97.5, 504.5], amount: [2076.5, 2423], rows: [2665.5, 2735.5, 2805.5] },
  },
}

/** 年分に対応する様式。無ければ null（令和6年分以前は控除欄の構成が違い、対応していない）。 */
export function kakuteiLayout(year: number): KakuteiLayout | null {
  if (year >= 2026) return R08
  return year === 2025 ? R07 : null
}
