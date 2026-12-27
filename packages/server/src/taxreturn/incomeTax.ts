import type {
  BookedInputKey,
  DeductionWorksheet,
  IncomeTaxReturn,
  TaxReturnInputsPatch,
  TaxReturnInputsView,
} from '@kanean/shared'
export type { IncomeTaxReturn, TaxReturnInputsPatch, TaxReturnInputsView }
import { eq } from 'drizzle-orm'
import { z } from 'zod'
import { yen, isYen } from '@kanean/shared'
import {
  computeIncomeTaxReturn,
  dependentIncomeLimit,
  resolveDeductions,
  surtaxLabel,
} from '@kanean/core'
import { setClosingCheck } from '../closing/checks.js'
import type { DataDb } from '../db/router.js'
import { taxReturnInputs } from '../db/data/schema.js'
import { taxYearOfFiscalYear } from '../db/lookups.js'
import { getBusinessSettings } from '../masters/businessSettings.js'
import { profitAndLoss } from '../reports/reports.js'
import { changesFamily, familyOverlap } from './familyOverlap.js'
import { personalPayments } from './personalPayments.js'
import { taxProfile } from './profile.js'
import { unmarkedWithholding, withheldTax } from './withheldTax.js'
import { mergeCarriedLosses, parseSalaries, yearIncome } from './yearIncome.js'

/**
 * 確定申告書 第一表・第二表（所得税）の組成（form-mapping §2）。
 *
 * 本モジュールは **DB 組成**（青色決算書の所得・源泉徴収の帳簿集計・控除入力の load/upsert）と
 * View への整形のみを担い、第一表の数列計算（千円/百円未満切捨て・速算表・納付/還付分岐）は
 * core の computeIncomeTaxReturn（純関数・ゴールデンテスト対象）に委譲する。
 *
 * 所得控除は、控除額の直接入力か計算欄（worksheet）のどちらかを tax_return_inputs に持つ。
 * 社会保険料・小規模企業共済・予定納税は、入力が無ければ帳簿の支払いの合計を使う。
 * 基礎控除は年分と所得から自動で決まる。源泉徴収税額は、帳簿の報酬の分（withheldTax）と給与の分を足す。
 * 所得は事業と給与の合計で、前の年からの赤字を引く（yearIncome）。
 *
 * ⚠️ legalRisk:high（担当=human）— 所得控除の妥当性・累進税率・所得税額・申告納税額は
 *    税理士サインオフ対象。年金・株式・不動産などの所得と、住宅借入金等特別控除のほかの税額控除は
 *    計算しない（あることだけを otherIncome で持ち、申告する画面で足すように知らせる）。
 *    「提出可能」を単独で宣言しない。
 */

/** 直接入力できる金額の項目（tax_return_inputs の列と1対1）。 */
const AMOUNT_FIELDS = [
  'socialInsurance',
  'smallBusinessMutualAid',
  'lifeInsurance',
  'earthquakeInsurance',
  'widowSingleParent',
  'studentDisability',
  'spouse',
  'dependents',
  'specificRelatives',
  'casualtyLoss',
  'medical',
  'donation',
  'other',
  'housingLoanCredit',
  'estimatedPrepaid',
] as const satisfies readonly (keyof TaxReturnInputsView)[]

/** 入力が無ければ、帳簿の支払いの合計を使う項目。 */
const BOOKED_FIELDS: readonly string[] = [
  'socialInsurance',
  'smallBusinessMutualAid',
  'estimatedPrepaid',
] satisfies BookedInputKey[]
const isBooked = (key: string): key is BookedInputKey => BOOKED_FIELDS.includes(key)

/** 100円未満の付かない額と、その呼び名。端数があるのは、打ち間違いか、払ったときの手数料が混ざったとき。 */
const HUNDREDS: Partial<Record<keyof TaxReturnInputsView, string>> = {
  housingLoanCredit: '住宅ローン控除',
  estimatedPrepaid: '予定納税',
}
const inUnit = (key: keyof TaxReturnInputsView, value: number): number =>
  HUNDREDS[key] ? value - (value % 100) : value

type InputsRow = typeof taxReturnInputs.$inferSelect

function inputsRow(db: DataDb, fiscalYearId: number): InputsRow | undefined {
  return db
    .select()
    .from(taxReturnInputs)
    .where(eq(taxReturnInputs.fiscalYearId, fiscalYearId))
    .all()[0]
}

function amountsOf(row: InputsRow | undefined): TaxReturnInputsView {
  const saved = (key: (typeof AMOUNT_FIELDS)[number]) =>
    row?.[key] == null ? (isBooked(key) ? null : 0) : inUnit(key, row[key])
  return Object.fromEntries(
    AMOUNT_FIELDS.map((k) => [k, saved(k)]),
  ) as unknown as TaxReturnInputsView
}

