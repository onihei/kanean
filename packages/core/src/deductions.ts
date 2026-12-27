import { type Yen, yen, applyRate } from '@kanean/shared'
import type {
  DeductionBox,
  DeductionKey,
  DeductionWorksheet,
  ManualDeductionKey,
} from '@kanean/shared'
import {
  basicDeduction,
  dependentIncomeLimit,
  singleParentDeduction,
  studentIncomeLimit,
} from './taxYear.js'

/**
 * 所得控除の計算（確定申告書 第一表 ⑬〜㉙）。
 *
 * 出典は国税庁「令和8年分 確定申告の手引き」の各控除の計算欄。1円未満の端数は、手引きが
 * 切上げを認める保険料控除だけ切り上げ、所得に率を掛ける欄（医療費・寄附金・雑損）は切り捨てる。
 *
 * ⚠️ legalRisk:high — 要件に当てはまるか（生計を一にする・寄附先の適格性など）は判定しない。
 *    入力された事実から金額を機械的に出すだけで、適用の判断は申告者・税理士が行う。
 */

const man = (n: number): number => n * 10_000

/** 計算結果。`note` は 0 円になった理由など、利用者に知らせたい判定。 */
export interface DeductionResult {
  amount: Yen
  note: string | null
}

const result = (amount: number, note: string | null = null): DeductionResult => ({
  amount: yen(amount),
  note,
})

// --- ⑮ 生命保険料控除 --------------------------------------------------------

/** 支払額の段階計算: 〜step 全額 / 〜2step 半額+step/2 / 超 1/4+step（上限 2step）。 */
function insuranceTier(paid: number, step: number): number {
  if (paid <= 0) return 0
  if (paid <= step) return paid
  if (paid <= step * 2) return applyRate(yen(paid), 1, 2, 'ceil') + step / 2
  return Math.min(step * 2, applyRate(yen(paid), 1, 4, 'ceil') + step)
}

/**
 * 新旧契約がある区分の控除額。両方あれば合算（上限 newCap）と、旧だけで計算した額
 * （上限5万円）の大きい方。旧だけの方が有利になることがある（手引き ※1）。
 */
function combinedInsurance(newPaid: number, oldPaid: number, newStep: number): number {
  const newCap = newStep * 2
  const oldOnly = insuranceTier(oldPaid, 25_000)
  if (newPaid <= 0) return oldOnly
  return Math.max(oldOnly, Math.min(newCap, insuranceTier(newPaid, newStep) + oldOnly))
}

export function lifeInsuranceDeduction(
  year: number,
  w: NonNullable<DeductionWorksheet['lifeInsurance']>,
): DeductionResult {
  // 令和8・9年分は、23歳未満の扶養親族がいると新・一般の段階が 3万円刻み（上限6万円）になる。
  const childRule = w.hasChildUnder23 && (year === 2026 || year === 2027)
  const general = combinedInsurance(w.newGeneral, w.oldGeneral, childRule ? 30_000 : 20_000)
  const pension = combinedInsurance(w.newPension, w.oldPension, 20_000)
  const care = insuranceTier(w.medicalCare, 20_000)
  return result(Math.min(man(12), general + pension + care))
}

// --- ⑯ 地震保険料控除 --------------------------------------------------------

export function earthquakeInsuranceDeduction(
  w: NonNullable<DeductionWorksheet['earthquakeInsurance']>,
): DeductionResult {
  const old =
    w.oldLongTerm <= 10_000
      ? Math.max(0, w.oldLongTerm)
      : Math.min(15_000, applyRate(yen(w.oldLongTerm), 1, 2, 'ceil') + 5_000)
  return result(Math.min(50_000, Math.min(50_000, Math.max(0, w.earthquake)) + old))
}

// --- ⑰〜⑳ 寡婦・ひとり親・勤労学生・障害者 ------------------------------------

export function widowSingleParentDeduction(
  year: number,
  totalIncome: Yen,
  w: NonNullable<DeductionWorksheet['widowSingleParent']>,
): DeductionResult {
  if (totalIncome > man(500)) return result(0, '合計所得金額が500万円を超えるため対象外')
  return result(w.status === 'single_parent' ? singleParentDeduction(year) : man(27))
}

export function studentDisabilityDeduction(
  year: number,
  totalIncome: Yen,
  w: NonNullable<DeductionWorksheet['studentDisability']>,
): DeductionResult {
  const disability = w.general * man(27) + w.special * man(40) + w.cohabitingSpecial * man(75)
  if (!w.student) return result(disability)
  const limit = studentIncomeLimit(year)
  if (totalIncome > limit) {
    return result(disability, `勤労学生控除は合計所得金額が${limit / 10_000}万円を超えるため対象外`)
  }
  return result(disability + man(27))
}

