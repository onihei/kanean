import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { asc } from 'drizzle-orm'
import { DbRouter, type DataDb } from '../../db/router.js'
import { seedDataPlane } from '../../db/data/seed.js'
import { fiscalYears } from '../../db/data/schema.js'
import { openNextFiscalYear } from '../../closing/rollover.js'
import { taxProfile, taxProfileOn, updateTaxProfile } from '../profile.js'

let tmp: string
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kanean-profile-'))
  process.env.DATA_DIR = tmp
})
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }))

/** 年度の id を、年の順に返す。 */
function setup(...years: number[]): { db: DataDb; ids: number[] } {
  const db = new DbRouter().bookDb('u_profile')
  seedDataPlane(db)
  for (const y of years)
    db.insert(fiscalYears)
      .values({ startDate: `${y}-01-01`, endDate: `${y}-12-31`, status: 'open', createdAt: 'x' })
      .run()
  return { db, ids: idsOf(db) }
}
const idsOf = (db: DataDb) =>
  db
    .select({ id: fiscalYears.id })
    .from(fiscalYears)
    .orderBy(asc(fiscalYears.startDate))
    .all()
    .map((y) => y.id)

describe('年度の申告のしかた', () => {
  it('はじめは青色申告・簡易課税で、事業区分は決まっていない', () => {
    const { db, ids } = setup(2026)
    expect(taxProfile(db, ids[0])).toEqual({
      filingType: 'blue',
      blueDeductionETax: false,
      blueQualifiedBooks: false,
      taxMethod: 'simplified',
      taxBusinessCategory: null,
      taxableFrom: null,
    })
  })

  it('次の年度は、前の年度と同じ内容で始まる（課税事業者になった日は写さない）', () => {
    const { db, ids } = setup(2026)
    updateTaxProfile(db, ids[0], {
      filingType: 'white',
      taxMethod: 'simplified',
      taxBusinessCategory: 3,
      taxableFrom: '2026-07-01',
    })
    openNextFiscalYear(db)
    expect(taxProfile(db, idsOf(db)[1])).toMatchObject({
      filingType: 'white',
      taxMethod: 'simplified',
      taxBusinessCategory: 3,
      taxableFrom: null,
    })
  })

  it('変えるのは選んだ年度だけ', () => {
    const { db, ids } = setup(2024, 2025, 2026)
    updateTaxProfile(db, ids[1], { taxMethod: 'exempt', blueDeductionETax: true })
    expect(ids.map((id) => taxProfile(db, id).taxMethod)).toEqual([
      'simplified',
      'exempt',
      'simplified',
    ])
    expect(ids.map((id) => taxProfile(db, id).blueDeductionETax)).toEqual([false, true, false])
  })

  it('課税事業者になった日は、その年の途中の日だけ。免税にすると消える', () => {
    const { db, ids } = setup(2026, 2027)
    expect(updateTaxProfile(db, ids[0], { taxableFrom: '2026-10-01' }).taxableFrom).toBe(
      '2026-10-01',
    )
    expect(() => updateTaxProfile(db, ids[0], { taxableFrom: '2027-04-01' })).toThrow(
      '2026年の日付',
    )
    expect(() => updateTaxProfile(db, ids[0], { taxableFrom: '2026-02-30' })).toThrow(
      '実在する日付',
    )
    updateTaxProfile(db, ids[0], { taxMethod: 'exempt' })
    expect(taxProfile(db, ids[0]).taxableFrom).toBeNull()
    updateTaxProfile(db, ids[1], { taxableFrom: '2027-01-01' }) // 1月1日からなら、1年を通して課税事業者
    expect(taxProfile(db, ids[1]).taxableFrom).toBeNull()
  })

  it('決まった選択肢のほかは受け付けない', () => {
    const { db, ids } = setup(2026)
    expect(() => updateTaxProfile(db, ids[0], { taxBusinessCategory: 7 as never })).toThrow(
      '第1種から第6種',
    )
    expect(() => updateTaxProfile(db, ids[0], { filingType: 'red' as never })).toThrow(
      'blue / white',
    )
    expect(() => updateTaxProfile(db, ids[0], { taxMethod: 'x' as never })).toThrow('simplified')
  })

  it('日付から引くときは、その日の年度。無ければいちばん新しい年度', () => {
    const { db, ids } = setup(2025, 2026)
    updateTaxProfile(db, ids[1], { taxMethod: 'exempt' })
    expect(taxProfileOn(db, '2025-05-01')?.taxMethod).toBe('simplified')
    expect(taxProfileOn(db, '2026-05-01')?.taxMethod).toBe('exempt')
    expect(taxProfileOn(db, '2030-05-01')?.taxMethod).toBe('exempt')
    expect(taxProfileOn(setup().db, '2030-05-01')?.taxMethod).toBe('exempt')
  })
})