const paidFor = (payments: IncomeTaxReturn['payments'], box: string): number =>
  payments.reduce((sum, p) => (p.box === box ? sum + p.amount : sum), 0)

/** 帳簿の予定納税に、100円未満の端数があるときの合計。決済手数料まで事業主貸に入れたときなどに起きる。 */
export function unevenPrepaid({
  inputs,
  payments,
}: Pick<IncomeTaxReturn, 'inputs' | 'payments'>): number | null {
  const paid = paidFor(payments, 'estimatedPrepaid')
  return inputs.estimatedPrepaid === null && inUnit('estimatedPrepaid', paid) !== paid ? paid : null
}

/** 計算に使う額。入力の無い項目には、帳簿の支払いの合計を入れる。社会保険料には、給与から引かれた分も足す。 */
export function usedAmounts({
  inputs,
  payments,
  salary,
}: Pick<IncomeTaxReturn, 'inputs' | 'payments' | 'salary'>): Record<
  keyof TaxReturnInputsView,
  number
> {
  const amounts = Object.fromEntries(
    AMOUNT_FIELDS.map((k) => [k, inputs[k] ?? inUnit(k, paidFor(payments, k))]),
  ) as Record<keyof TaxReturnInputsView, number>
  return { ...amounts, socialInsurance: amounts.socialInsurance + salary.socialInsurance }
}

function worksheetOf(row: InputsRow | undefined): DeductionWorksheet {
  // 保存時に検証しているので、読み出しで弾かれるのは DB を外から書き換えたときだけ。
  return row?.worksheetJson
    ? (worksheetSchema.parse(JSON.parse(row.worksheetJson)) as DeductionWorksheet)
    : {}
}

export function buildIncomeTaxReturn(db: DataDb, fiscalYearId: number): IncomeTaxReturn {
  const year = taxYearOfFiscalYear(db, fiscalYearId)
  const {
    business: businessIncome,
    salary,
    total: totalIncome,
    losses,
    afterLosses: incomeAfterLosses,
  } = yearIncome(db, fiscalYearId)
  // 第一表の「収入金額」。収支内訳書では、貸倒引当金の戻入も収入金額の合計④に入る。
  const pl = profitAndLoss(db, fiscalYearId)
  const businessRevenue = yen(
    pl.sales.total +
      (taxProfile(db, fiscalYearId).filingType === 'white' ? pl.otherIncome.total : 0),
  )

  const row = inputsRow(db, fiscalYearId)
  const inputs = amountsOf(row)
  const payments = personalPayments(db, fiscalYearId)
  const amounts = usedAmounts({ inputs, payments, salary })
  const worksheet = worksheetOf(row)
  const withheld = withheldTax(db, fiscalYearId)
  const withholding = withheld.total + salary.withholding

  // 控除額の決定と第一表の数列計算（端数規約・納付/還付分岐）は core の純関数に委譲。
  const deductions = resolveDeductions({
    year,
    totalIncome,
    incomeAfterLosses,
    manual: amounts,
    worksheet,
  }).map((d) =>
    d.key !== 'basic' && inputs[d.key] === null ? { ...d, source: 'book' as const } : d,
  )
  const totalDeductions = yen(deductions.reduce((s, d) => s + d.amount, 0))
  const calc = computeIncomeTaxReturn({
    totalIncome: incomeAfterLosses,
    totalDeductions,
    taxCredit: yen(amounts.housingLoanCredit),
    withholding: yen(withholding),
    estimatedPrepaid: yen(amounts.estimatedPrepaid),
  })

  const { openedOn } = getBusinessSettings(db)

  return {
    year,
    openedOn: openedOn?.startsWith(`${year}-`) ? openedOn : null,
    businessRevenue,
    businessIncome,
    salary,
    otherIncome: row?.otherIncome ?? false,
    totalIncome,
    losses,
    incomeAfterLosses,
    dependentIncomeLimit: dependentIncomeLimit(year),
    inputs,
    payments,
    worksheet,
    deductions,
    familyOverlap: familyOverlap(db, fiscalYearId, deductions),
    totalDeductions,
    ...calc,
    surtaxLabel: surtaxLabel(year),
    withholding: yen(withholding),
    unpaidWithholding: calc.declaredTax < 0 ? withheld.unpaid : yen(0),
    priorWithholding: withheld.prior,
    laterWithholding: withheld.later,
    expectedWithholding: withheld.expected,
    unmarkedWithholding: unmarkedWithholding(db, fiscalYearId),
    estimatedPrepaid: yen(amounts.estimatedPrepaid),
    incomeDetail: withheld.rows,
  }
}

/** 計算欄の金額・人数。上限は控除計算が安全整数に収まる範囲（1兆円未満）。 */
const amount = z.number().int().min(0).max(999_999_999_999)
const count = z.number().int().min(0).max(99)