// --- ㉑㉒ 配偶者（特別）控除 ---------------------------------------------------

/** 配偶者特別控除: [配偶者の合計所得金額の上限, 本人900万以下, 950万以下, 1,000万以下]（万円）。 */
const SPOUSE_SPECIAL: readonly (readonly [number, number, number, number])[] = [
  [95, 38, 26, 13],
  [100, 36, 24, 12],
  [105, 31, 21, 11],
  [110, 26, 18, 9],
  [115, 21, 14, 7],
  [120, 16, 11, 6],
  [125, 11, 8, 4],
  [130, 6, 4, 2],
  [133, 3, 2, 1],
]

export interface SpouseDeductionResult extends DeductionResult {
  /** 配偶者特別控除（第一表 区分1「1」）として記入するか。 */
  special: boolean
}

export function spouseDeduction(
  year: number,
  totalIncome: Yen,
  w: NonNullable<DeductionWorksheet['spouse']>,
): SpouseDeductionResult {
  if (totalIncome > man(1000)) {
    return { ...result(0, '合計所得金額が1,000万円を超えるため対象外'), special: false }
  }
  const col = totalIncome <= man(900) ? 0 : totalIncome <= man(950) ? 1 : 2
  if (w.income <= dependentIncomeLimit(year)) {
    return { ...result(man((w.elderly ? [48, 32, 16] : [38, 26, 13])[col])), special: false }
  }
  const row = SPOUSE_SPECIAL.find(([upTo]) => w.income <= man(upTo))
  if (!row)
    return { ...result(0, '配偶者の合計所得金額が133万円を超えるため対象外'), special: false }
  return { ...result(man(row[col + 1])), special: true }
}

// --- ㉓㉔ 扶養控除・特定親族特別控除 --------------------------------------------

export function dependentsDeduction(
  w: NonNullable<DeductionWorksheet['dependents']>,
): DeductionResult {
  return result(
    w.general * man(38) +
      w.specific * man(63) +
      w.elderlyCohabiting * man(58) +
      w.elderlyOther * man(48),
  )
}

/** 特定親族特別控除: [特定親族の合計所得金額の上限, 控除額]（万円）。 */
const SPECIFIC_RELATIVE: readonly (readonly [number, number])[] = [
  [85, 63],
  [90, 61],
  [95, 51],
  [100, 41],
  [105, 31],
  [110, 21],
  [115, 11],
  [120, 6],
  [123, 3],
]

export function specificRelativesDeduction(
  year: number,
  w: NonNullable<DeductionWorksheet['specificRelatives']>,
): DeductionResult {
  if (year < 2025) return result(0, '特定親族特別控除は令和7年分からの制度')
  const limit = dependentIncomeLimit(year)
  let total = 0
  let asDependent = 0
  for (const income of w.incomes) {
    // 上限以下なら特定扶養親族（63万円）＝扶養控除の対象。二重に控除しない。
    if (income <= limit) asDependent += 1
    else total += man(SPECIFIC_RELATIVE.find(([upTo]) => income <= man(upTo))?.[1] ?? 0)
  }
  return result(
    total,
    asDependent > 0
      ? `合計所得金額が${limit / 10_000}万円以下の${asDependent}人は扶養控除（特定扶養親族）に入れてください`
      : null,
  )
}

// --- ㉗㉘㉙ 雑損・医療費・寄附金 -----------------------------------------------

export function casualtyLossDeduction(
  income: Yen,
  w: NonNullable<DeductionWorksheet['casualtyLoss']>,
): DeductionResult {
  const net = Math.max(0, w.loss - w.reimbursed)
  const byIncome = Math.max(0, net - applyRate(yen(Math.max(0, income)), 1, 10))
  const byDisaster = Math.max(0, Math.min(net, w.disasterRelated) - 50_000)
  return result(Math.max(byIncome, byDisaster))
}

export function medicalDeduction(
  income: Yen,
  w: NonNullable<DeductionWorksheet['medical']>,
): DeductionResult {
  const net = Math.max(0, w.paid - w.reimbursed)
  if (w.selfMedication) {
    const amount = Math.min(88_000, Math.max(0, net - 12_000))
    return result(amount, net > 0 && amount === 0 ? '1万2千円以下のため控除なし' : null)
  }
  const floorAmount = Math.min(100_000, applyRate(yen(Math.max(0, income)), 5, 100))
  const amount = Math.min(man(200), Math.max(0, net - floorAmount))
  return result(
    amount,
    net > 0 && amount === 0
      ? `足切り額 ${floorAmount.toLocaleString('ja-JP')}円以下のため控除なし`
      : null,
  )
}

