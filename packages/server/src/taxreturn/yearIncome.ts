import {
  isYen,
  yen,
  type CarriedLosses,
  type CarriedLossYear,
  type Salary,
  type SalaryTotal,
  type Yen,
} from '@kanean/shared'
import {
  applyCarriedLosses,
  LOSS_CARRY_YEARS,
  salaryIncome,
  taxYearOf,
  type LossesByYear,
} from '@kanean/core'
import { asc, lte } from 'drizzle-orm'
import { z } from 'zod'
import type { DataDb } from '../db/router.js'
import { fiscalYears, taxReturnInputs } from '../db/data/schema.js'
import { requireFiscalYear } from '../db/lookups.js'
import { buildBlueReturnSummary } from './blueReturn.js'

/**
 * その年分の所得の合計（事業と給与）と、前の年から繰り越した赤字。
 *
 * 赤字は、その年の所得から引いた残りが次の年へ渡る。帳簿のいちばん古い年度から順に計算して、
 * 選んだ年度に渡ってくる額を求める。帳簿に無い年の赤字や、繰戻し還付を受けて減った赤字は、入力した額を使う。
 */
export interface YearIncome {
  /** 決算書の所得金額㊺。 */
  business: Yen
  salary: SalaryTotal
  /** 合計所得金額（赤字ならマイナス）。 */
  total: Yen
  losses: CarriedLosses
  /** 前の年からの赤字を引いた後の所得。 */
  afterLosses: Yen
}

type InputsRow = Pick<typeof taxReturnInputs.$inferSelect, 'salaries' | 'carriedLosses'>

export function yearIncome(db: DataDb, fiscalYearId: number): YearIncome {
  const target = requireFiscalYear(db, fiscalYearId)
  const years = db
    .select()
    .from(fiscalYears)
    .where(lte(fiscalYears.startDate, target.startDate))
    .orderBy(asc(fiscalYears.startDate))
    .all()
  const inputs = new Map<number, InputsRow>(
    db
      .select()
      .from(taxReturnInputs)
      .all()
      .map((row) => [row.fiscalYearId, row]),
  )

  let booked: LossesByYear | null = null
  for (const fy of years.slice(0, -1)) booked = incomeOf(db, fy, inputs.get(fy.id), booked).next
  return incomeOf(db, target, inputs.get(target.id), booked)
}

/** 1年分の計算。booked は、前の年度から渡ってきた赤字（前の年度が無ければ null）。 */
function incomeOf(
  db: DataDb,
  fy: typeof fiscalYears.$inferSelect,
  inputs: InputsRow | undefined,
  booked: LossesByYear | null,
): YearIncome & { next: LossesByYear } {
  const year = taxYearOf(fy.startDate)
  const business = buildBlueReturnSummary(db, fy.id).income
  const salary = salaryTotal(year, inputs?.salaries ?? [])
  const total = yen(business + salary.income)
  const typed = inputs?.carriedLosses ?? {}
  const { years, used, next, lossForm } = applyCarriedLosses({
    year,
    totalIncome: total,
    losses: { ...booked, ...typed },
    blue: fy.filingType === 'blue',
  })
  const source = (from: number): CarriedLossYear['source'] =>
    typed[from] !== undefined ? 'input' : booked ? 'book' : null
  return {
    business,
    salary,
    total,
    losses: {
      years: years.map((y) => ({
        ...y,
        source: source(y.year),
        booked: yen(booked?.[y.year] ?? 0),
      })),
      used,
      next: yen(Object.values(next).reduce((sum, left) => sum + left, 0)),
      lossForm,
    },
    afterLosses: yen(total - used),
    next,
  }
}

function salaryTotal(year: number, slips: Salary[]): SalaryTotal {
  const sum = (key: 'revenue' | 'withholding' | 'socialInsurance') =>
    yen(slips.reduce((total, s) => total + s[key], 0))
  const revenue = sum('revenue')
  return {
    slips,
    revenue,
    income: slips.length === 0 ? yen(0) : salaryIncome(year, revenue),
    withholding: sum('withholding'),
    socialInsurance: sum('socialInsurance'),
  }
}

const amount = z.number().refine((v) => isYen(v) && v >= 0, '0以上の整数（円）で指定してください')
const slipSchema = z
  .strictObject({
    payer: z.string().trim().min(1, '支払者の名前を入れてください').max(100),
    payerAddress: z.string().trim().max(200).nullable(),
    revenue: amount.refine((v) => v > 0, '支払金額を入れてください'),
    withholding: amount,
    socialInsurance: amount,
    adjusted: z.boolean(),
  })
  .refine(
    (s) => s.withholding + s.socialInsurance <= s.revenue,
    '源泉徴収税額と社会保険料の合計が、支払金額を超えています',
  )

/** 送られた源泉徴収票を確かめる。 */
export function parseSalaries(year: number, value: unknown): Salary[] {
  const parsed = z.array(slipSchema).max(20, '源泉徴収票は20枚までです').safeParse(value)
  if (!parsed.success) throw new Error(parsed.error.issues[0].message)
  const slips = parsed.data.map((s): Salary => ({
    ...s,
    payerAddress: s.payerAddress || null,
    revenue: yen(s.revenue),
    withholding: yen(s.withholding),
    socialInsurance: yen(s.socialInsurance),
  }))
  salaryTotal(year, slips) // 計算の表が無い年分は、ここで断る
  return slips
}

/** 入力した赤字に、送られた年の分を重ねる。null の年は入力をやめる。1つも残らなければ null。 */
export function mergeCarriedLosses(
  year: number,
  saved: LossesByYear | null,
  patch: Readonly<Record<number, number | null>>,
): Record<number, number> | null {
  const next: Record<number, number | null> = { ...saved }
  for (const [key, value] of Object.entries(patch)) {
    const from = Number(key)
    if (!(Number.isInteger(from) && from < year && from >= year - LOSS_CARRY_YEARS))
      throw new Error(
        `赤字を繰り越せるのは、${year - LOSS_CARRY_YEARS}年から${year - 1}年までの分です`,
      )
    if (value !== null && !(isYen(value) && value >= 0))
      throw new Error('繰り越した赤字は0以上の整数（円）で指定してください')
    next[from] = value
  }
  const kept = Object.entries(next).filter((e): e is [string, number] => e[1] !== null)
  return kept.length > 0 ? Object.fromEntries(kept) : null
}