const worksheetShape = {
  lifeInsurance: z.strictObject({
    newGeneral: amount,
    oldGeneral: amount,
    newPension: amount,
    oldPension: amount,
    medicalCare: amount,
    hasChildUnder23: z.boolean(),
  }),
  earthquakeInsurance: z.strictObject({ earthquake: amount, oldLongTerm: amount }),
  widowSingleParent: z.strictObject({ status: z.enum(['single_parent', 'widow']) }),
  studentDisability: z.strictObject({
    student: z.boolean(),
    general: count,
    special: count,
    cohabitingSpecial: count,
  }),
  spouse: z.strictObject({ income: amount, elderly: z.boolean() }),
  dependents: z.strictObject({
    general: count,
    specific: count,
    elderlyCohabiting: count,
    elderlyOther: count,
  }),
  specificRelatives: z.strictObject({ incomes: z.array(amount).max(20) }),
  medical: z.strictObject({ paid: amount, reimbursed: amount, selfMedication: z.boolean() }),
  donation: z.strictObject({ furusato: amount, other: amount }),
  casualtyLoss: z.strictObject({ loss: amount, reimbursed: amount, disasterRelated: amount }),
}
const worksheetSchema = z.strictObject(worksheetShape).partial()
const familyWorkersSchema = z.strictObject({ spouse: z.boolean(), others: count })
/** 様式の枠に収まる長さ。 */
const SPECIAL_NOTES_LIMIT = 500
/** 更新用: null は「この欄の計算欄をやめる」。 */
const worksheetPatchSchema = z
  .strictObject(
    Object.fromEntries(Object.entries(worksheetShape).map(([k, v]) => [k, v.nullable()])) as {
      [K in keyof typeof worksheetShape]: z.ZodNullable<(typeof worksheetShape)[K]>
    },
  )
  .partial()

/** 確定申告書の入力を upsert（年度別・単一行）。渡した項目だけ更新する。 */
export function upsertTaxReturnInputs(
  db: DataDb,
  fiscalYearId: number,
  input: TaxReturnInputsPatch,
): void {
  const now = new Date().toISOString()
  const values: Partial<TaxReturnInputsView> = {}
  for (const k of AMOUNT_FIELDS) {
    const v = input[k]
    if (v === null && isBooked(k)) values[k] = null
    if (v == null) continue
    if (!isYen(v) || v < 0) throw new Error(`${k} は0以上の整数（円）で指定してください`)
    if (inUnit(k, v) !== v)
      throw new Error(`${HUNDREDS[k]}は100円単位の額です。入れた額を確かめてください`)
    values[k] = v
  }

  const existing = inputsRow(db, fiscalYearId)
  let worksheetJson = existing?.worksheetJson ?? null
  if (input.worksheet != null) {
    const patch = worksheetPatchSchema.safeParse(input.worksheet)
    if (!patch.success) {
      const issue = patch.error.issues[0]
      throw new Error(`計算欄の値が不正です（${issue.path.join('.')}: ${issue.message}）`)
    }
    const merged = Object.fromEntries(
      Object.entries({ ...worksheetOf(existing), ...patch.data }).filter(([, v]) => v != null),
    )
    worksheetJson = Object.keys(merged).length > 0 ? JSON.stringify(merged) : null
  }

  if (
    input.familyWorkers !== undefined &&
    !familyWorkersSchema.safeParse(input.familyWorkers).success
  )
    throw new Error('事業専従者の人数を確かめてください')
  const specialNotes = input.specialNotes?.trim() || null
  if (specialNotes && specialNotes.length > SPECIAL_NOTES_LIMIT)
    throw new Error(`特殊事情は${SPECIAL_NOTES_LIMIT}文字までです`)

  const year = taxYearOfFiscalYear(db, fiscalYearId)
  const income: Partial<InputsRow> = {
    ...(input.salaries !== undefined && { salaries: parseSalaries(year, input.salaries) }),
    ...(input.otherIncome !== undefined && { otherIncome: input.otherIncome === true }),
    ...(input.carriedLosses !== undefined && {
      carriedLosses: mergeCarriedLosses(year, existing?.carriedLosses ?? null, input.carriedLosses),
    }),
    ...(input.familyWorkers !== undefined && { familyWorkers: input.familyWorkers }),
    ...(input.specialNotes !== undefined && { specialNotes }),
  }

  if (changesFamily(input)) setClosingCheck(db, fiscalYearId, 'family', false)
  if (existing) {
    db.update(taxReturnInputs)
      .set({ ...values, ...income, worksheetJson, updatedAt: now })
      .where(eq(taxReturnInputs.id, existing.id))
      .run()
  } else {
    db.insert(taxReturnInputs)
      .values({ fiscalYearId, ...values, ...income, worksheetJson, createdAt: now, updatedAt: now })
      .run()
  }
}
