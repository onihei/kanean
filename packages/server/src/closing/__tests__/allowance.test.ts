import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { eq } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { accounts, fiscalYears } from '../../db/data/schema.js'
import { seedDataPlane } from '../../db/data/seed.js'
import { DbRouter, type DataDb } from '../../db/router.js'
import { filingPrecheck } from '../../filing/service.js'
import { createManualEntry } from '../../journal/manualEntry.js'
import { profitAndLoss } from '../../reports/reports.js'
import { buildBlueStatementReport } from '../../taxreturn/blueStatement.js'
import { updateTaxProfile } from '../../taxreturn/profile.js'
import { allowanceState, postAllowance } from '../allowance.js'
import { bookedClosingEntries } from '../entries.js'
import { executeRollover } from '../rollover.js'

let tmp: string
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kanean-allowance-'))
  process.env.DATA_DIR = tmp
})
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }))

function setup(): { db: DataDb; fyId: number } {
  const db = new DbRouter().bookDb('allowance')
  seedDataPlane(db)
  const fyId = db
    .insert(fiscalYears)
    .values({ startDate: '2025-01-01', endDate: '2025-12-31', status: 'open', createdAt: 'x' })
    .returning()
    .get().id
  return { db, fyId }
}
const accountId = (db: DataDb, name: string): number =>
  db.select().from(accounts).where(eq(accounts.name, name)).get()!.id
const post = (
  db: DataDb,
  entryDate: string,
  debit: string,
  credit: string,
  amount: number,
): number =>
  createManualEntry(db, {
    entryDate,
    lines: [
      { side: 'debit', accountId: accountId(db, debit), amount },
      { side: 'credit', accountId: accountId(db, credit), amount },
    ],
  })

describe('貸倒引当金', () => {
  it('売掛金も去年の分も無ければ、手順に出さない', () => {
    const { db, fyId } = setup()
    expect(allowanceState(db, fyId)).toBeNull()
    expect(() => postAllowance(db, fyId, true)).toThrow('年末の売掛金が無い')
  })

  it('年末の売掛金の5.5%を今年の経費に入れ、決算書の計算欄にも出る。売掛金が変われば入れ直しを求める', () => {
    const { db, fyId } = setup()
    post(db, '2025-12-20', '売掛金', '売上高', 880_010)
    expect(allowanceState(db, fyId)).toEqual({
      receivables: 880_010,
      limit: 48_400,
      carried: 0,
      provided: null,
      upToDate: true,
      manual: false,
    })
    postAllowance(db, fyId, true)
    expect(allowanceState(db, fyId)).toMatchObject({ provided: 48_400, upToDate: true })
    expect(profitAndLoss(db, fyId).netIncome).toBe(880_010 - 48_400)
    expect(buildBlueStatementReport(db, fyId).reserveAllowance).toMatchObject({
      grossReceivables: 880_010,
      limit: 48_400,
      total: 48_400,
    })

    post(db, '2025-12-25', '普通預金', '売掛金', 80_010)
    expect(allowanceState(db, fyId)).toMatchObject({
      limit: 44_000,
      provided: 48_400,
      upToDate: false,
    })
    expect(filingPrecheck(db, fyId).issues.some((i) => i.code === 'allowance_outdated')).toBe(true)
    postAllowance(db, fyId, true)
    expect(allowanceState(db, fyId)).toMatchObject({ provided: 44_000, upToDate: true })
    postAllowance(db, fyId, false)
    expect(bookedClosingEntries(db, fyId, 'allowance')).toEqual([])
  })

  it('去年の分は、今年の収入に戻す。今年の分を入れなくても、戻し入れは要る', () => {
    const { db, fyId } = setup()
    post(db, '2025-12-20', '売掛金', '売上高', 1_000_000)
    postAllowance(db, fyId, true)
    const { nextFiscalYearId: next } = executeRollover(db, fyId)
    post(db, '2026-01-31', '普通預金', '売掛金', 1_000_000)

    expect(allowanceState(db, next)).toMatchObject({
      receivables: 0,
      limit: 0,
      carried: 55_000,
      provided: null,
      upToDate: false,
    })
    expect(
      filingPrecheck(db, next).issues.find((i) => i.code === 'allowance_outdated')?.message,
    ).toBe('2025年の貸倒引当金55,000円を、2026年の収入に戻していません')
    postAllowance(db, next, false)
    expect(allowanceState(db, next)).toMatchObject({ provided: null, upToDate: true })
    expect(profitAndLoss(db, next).netIncome).toBe(55_000)
  })

  it('白色申告では使えない。去年まで青色だった人の戻し入れだけはできる', () => {
    const { db, fyId } = setup()
    post(db, '2025-12-20', '売掛金', '売上高', 1_000_000)
    updateTaxProfile(db, fyId, { filingType: 'white' })
    expect(allowanceState(db, fyId)).toBeNull()
    expect(() => postAllowance(db, fyId, true)).toThrow('青色申告の人だけ')
  })

  it('仕訳入力で入れてあれば、二重に入れない', () => {
    const { db, fyId } = setup()
    post(db, '2025-12-20', '売掛金', '売上高', 1_000_000)
    post(db, '2025-12-31', '貸倒引当金繰入', '貸倒引当金', 50_000)
    expect(allowanceState(db, fyId)).toMatchObject({ manual: true, upToDate: true })
    expect(() => postAllowance(db, fyId, true)).toThrow('仕訳入力ですでに入っています')
  })
})
