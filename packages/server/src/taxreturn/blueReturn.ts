import { yen, type BlueReturnSummary, type FamilyWorkers } from '@kanean/shared'
export type { BlueReturnSummary }
import { blueSpecialDeduction, familyWorkerDeduction } from '@kanean/core'
import { eq } from 'drizzle-orm'
import type { DataDb } from '../db/router.js'
import { taxReturnInputs } from '../db/data/schema.js'
import { taxYearOfFiscalYear } from '../db/lookups.js'
import { profitAndLoss } from '../reports/reports.js'
import { taxProfile } from './profile.js'

/**
 * 青色申告決算書（損益）の所得金額確定（form-mapping §1.1）。
 *   ㊸ 控除前所得金額（= profitAndLoss().netIncome）
 *   → ㊹ 青色申告特別控除額（core blueSpecialDeduction が年分と要件から判定）
 *   → ㊺ 所得金額（= ㊸ − ㊹。確定申告書 第一表 事業所得 KAKUTEI.1.AMOUNT_BIZ へ転記）
 * 白色申告（収支内訳書）では、青色申告特別控除の代わりに事業専従者控除を引く。
 *
 * 本システムは複式簿記（貸借対照表を生成）なので bookkeeping='double_entry' 前提。
 * 要件（期限内の e-Tax 提出・優良な電子帳簿）は、年度の申告のしかた（profile）で利用者/税理士が明示する
 * （既定はどちらも false＝保守的な額）。
 *
 * ⚠️ legalRisk:high — 65/55/10万の要件充足の事実認定・申告様式は税理士サインオフ対象。
 *    「提出可能」を単独で宣言しない。複数所得の合算は対象外（事業所得単独前提）。
 */

const NO_FAMILY_WORKERS: FamilyWorkers = { spouse: false, others: 0 }

/** 白色申告の事業専従者。青色申告の年は、入力が残っていても使わない。 */
function familyWorkersOf(db: DataDb, fiscalYearId: number): FamilyWorkers {
  return (
    db
      .select({ value: taxReturnInputs.familyWorkers })
      .from(taxReturnInputs)
      .where(eq(taxReturnInputs.fiscalYearId, fiscalYearId))
      .get()?.value ?? NO_FAMILY_WORKERS
  )
}

export function buildBlueReturnSummary(db: DataDb, fiscalYearId: number): BlueReturnSummary {
  const {
    filingType,
    blueDeductionETax: eTax,
    blueQualifiedBooks: qualifiedBooks,
  } = taxProfile(db, fiscalYearId)

  const incomeBeforeDeduction = profitAndLoss(db, fiscalYearId).netIncome
  const r = blueSpecialDeduction({
    year: taxYearOfFiscalYear(db, fiscalYearId),
    incomeBeforeDeduction,
    filingType,
    bookkeeping: 'double_entry', // 本システムは複式簿記（貸借対照表を生成）
    eTax,
    qualifiedBooks,
  })

  const familyWorkers =
    filingType === 'white' ? familyWorkersOf(db, fiscalYearId) : NO_FAMILY_WORKERS
  const familyDeduction = familyWorkerDeduction(incomeBeforeDeduction, familyWorkers)

  return {
    incomeBeforeDeduction,
    deductionLimit: r.limit,
    deduction: r.deduction,
    familyWorkers,
    familyDeduction,
    income: yen(r.incomeAfter - familyDeduction),
    filingType,
    eTax,
    qualifiedBooks,
    basis: r.basis,
    upgrade: r.upgrade,
    paperLimit: r.paperLimit,
  }
}
