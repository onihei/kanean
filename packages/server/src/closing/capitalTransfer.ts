import type { CapitalTransferPreview } from '@kanean/shared'
export type { CapitalTransferPreview }
import { type Yen, yen } from '@kanean/shared'
import { ownerCapitalRollforward, type Side } from '@kanean/core'
import type { DataDb } from '../db/router.js'
import { accountAggregates, profitAndLoss } from '../reports/reports.js'

/**
 * 期末元入金振替のプレビュー（accounting-spec §1.3）。
 *   翌期首元入金 = 前期末元入金 + 当期所得 + 事業主借 − 事業主貸
 *
 * これは **計算のみ**（read-only）で仕訳起票・残高書込みは行わない。年度繰越（closing/rollover.ts）が
 * この計算結果を翌期 opening_balances の元入金として実反映する。
 *
 * 元入金・事業主借・事業主貸は、どれも**期末残高**。当期所得は profitAndLoss().netIncome（控除前所得 ㊸）。
 * 科目名ではなく貸借対照表の分類で合わせるので、自分で足した科目（「生活費」を事業主貸に置いたものなど）や
 * 資産譲渡損も入る。どれか1つでも漏れると、翌期首の貸借が合わなくなる。
 *
 * legalRisk:high — 税理士サインオフを経るまで確定値として扱わない。
 */

export function previewCapitalTransfer(db: DataDb, fiscalYearId: number): CapitalTransferPreview {
  // 期末残高（period 未指定＝開始残高＋当期 confirmed の累計）。
  const rows = accountAggregates(db, fiscalYearId)
  const total = (category: string, side: Side): Yen =>
    yen(
      rows
        .filter((r) => r.categoryName === category)
        .reduce((sum, r) => sum + (r.normalBalance === side ? r.balance : -r.balance), 0),
    )

  const priorMotoire = total('資本の部', 'credit')
  const ownerLoan = total('事業主借', 'credit')
  const ownerDraw = total('事業主貸', 'debit')
  const incomeBeforeDeduction = profitAndLoss(db, fiscalYearId).netIncome

  const r = ownerCapitalRollforward({ priorMotoire, incomeBeforeDeduction, ownerLoan, ownerDraw })

  return {
    fiscalYearId,
    priorMotoire: r.priorMotoire,
    incomeBeforeDeduction: r.incomeBeforeDeduction,
    ownerLoan: r.ownerLoan,
    ownerDraw: r.ownerDraw,
    netChange: r.netChange,
    nextMotoire: r.nextMotoire,
  }
}
