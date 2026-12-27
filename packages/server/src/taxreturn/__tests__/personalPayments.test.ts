import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DbRouter, type DataDb } from '../../db/router.js'
import { fiscalYears } from '../../db/data/schema.js'
import { seedDataPlane } from '../../db/data/seed.js'
import { requireAccountIdByName } from '../../db/lookups.js'
import { createManualEntry } from '../../journal/manualEntry.js'
import { personalPaymentOf } from '../../journal/merchants.js'
import { personalPayments } from '../personalPayments.js'

let tmp: string
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kanean-personal-payments-'))
  process.env.DATA_DIR = tmp
})
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }))

function pay(
  db: DataDb,
  fyId: number,
  entryDate: string,
  description: string,
  amount: number,
  status: 'confirmed' | 'draft' = 'confirmed',
) {
  createManualEntry(db, {
    fiscalYearId: fyId,
    entryDate,
    description,
    status,
    lines: [
      { side: 'debit', accountId: requireAccountIdByName(db, '事業主貸'), amount },
      { side: 'credit', accountId: requireAccountIdByName(db, '普通預金'), amount },
    ],
  })
}

describe('personalPaymentOf（事業主貸の支払いが当たる欄）', () => {
  it.each([
    ['国民年金保険料', '2026-05-07', { name: '国民年金', box: 'socialInsurance' }],
    ['ｺｸﾐﾝﾈﾝｷﾝ', '2026-05-07', { name: '国民年金', box: 'socialInsurance' }],
    ['ﾆﾎﾝﾈﾝｷﾝｷｺｳ', '2026-05-07', { name: '国民年金', box: 'socialInsurance' }],
    ['国民年金基金連合会', '2026-05-26', { name: 'iDeCo', box: 'smallBusinessMutualAid' }],
    ['ｼﾖｳｷﾎﾞｷﾖｳｻｲ', '2026-05-18', { name: '小規模企業共済', box: 'smallBusinessMutualAid' }],
    ['さとふる', '2026-11-03', { name: 'ふるさと納税', box: 'donation' }],
    ['コクゼイ シヨトクゼイ', '2026-07-31', { name: '予定納税', box: 'estimatedPrepaid' }],
    ['コクゼイ シヨトクゼイ', '2026-04-22', null], // 前の年の確定申告で納めた分
    ['住民税 普通徴収', '2026-06-30', null],
    ['カード引出 セブン銀行', '2026-06-30', null],
  ])('%s（%s）', (description, date, expected) => {
    expect(personalPaymentOf(description, date)).toEqual(expected)
  })
})

describe('personalPayments', () => {
  it('確定した事業主貸の支払いを、名前ごとに回数と合計でまとめる', () => {
    const db = new DbRouter().bookDb('u_personal_payments')
    seedDataPlane(db)
    const fyId = db
      .insert(fiscalYears)
      .values({ startDate: '2026-01-01', endDate: '2026-12-31', status: 'open', createdAt: 'x' })
      .returning()
      .all()[0].id
    pay(db, fyId, '2026-04-30', '国民年金保険料', 17_920)
    pay(db, fyId, '2026-05-31', '国民年金保険料', 17_920)
    pay(db, fyId, '2026-06-30', '国民健康保険料', 43_800)
    pay(db, fyId, '2026-07-31', '国民年金保険料', 17_920, 'draft')
    pay(db, fyId, '2026-06-30', '住民税 普通徴収', 84_300)
    expect(personalPayments(db, fyId)).toEqual([
      { name: '国民健康保険', box: 'socialInsurance', count: 1, amount: 43_800 },
      { name: '国民年金', box: 'socialInsurance', count: 2, amount: 35_840 },
    ])
  })
})
