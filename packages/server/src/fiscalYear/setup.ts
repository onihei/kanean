import { asc, sql } from 'drizzle-orm'
import type { FiscalYearView } from '@kanean/shared'
export type { FiscalYearView }
import { isFiledElsewhere } from '../closing/checks.js'
import type { DataDb } from '../db/router.js'
import {
  consumptionTaxInputs,
  filingRecords,
  fiscalYears,
  journalEntries,
  openingBalances,
  rawTransactions,
  taxReturnInputs,
} from '../db/data/schema.js'
import { getOpenFiscalYear, type FiscalYearRow } from '../db/lookups.js'

const MIN_YEAR = 2000
const MAX_YEAR = 2100

/**
 * 初回セットアップの推奨会計年度（西暦）。
 * 確定申告は前年分を翌年（おおむね2〜3月）に提出するため、1〜4月に使い始める人は
 * 前年分を処理しに来るのが大半。よって 1〜4月は前年、それ以外は当年を既定にする。
 * 個人事業は暦年（1/1〜12/31）前提。
 */
export function suggestInitialFiscalYear(now: Date): number {
  const month = now.getMonth() + 1 // 1-12
  const year = now.getFullYear()
  return month <= 4 ? year - 1 : year
}

/**
 * 初回の会計年度（暦年 1/1〜12/31・open）を1本だけ作成する。
 * - 年度がまだ無いときの初期設定専用。既に年度があれば拒否（翌年度の追加は決算・繰越で行う）。
 * - CSV先頭行から年度を推測する旧仕様（壊れたCSVで年度が誤確定する）を置き換える。
 */
export function createInitialFiscalYear(db: DataDb, year: number, now = new Date()): FiscalYearRow {
  const dates = calendarYear(year)
  const existing = db.select({ id: fiscalYears.id }).from(fiscalYears).all()
  if (existing.length > 0) {
    throw new Error('会計年度は既に設定されています（翌年度は「次の年度を始める」から追加します）')
  }
  return db
    .insert(fiscalYears)
    .values({ ...dates, status: 'open', createdAt: now.toISOString() })
    .returning()
    .all()[0]
}

function calendarYear(year: number): Pick<FiscalYearRow, 'startDate' | 'endDate'> {
  if (!Number.isInteger(year) || year < MIN_YEAR || year > MAX_YEAR) {
    throw new Error(`会計年度の指定が不正です（${MIN_YEAR}〜${MAX_YEAR}の西暦で指定してください）`)
  }
  return { startDate: `${year}-01-01`, endDate: `${year}-12-31` }
}

/** その年の数字を、まだ何も入れていない、最初の年度だけの帳簿か。 */
function isUntouched(db: DataDb): boolean {
  if (db.select({ id: fiscalYears.id }).from(fiscalYears).limit(2).all().length !== 1) return false
  return [
    journalEntries,
    rawTransactions,
    openingBalances,
    taxReturnInputs,
    consumptionTaxInputs,
    filingRecords,
  ].every(
    (table) =>
      db
        .select({ one: sql`1` })
        .from(table)
        .limit(1)
        .all().length === 0,
  )
}

/** 始める年度をまちがえたとき、最初の年度を別の年にする。申告のしかたや家事按分の割合は、そのまま残す。何か入れたあとでは変えられない。 */
export function moveInitialFiscalYear(db: DataDb, year: number): void {
  const dates = calendarYear(year)
  if (!isUntouched(db))
    throw new Error('仕訳や開始残高などがもう入っているので、始める年度は選び直せません')
  // 課税事業者になった日と、決算の手順の印は、その年だけのもの。
  db.update(fiscalYears)
    .set({ ...dates, taxableFrom: null, closingChecks: [] })
    .run()
}

/** 会計年度の一覧（古い順）。既定の年度と、開始残高が暫定値の年度に印を付ける。 */
export function listFiscalYears(db: DataDb): FiscalYearView[] {
  const defaultId = getOpenFiscalYear(db)?.id
  const rows = db.select().from(fiscalYears).orderBy(asc(fiscalYears.startDate)).all()
  const canRestart = isUntouched(db)
  return rows.map((y, i) => ({
    id: y.id,
    year: Number(y.startDate.slice(0, 4)),
    startDate: y.startDate,
    endDate: y.endDate,
    status: y.status,
    isDefault: y.id === defaultId,
    isProvisional: i > 0 && rows[i - 1].status === 'open',
    filedElsewhere: isFiledElsewhere(y),
    canRestart,
  }))
}
