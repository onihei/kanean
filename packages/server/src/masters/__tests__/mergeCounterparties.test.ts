import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { eq } from 'drizzle-orm'
import { accounts, fiscalYears, openingBalances, subAccounts } from '../../db/data/schema.js'
import { seedDataPlane } from '../../db/data/seed.js'
import { DbRouter, type DataDb } from '../../db/router.js'
import { getEntry } from '../../journal/entries.js'
import { createManualEntry } from '../../journal/manualEntry.js'
import { accountAggregates, totalsBySub } from '../../reports/base.js'
import {
  createCounterparty,
  getCounterparty,
  listCounterparties,
  setCounterpartyActive,
  updateCounterparty,
} from '../counterparties.js'
import { mergeCounterparties } from '../mergeCounterparties.js'
import { getOrCreateCounterpartySubAccount } from '../subAccounts.js'

let tmp: string
let db: DataDb
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kanean-merge-'))
  process.env.DATA_DIR = tmp
  db = new DbRouter().bookDb('merge')
  seedDataPlane(db)
  db.insert(fiscalYears)
    .values({ startDate: '2026-01-01', endDate: '2026-12-31', status: 'open', createdAt: 'x' })
    .run()
})
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }))

const accountId = (name: string) =>
  db.select().from(accounts).where(eq(accounts.name, name)).get()!.id

describe('同じ名前の取引先', () => {
  it('㈱ と 株式会社 の違いだけなら、2つ目は作れない。使わないことにしたものなら、戻すように言う', () => {
    const id = createCounterparty(db, { name: '株式会社ミナト' })
    expect(() => createCounterparty(db, { name: '㈱ ミナト' })).toThrow(
      '取引先「株式会社ミナト」は、もうあります',
    )
    setCounterpartyActive(db, id, false)
    expect(() => createCounterparty(db, { name: '㈱ミナト' })).toThrow(
      '使わないことにした取引先に「株式会社ミナト」があります',
    )
  })

  it('名前を変えなければ、もう重なっている取引先でも、ほかの欄は直せる', () => {
    createCounterparty(db, { name: '株式会社ミナト' })
    const other = createCounterparty(db, { name: 'ルポ' })
    expect(() => updateCounterparty(db, other, { name: '（株）ミナト' })).toThrow('もうあります')
    updateCounterparty(db, other, { name: 'ルポ', email: 'a@example.com' })
    expect(getCounterparty(db, other).email).toBe('a@example.com')
  })
})

describe('取引先をまとめる', () => {
  const sell = (counterpartyId: number, amount: number) => {
    const receivable = accountId('売掛金')
    return createManualEntry(db, {
      entryDate: '2026-05-10',
      description: '保守料',
      lines: [
        {
          side: 'debit',
          accountId: receivable,
          subAccountId: getOrCreateCounterpartySubAccount(db, receivable, counterpartyId),
          counterpartyId,
          amount,
        },
        { side: 'credit', accountId: accountId('売上高'), counterpartyId, amount },
      ],
    })
  }

  it('仕訳・補助科目・開始残高を1つにし、合計は変えない。無かった欄は移し、まとめた元は使わないことにする', () => {
    const into = createCounterparty(db, { name: '株式会社ソラノワ', email: 'keep@example.com' })
    const from = createCounterparty(db, {
      name: 'ソラノワ',
      nameKana: 'ソラノワ',
      email: 'old@example.com',
    })
    sell(into, 1_000)
    const moved = sell(from, 500)
    const subs = [into, from].map((id) =>
      getOrCreateCounterpartySubAccount(db, accountId('売掛金'), id),
    )
    for (const [i, subAccountId] of subs.entries())
      db.insert(openingBalances)
        .values({
          fiscalYearId: 1,
          accountId: accountId('売掛金'),
          subAccountId,
          side: 'debit',
          amount: 100 * (i + 1),
        })
        .run()
    const before = accountAggregates(db, 1)

    mergeCounterparties(db, from, into)
    expect(accountAggregates(db, 1)).toEqual(before)
    expect(getEntry(db, moved).lines.map((l) => [l.counterpartyName, l.subAccountName])).toEqual([
      ['株式会社ソラノワ', '株式会社ソラノワ'],
      ['株式会社ソラノワ', null],
    ])
    const receivables = [...totalsBySub(db, 1).get(accountId('売掛金'))!]
    expect(receivables).toMatchObject([[subs[0], { debit: 1_800 }]])
    expect(getCounterparty(db, into)).toMatchObject({
      nameKana: 'ソラノワ',
      email: 'keep@example.com',
    })
    expect(listCounterparties(db).map((c) => c.name)).toEqual(['株式会社ソラノワ'])
    expect(getCounterparty(db, from)).toMatchObject({
      isActive: false,
      memo: '「株式会社ソラノワ」にまとめた',
    })
  })

  it('まとめる先に同じ科目の補助科目が無ければ、名前を付け替えて引き継ぐ', () => {
    const into = createCounterparty(db, { name: '合同会社ルポ' })
    const from = createCounterparty(db, { name: 'ルポ' })
    sell(from, 500)
    mergeCounterparties(db, from, into)
    expect(
      db
        .select({ name: subAccounts.name, counterpartyId: subAccounts.counterpartyId })
        .from(subAccounts)
        .where(eq(subAccounts.counterpartyId, into))
        .all(),
    ).toEqual([{ name: '合同会社ルポ', counterpartyId: into }])
    expect(() => mergeCounterparties(db, into, into)).toThrow('別の取引先を選んでください')
  })

  it('明細を取り込むカードの登録は、まとめた先に引き継ぐ。どちらも取り込む口座なら断る', () => {
    const payable = accountId('未払金')
    const [former, into] = ['楽天カード', '楽天カード株式会社'].map((name) =>
      createCounterparty(db, { name }),
    )
    const [formerSub, intoSub] = [former, into].map((id) =>
      getOrCreateCounterpartySubAccount(db, payable, id),
    )
    const link = (id: number, linkedAccountRef: string) =>
      db
        .update(subAccounts)
        .set({ linkedAccountRef, importSourceType: 'format:1' })
        .where(eq(subAccounts.id, id))
        .run()
    link(formerSub, 'format:1-1')
    mergeCounterparties(db, former, into)
    expect(
      db
        .select({
          id: subAccounts.id,
          ref: subAccounts.linkedAccountRef,
          type: subAccounts.importSourceType,
        })
        .from(subAccounts)
        .where(eq(subAccounts.accountId, payable))
        .all(),
    ).toContainEqual({ id: intoSub, ref: 'format:1-1', type: 'format:1' })

    const other = createCounterparty(db, { name: '別のカード' })
    link(getOrCreateCounterpartySubAccount(db, payable, other), 'format:1-2')
    expect(() => mergeCounterparties(db, other, into)).toThrow(
      'どちらも明細を取り込む口座・カードなので、1つにまとめられません',
    )
    expect(getCounterparty(db, other).isActive).toBe(true)
  })
})