export function donationDeduction(
  income: Yen,
  w: NonNullable<DeductionWorksheet['donation']>,
): DeductionResult {
  const paid = w.furusato + w.other
  const cap = applyRate(yen(Math.max(0, income)), 40, 100)
  return result(
    Math.max(0, Math.min(paid, cap) - 2_000),
    paid > cap ? '所得の40%を超える分は対象外' : null,
  )
}

// --- 第一表の並びへ組み立て ---------------------------------------------------

/** 第一表の所得控除欄（印字順・令和8年分以降の様式の欄番号）。 */
export const DEDUCTION_BOXES: readonly { key: DeductionKey; box: string | null; label: string }[] =
  [
    { key: 'socialInsurance', box: '⑬', label: '社会保険料控除' },
    { key: 'smallBusinessMutualAid', box: '⑭', label: '小規模企業共済等掛金控除' },
    { key: 'lifeInsurance', box: '⑮', label: '生命保険料控除' },
    { key: 'earthquakeInsurance', box: '⑯', label: '地震保険料控除' },
    { key: 'widowSingleParent', box: '⑰⑱', label: '寡婦・ひとり親控除' },
    { key: 'studentDisability', box: '⑲⑳', label: '勤労学生・障害者控除' },
    { key: 'spouse', box: '㉑㉒', label: '配偶者（特別）控除' },
    { key: 'dependents', box: '㉓', label: '扶養控除' },
    { key: 'specificRelatives', box: '㉔', label: '特定親族特別控除' },
    { key: 'basic', box: '㉕', label: '基礎控除' },
    { key: 'casualtyLoss', box: '㉗', label: '雑損控除' },
    { key: 'medical', box: '㉘', label: '医療費控除' },
    { key: 'donation', box: '㉙', label: '寄附金控除' },
    { key: 'other', box: null, label: '欄が決まっていない控除' },
  ]

export interface ResolveDeductionsInput {
  year: number
  /** 合計所得金額（前の年からの赤字を引く前）。基礎控除・配偶者・扶養などの所得制限に使う。 */
  totalIncome: Yen
  /** 前の年からの赤字を引いた後の所得（総所得金額等）。医療費・寄附金・雑損の計算に使う。省けば totalIncome と同じ。 */
  incomeAfterLosses?: Yen
  /** 控除額の直接入力。 */
  manual: Partial<Record<ManualDeductionKey, number>>
  /** 計算欄。項目があれば直接入力より優先する。 */
  worksheet?: DeductionWorksheet
}

function fromWorksheet(
  key: ManualDeductionKey,
  { year, totalIncome, incomeAfterLosses = totalIncome, worksheet: w = {} }: ResolveDeductionsInput,
): DeductionResult | null {
  switch (key) {
    case 'lifeInsurance':
      return w.lifeInsurance ? lifeInsuranceDeduction(year, w.lifeInsurance) : null
    case 'earthquakeInsurance':
      return w.earthquakeInsurance ? earthquakeInsuranceDeduction(w.earthquakeInsurance) : null
    case 'widowSingleParent':
      return w.widowSingleParent
        ? widowSingleParentDeduction(year, totalIncome, w.widowSingleParent)
        : null
    case 'studentDisability':
      return w.studentDisability
        ? studentDisabilityDeduction(year, totalIncome, w.studentDisability)
        : null
    case 'spouse':
      return w.spouse ? spouseDeduction(year, totalIncome, w.spouse) : null
    case 'dependents':
      return w.dependents ? dependentsDeduction(w.dependents) : null
    case 'specificRelatives':
      return w.specificRelatives ? specificRelativesDeduction(year, w.specificRelatives) : null
    case 'casualtyLoss':
      return w.casualtyLoss ? casualtyLossDeduction(incomeAfterLosses, w.casualtyLoss) : null
    case 'medical':
      return w.medical ? medicalDeduction(incomeAfterLosses, w.medical) : null
    case 'donation':
      return w.donation ? donationDeduction(incomeAfterLosses, w.donation) : null
    default:
      return null // 社会保険料・小規模企業共済は支払額＝控除額なので計算欄を持たない
  }
}

/** 第一表の所得控除欄を印字順に確定する。基礎控除は常に所得から自動で決める。 */
export function resolveDeductions(input: ResolveDeductionsInput): DeductionBox[] {
  return DEDUCTION_BOXES.map(({ key, box, label }): DeductionBox => {
    if (key === 'basic') {
      const amount = basicDeduction(input.year, input.totalIncome)
      return {
        key,
        box,
        label,
        amount,
        source: 'auto',
        note: amount === 0 ? '合計所得金額が2,500万円を超えるため対象外' : null,
      }
    }
    const calc = fromWorksheet(key, input)
    if (calc) return { key, box, label, amount: calc.amount, source: 'worksheet', note: calc.note }
    return { key, box, label, amount: yen(input.manual[key] ?? 0), source: 'manual', note: null }
  })
}
