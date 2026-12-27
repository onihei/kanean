import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DbRouter, type DataDb } from '../../db/router.js'
import { seedDataPlane } from '../../db/data/seed.js'
import { fiscalYears, journalEntries, counterparties } from '../../db/data/schema.js'
import { getEntry } from '../../journal/entries.js'
import { recordWithheldSale } from '../withheldSale.js'
import { withheldTax } from '../withheldTax.js'

let tmp: string
const USER = 'u_withholding'

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kanean-wh-'))
  process.env.DATA_DIR = tmp
})
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }))

function setup(): { db: DataDb; fyId: number } {
  const db = new DbRouter().bookDb(USER)
  seedDataPlane(db)
  const fy = db
    .insert(fiscalYears)
    .values({
      startDate: '2026-01-01',
      endDate: '2026-12-31',
      status: 'open',
      createdAt: '2026-01-01T00:00:00Z',
    })
    .returning()
    .all()[0]
  return { db, fyId: fy.id }
}

function addCounterparty(db: DataDb, name: string): number {
  return db
    .insert(counterparties)
    .values({ name, isActive: true, createdAt: 'x', updatedAt: 'x' })
    .returning()
    .all()[0].id
}

describe('源泉徴収された売上と入金の記帳', () => {
  /** 仕訳を「借方 科目 額 … / 貸方 …」の形にする。 */
  const slip = (db: DataDb, entryId: number) => {
    const { entryDate, lines } = getEntry(db, entryId)
    return [
      entryDate,
      ...lines.map(
        (l) =>
          `${l.side === 'debit' ? '借' : '貸'} ${[l.accountName, l.subAccountName].filter(Boolean).join('/')} ${l.amount}`,
      ),
    ]
  }

  it('実際に差し引かれた額を渡せば、計算せずにその額で起票する（端数の1円違い）', () => {
    const { db } = setup()
    expect(
      recordWithheldSale(db, { entryDate: '2026-06-01', gross: 109_999, withholding: 10_211 }),
    ).toMatchObject({ withholding: 10_211, deposit: 99_788 })
  })

  it('税込の全額にかけた額を超える源泉は、金額の打ち間違いとして断る', () => {
    const { db } = setup()
    expect(() =>
      recordWithheldSale(db, { entryDate: '2026-06-01', gross: 110_000, withholding: 50_000 }),
    ).toThrow('売上の額と入金の額を確かめてください')
  })

  it('終えた日に入金された売上は、1件の仕訳にする', () => {
    const { db } = setup()
    const cp = addCounterparty(db, '株式会社クライアント')
    const r = recordWithheldSale(db, {
      entryDate: '2026-06-01',
      counterpartyId: cp,
      gross: 110_000,
      withholding: 10_210,
    })
    expect(r).toMatchObject({ saleEntryId: null, withholding: 10_210, deposit: 99_790 })
    expect(slip(db, r.entryId)).toEqual([
      '2026-06-01',
      '借 普通預金 99790',
      '貸 売上高 110000',
      '借 事業主貸/源泉所得税 10210',
    ])
    expect(getEntry(db, r.entryId)).toMatchObject({ status: 'confirmed' })
    expect(getEntry(db, r.entryId).lines.every((l) => l.counterpartyId === cp)).toBe(true)
  })

  it('先に終えた仕事は、終えた日に売上と源泉を立て、入金で売掛金を消す（手数料も引ける）', () => {
    const { db, fyId } = setup()
    const cp = addCounterparty(db, '文芸ひかり')
    const r = recordWithheldSale(db, {
      saleDate: '2026-11-25',
      entryDate: '2026-12-25',
      counterpartyId: cp,
      gross: 55_000,
      withholding: 5_105,
      fee: 440,
      description: '11月分 原稿料',
    })
    expect(slip(db, r.saleEntryId!)).toEqual([
      '2026-11-25',
      '借 売掛金/文芸ひかり 49895',
      '貸 売上高 55000',
      '借 事業主貸/源泉所得税 5105',
    ])
    expect(slip(db, r.entryId)).toEqual([
      '2026-12-25',
      '借 普通預金 49455',
      '貸 売掛金/文芸ひかり 49895',
      '借 支払手数料 440',
    ])
    expect(withheldTax(db, fyId).rows).toEqual([
      expect.objectContaining({ payerName: '文芸ひかり', revenue: 55_000, withholding: 5_105 }),
    ])
  })

  it('入金日より後に終えた仕事は断り、売上も残さない', () => {
    const { db } = setup()
    expect(() =>
      recordWithheldSale(db, {
        saleDate: '2026-12-26',
        entryDate: '2026-12-25',
        gross: 55_000,
        withholding: 5_105,
      }),
    ).toThrow('仕事を終えた日が、入金日より後になっています')
    expect(() =>
      recordWithheldSale(db, {
        saleDate: '2025-12-26',
        entryDate: '2026-01-25',
        gross: 55_000,
        withholding: 5_105,
      }),
    ).toThrow()
    expect(db.select().from(journalEntries).all()).toEqual([])
  })
})
