import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { and, eq, sql } from 'drizzle-orm'
import { DbRouter, type DataDb } from '../../db/router.js'
import { seedDataPlane } from '../../db/data/seed.js'
import {
  fiscalYears,
  journalEntries,
  journalLines,
  accounts,
  prorationPayees,
  subAccounts,
  taxCategories,
} from '../../db/data/schema.js'
import {
  copyPriorProration,
  listProrationSettings,
  upsertProrationSetting,
  deleteProrationSetting,
  postProration,
  prorationSetup,
  setPayeeRatio,
} from '../proration.js'
import { createManualEntry } from '../../journal/manualEntry.js'
import { createCounterparty } from '../../masters/counterparties.js'
import { createDepartment } from '../../masters/departments.js'
import { rentBreakdown } from '../../reports/breakdowns.js'
import {
  departmentProfitAndLoss,
  profitAndLoss,
  taxExcludedProfitAndLoss,
  trialBalance,
} from '../../reports/reports.js'

let tmp: string
const USER = 'u_prorate'

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kanean-prorate-'))
  process.env.DATA_DIR = tmp
})
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }))

function accId(db: DataDb, name: string): number {
  return db.select().from(accounts).where(eq(accounts.name, name)).all()[0].id
}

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

/** 借)経費科目（任意で補助）/ 貸)普通預金 の confirmed 仕訳を1本。 */
function addExpense(
  db: DataDb,
  fyId: number,
  expenseAccount: string,
  amount: number,
  subAccountId?: number,
  { description = '経費', counterpartyId = null as number | null } = {},
) {
  const e = db
    .insert(journalEntries)
    .values({
      fiscalYearId: fyId,
      entryDate: '2026-06-01',
      description,
      source: 'manual',
      status: 'confirmed',
      createdAt: 'x',
      updatedAt: 'x',
    })
    .returning()
    .all()[0]
  db.insert(journalLines)
    .values({
      entryId: e.id,
      lineNo: 1,
      side: 'debit',
      accountId: accId(db, expenseAccount),
      subAccountId,
      counterpartyId,
      amount,
    })
    .run()
  db.insert(journalLines)
    .values({ entryId: e.id, lineNo: 2, side: 'credit', accountId: accId(db, '普通預金'), amount })
    .run()
  return e.id
}

function addSubAccount(db: DataDb, accountName: string, name: string): number {
  return db
    .insert(subAccounts)
    .values({ accountId: accId(db, accountName), name, createdAt: 'x', updatedAt: 'x' })
    .returning()
    .all()[0].id
}

describe('家事按分（設定 + 期末一括起票）', () => {
  it('事業60%: 経費10万 → 家事分4万を 借)事業主貸/貸)経費 に振替', () => {
    const { db, fyId } = setup()
    addExpense(db, fyId, '水道光熱費', 100000)
    upsertProrationSetting(db, {
      fiscalYearId: fyId,
      accountId: accId(db, '水道光熱費'),
      businessRatio: 60,
    })

    const r = postProration(db, fyId)
    expect(r).toMatchObject({ posted: 1, totalHousehold: 40000 })

    const entry = db
      .select()
      .from(journalEntries)
      .where(eq(journalEntries.source, 'proration'))
      .all()[0]
    expect(entry.status).toBe('confirmed')
    expect(entry.entryDate).toBe('2026-12-31')
    const lines = db.select().from(journalLines).where(eq(journalLines.entryId, entry.id)).all()
    expect(lines.find((l) => l.accountId === accId(db, '事業主貸'))).toMatchObject({
      side: 'debit',
      amount: 40000,
    })
    expect(lines.find((l) => l.accountId === accId(db, '水道光熱費'))).toMatchObject({
      side: 'credit',
      amount: 40000,
    })

    // P/L 経費は事業分6万に減る。試算表は一致。
    expect(
      profitAndLoss(db, fyId).expenses.rows.find((x) => x.accountName === '水道光熱費')!.balance,
    ).toBe(60000)
    expect(trialBalance(db, fyId).balanced).toBe(true)
  })

  it('家事分は円未満切捨て: 99,999 × 40% = 39,999.6 → 39,999', () => {
    const { db, fyId } = setup()
    addExpense(db, fyId, '通信費', 99999)
    upsertProrationSetting(db, {
      fiscalYearId: fyId,
      accountId: accId(db, '通信費'),
      businessRatio: 60,
    })
    expect(postProration(db, fyId).totalHousehold).toBe(39999)
  })

  it('再実行で洗い替え: gross は再計算され複利化しない', () => {
    const { db, fyId } = setup()
    addExpense(db, fyId, '水道光熱費', 100000)
    upsertProrationSetting(db, {
      fiscalYearId: fyId,
      accountId: accId(db, '水道光熱費'),
      businessRatio: 60,
    })
    postProration(db, fyId)
    const second = postProration(db, fyId)
    expect(second.totalHousehold).toBe(40000) // 60,000×40%=24,000 にならない
    expect(
      db.select().from(journalEntries).where(eq(journalEntries.source, 'proration')).all(),
    ).toHaveLength(1)
  })

  it('事業80%: 桁落ちで1円不足しない（50,000×20%=10,000）', () => {
    const { db, fyId } = setup()
    addExpense(db, fyId, '通信費', 50000)
    upsertProrationSetting(db, {
      fiscalYearId: fyId,
      accountId: accId(db, '通信費'),
      businessRatio: 80,
    })
    expect(postProration(db, fyId).totalHousehold).toBe(10000) // 1-0.8=0.199… の桁落ちなら 9,999
  })

  it('割合は0.1%きざみで持つ: 100,000 × (100 − 38.1)% = 61,900', () => {
    const { db, fyId } = setup()
    addExpense(db, fyId, '地代家賃', 100000)
    upsertProrationSetting(db, {
      fiscalYearId: fyId,
      accountId: accId(db, '地代家賃'),
      businessRatio: 38.12,
    })
    expect(listProrationSettings(db, fyId)[0]).toMatchObject({
      businessRatio: 38.1,
      householdAmount: 61900,
    })
    expect(postProration(db, fyId).totalHousehold).toBe(61900)
  })

  it('upsert: 同一年度・科目は更新（重複作成しない）', () => {
    const { db, fyId } = setup()
    const aid = accId(db, '水道光熱費')
    const id1 = upsertProrationSetting(db, {
      fiscalYearId: fyId,
      accountId: aid,
      businessRatio: 60,
    })
    const id2 = upsertProrationSetting(db, {
      fiscalYearId: fyId,
      accountId: aid,
      businessRatio: 50,
    })
    expect(id2).toBe(id1)
    const list = listProrationSettings(db, fyId)
    expect(list).toHaveLength(1)
    expect(list[0].businessRatio).toBe(50)
  })

  it('事業100%は家事分0で起票なし', () => {
    const { db, fyId } = setup()
    addExpense(db, fyId, '水道光熱費', 100000)
    upsertProrationSetting(db, {
      fiscalYearId: fyId,
      accountId: accId(db, '水道光熱費'),
      businessRatio: 100,
    })
    const r = postProration(db, fyId)
    expect(r.posted).toBe(0)
    expect(r.lines[0]).toMatchObject({ householdAmount: 0 })
  })

  it('delete で設定が消える', () => {
    const { db, fyId } = setup()
    const id = upsertProrationSetting(db, {
      fiscalYearId: fyId,
      accountId: accId(db, '通信費'),
      businessRatio: 70,
    })
    deleteProrationSetting(db, fyId, id)
    expect(listProrationSettings(db, fyId)).toHaveLength(0)
  })

  it('まだ決めていない年には、前の年の割合を出し、決め方ごと写せる', () => {
    const { db, fyId } = setup()
    const next = db
      .insert(fiscalYears)
      .values({ startDate: '2027-01-01', endDate: '2027-12-31', status: 'open', createdAt: 'x' })
      .returning()
      .all()[0].id
    upsertProrationSetting(db, {
      fiscalYearId: fyId,
      accountId: accId(db, '地代家賃'),
      businessRatio: 40,
      note: '仕事部屋16㎡ ÷ 自宅40㎡',
    })
    expect(prorationSetup(db, next).prior).toEqual([
      { accountName: '地代家賃', subAccountName: null, businessRatio: 40 },
    ])
    copyPriorProration(db, next)
    expect(prorationSetup(db, next)).toMatchObject({
      prior: [],
      settings: [{ accountName: '地代家賃', businessRatio: 40, note: '仕事部屋16㎡ ÷ 自宅40㎡' }],
    })
  })

  it('補助別設定と科目レベル設定の併存: 科目レベルは補助分を二重按分しない', () => {
    const { db, fyId } = setup()
    const aid = accId(db, '水道光熱費')
    const subId = addSubAccount(db, '水道光熱費', '店舗A')
    addExpense(db, fyId, '水道光熱費', 100000, subId) // 補助あり
    addExpense(db, fyId, '水道光熱費', 50000) // 補助なし（科目レベルが拾う）

    // 補助別: 事業60%（家事40% = 40,000）／ 科目レベル: 事業80%（家事20% = 10,000、補助分は除外）
    upsertProrationSetting(db, {
      fiscalYearId: fyId,
      accountId: aid,
      subAccountId: subId,
      businessRatio: 60,
    })
    upsertProrationSetting(db, { fiscalYearId: fyId, accountId: aid, businessRatio: 80 })

    const r = postProration(db, fyId)
    // 補助分を二重計上していれば科目レベルは 150,000×20%=30,000 になる。除外で 10,000。
    expect(r.totalHousehold).toBe(50000) // 40,000 + 10,000
    expect(r.posted).toBe(2)
    expect(trialBalance(db, fyId).balanced).toBe(true)
  })

  describe('支払先だけの割合', () => {
    /** 自宅の家賃（毎月・摘要に月が入る）と、仕事だけに使うコワーキング。 */
    const rent = () => {
      const { db, fyId } = setup()
      for (let month = 1; month <= 11; month++)
        addExpense(db, fyId, '地代家賃', 128_000, undefined, { description: `家賃 ${month}月分` })
      const id = upsertProrationSetting(db, {
        fiscalYearId: fyId,
        accountId: accId(db, '地代家賃'),
        businessRatio: 40,
      })
      const setting = () => listProrationSettings(db, fyId)[0]
      const payee = (name: string) => setting().payees.find((p) => p.name === name)!
      return { db, fyId, id, setting, payee }
    }

    it('支払先ごとの額が見え、仕事だけの支払先を外せる', () => {
      const { db, fyId, id, setting, payee } = rent()
      for (const amount of [11_000, 108_900])
        addExpense(db, fyId, '地代家賃', amount, undefined, {
          description: '青山コワーキング 利用料',
        })
      expect(setting()).toMatchObject({ expenseAmount: 1_527_900, householdAmount: 916_740 })
      expect(setting().payees).toMatchObject([
        {
          name: '家賃',
          count: 11,
          amount: 1_408_000,
          businessRatio: null,
          householdAmount: 844_800,
        },
        {
          name: '青山コワーキング 利用料',
          count: 2,
          amount: 119_900,
          businessRatio: null,
          householdAmount: 71_940,
        },
      ])

      setPayeeRatio(db, fyId, id, { ...payee('青山コワーキング 利用料'), businessRatio: 100 })
      expect(setting()).toMatchObject({ expenseAmount: 1_527_900, householdAmount: 844_800 })
      expect(payee('青山コワーキング 利用料')).toMatchObject({
        businessRatio: 100,
        householdAmount: 0,
      })

      postProration(db, fyId)
      expect(prorationSetup(db, fyId).state).toMatchObject({
        amount: 844_800,
        bookedAmount: 844_800,
        upToDate: true,
      })
      // 科目の割合に戻す
      setPayeeRatio(db, fyId, id, { ...payee('青山コワーキング 利用料'), businessRatio: null })
      expect(prorationSetup(db, fyId).state).toMatchObject({ amount: 916_740, upToDate: false })
    })

    it('決算書の地代家賃の内訳も、支払先ごとの割合で分かれる', () => {
      const { db, fyId, id, payee } = rent()
      const now = { createdAt: 'x', updatedAt: 'x' }
      const cowork = createCounterparty(db, { name: '青山コワーキング', ...now })
      addExpense(db, fyId, '地代家賃', 119_900, undefined, { counterpartyId: cowork })
      setPayeeRatio(db, fyId, id, { ...payee('青山コワーキング'), businessRatio: 100 })
      postProration(db, fyId)
      expect(rentBreakdown(db, fyId)).toMatchObject({
        rows: [
          { name: null, paid: 1_408_000, amount: 563_200 },
          { name: '青山コワーキング', paid: 119_900, amount: 119_900 },
        ],
        total: 683_100,
      })
      // 仕訳を入れたあとに設定を消しても、内訳の合計は損益と合う
      deleteProrationSetting(db, fyId, id)
      expect(db.select().from(prorationPayees).all()).toEqual([])
      expect(rentBreakdown(db, fyId).total).toBe(683_100)
    })

    it('摘要で決めた割合は、あとから取引先を付けても外れない', () => {
      const { db, fyId, id, setting, payee } = rent()
      const entryId = addExpense(db, fyId, '地代家賃', 119_900, undefined, {
        description: '青山コワーキング 利用料',
      })
      setPayeeRatio(db, fyId, id, { ...payee('青山コワーキング 利用料'), businessRatio: 100 })
      const counterpartyId = createCounterparty(db, { name: '青山コワーキング' })
      db.update(journalLines).set({ counterpartyId }).where(eq(journalLines.entryId, entryId)).run()
      expect(setting().householdAmount).toBe(844_800)
    })

    it('次の年度に、支払先の割合ごと写す。今年の支払いが無くても見える', () => {
      const { db, fyId, id, payee } = rent()
      addExpense(db, fyId, '地代家賃', 119_900, undefined, {
        description: '青山コワーキング 利用料',
      })
      setPayeeRatio(db, fyId, id, { ...payee('青山コワーキング 利用料'), businessRatio: 100 })
      const next = db
        .insert(fiscalYears)
        .values({ startDate: '2027-01-01', endDate: '2027-12-31', status: 'open', createdAt: 'x' })
        .returning()
        .all()[0].id
      copyPriorProration(db, next)
      expect(listProrationSettings(db, next)).toMatchObject([
        {
          accountName: '地代家賃',
          businessRatio: 40,
          payees: [{ name: '青山コワーキング 利用料', count: 0, amount: 0, businessRatio: 100 }],
        },
      ])
      expect(() => copyPriorProration(db, next)).toThrow('もう決めてあります')
    })

    it('月や番号だけが違う摘要は、1つの支払先にまとめる', () => {
      const { db, fyId } = setup()
      const texts = [
        'ﾄｳｷﾖｳｶﾞｽ 11ｶﾞﾂﾌﾞﾝ',
        'トウキヨウガス 12ガツブン',
        'NTTドコモ 0012',
        'ＮＴＴドコモ　0013',
        '2026年10月分 水道料金(10月分)',
        '水道料金',
        '',
        '4649',
      ]
      for (const description of texts)
        addExpense(db, fyId, '水道光熱費', 1_000, undefined, { description })
      upsertProrationSetting(db, {
        fiscalYearId: fyId,
        accountId: accId(db, '水道光熱費'),
        businessRatio: 40,
      })
      const payees = listProrationSettings(db, fyId)[0].payees.map((p) => `${p.name} ${p.count}`)
      expect(payees.sort()).toEqual(
        ['（摘要なし） 1', '4649 1', 'NTTドコモ 2', 'トウキヨウガス 2', '水道料金 2'].sort(),
      )
    })

    it('返金は、同じ支払先の割合で差し引く', () => {
      const { db, fyId, id, setting, payee } = rent()
      addExpense(db, fyId, '地代家賃', 50_000, undefined, { description: '倉庫' })
      addExpense(db, fyId, '地代家賃', -10_000, undefined, { description: '敷金精算の戻り' })
      setPayeeRatio(db, fyId, id, { ...payee('倉庫'), businessRatio: 100 })
      // (1,408,000 − 10,000) × 60%
      expect(setting()).toMatchObject({ expenseAmount: 1_448_000, householdAmount: 838_800 })
      expect(setting().payees.reduce((t, p) => t + p.householdAmount, 0)).toBe(838_800)
    })

    it('支払先が決まらないもの、範囲外の割合、無くなった設定は断る', () => {
      const { db, fyId, id } = rent()
      expect(() =>
        setPayeeRatio(db, fyId, id, {
          counterpartyId: null,
          description: null,
          businessRatio: 100,
        }),
      ).toThrow('支払先を選んでください')
      expect(() =>
        setPayeeRatio(db, fyId, id, {
          counterpartyId: null,
          description: '家賃',
          businessRatio: 101,
        }),
      ).toThrow('0〜100%')
      expect(() =>
        setPayeeRatio(db, fyId, 999, {
          counterpartyId: null,
          description: '家賃',
          businessRatio: 100,
        }),
      ).toThrow('もうありません')
    })
  })

  describe('もう事業主貸に移してある家事分', () => {
    /** 科目名と額の行から、確定した仕訳を1本入れる。 */
    const book = (
      db: DataDb,
      date: string,
      description: string,
      ...lines: [side: 'debit' | 'credit', account: string, amount: number][]
    ) =>
      createManualEntry(db, {
        entryDate: date,
        description,
        lines: lines.map(([side, account, amount]) => ({
          side,
          accountId: accId(db, account),
          amount,
        })),
      })
    const rent = (businessRatio: number) => {
      const { db, fyId } = setup()
      for (let month = 1; month <= 12; month++)
        book(
          db,
          `2026-${String(month).padStart(2, '0')}-27`,
          `家賃 ${month}月分`,
          ['debit', '地代家賃', 98_000],
          ['credit', '普通預金', 98_000],
        )
      upsertProrationSetting(db, {
        fiscalYearId: fyId,
        accountId: accId(db, '地代家賃'),
        businessRatio,
      })
      return {
        db,
        fyId,
        setting: () => listProrationSettings(db, fyId)[0],
        state: () => prorationSetup(db, fyId).state,
      }
    }

    it('前の会計ソフトから移した按分があれば、二重に除かない', () => {
      const { db, fyId, setting, state } = rent(40)
      book(
        db,
        '2026-12-31',
        '家事按分 地代家賃（私用60%）',
        ['debit', '事業主貸', 705_600],
        ['credit', '地代家賃', 705_600],
      )
      expect(setting()).toMatchObject({
        expenseAmount: 1_176_000,
        householdAmount: 705_600,
        removedAmount: 705_600,
        settledAmount: 0,
      })
      expect(setting().payees).toMatchObject([
        { name: '家賃', amount: 1_176_000, householdAmount: 705_600 },
      ])
      expect(state()).toEqual({ count: 0, amount: 0, bookedAmount: null, upToDate: true })
      // 内訳にも、支払先の無いマイナスの行を出さない
      expect(rentBreakdown(db, fyId)).toMatchObject({
        rows: [{ name: null, paid: 1_176_000, amount: 470_400 }],
        total: 470_400,
      })
    })

    it('途中まで除いてあれば、足りない分だけを除く。何科目かをまとめた仕訳でもよい', () => {
      const { db, fyId, setting, state } = rent(40)
      book(
        db,
        '2026-06-30',
        '家事分の振替',
        ['debit', '事業主貸', 363_800],
        ['credit', '地代家賃', 352_800],
        ['credit', '通信費', 11_000],
      )
      expect(setting()).toMatchObject({ householdAmount: 705_600, removedAmount: 352_800 })
      postProration(db, fyId)
      expect(state()).toEqual({ count: 1, amount: 352_800, bookedAmount: 352_800, upToDate: true })
      expect(
        profitAndLoss(db, fyId).expenses.rows.find((r) => r.accountName === '地代家賃')!.amount,
      ).toBe(470_400)
    })

    it('支払いと同じ額を事業主貸に移した仕訳は、その支払いの取り消しとみる', () => {
      const { db, setting } = rent(40)
      book(
        db,
        '2026-07-01',
        '私用だったので取り消し',
        ['debit', '事業主貸', 98_000],
        ['credit', '地代家賃', 98_000],
      )
      expect(setting()).toMatchObject({
        expenseAmount: 1_078_000,
        householdAmount: 646_800,
        removedAmount: 0,
      })
    })

    it('入れたときに家事分を分けてある支払いには、割合を掛けない', () => {
      const { db, setting } = rent(40)
      book(
        db,
        '2026-08-01',
        '駐車場',
        ['debit', '地代家賃', 4_000],
        ['debit', '事業主貸', 6_000],
        ['credit', '普通預金', 10_000],
      )
      // カードの引き落としのように、いくつもの経費と私用が並ぶ仕訳は、まだ分けていないとみる
      book(
        db,
        '2026-08-02',
        '引き落とし',
        ['debit', '地代家賃', 1_000],
        ['debit', '消耗品費', 500],
        ['debit', '事業主貸', 700],
        ['credit', '普通預金', 2_200],
      )
      expect(setting()).toMatchObject({
        expenseAmount: 1_181_000,
        householdAmount: 706_200,
        removedAmount: 0,
        settledAmount: 4_000,
      })
    })

    it('家事分を除いてある科目は、決め忘れの候補に出さない', () => {
      const { db, fyId } = setup()
      book(
        db,
        '2026-05-01',
        '電気代',
        ['debit', '水道光熱費', 9_000],
        ['credit', '普通預金', 9_000],
      )
      book(db, '2026-05-02', '電話代', ['debit', '通信費', 5_500], ['credit', '普通預金', 5_500])
      book(
        db,
        '2026-12-31',
        '家事分',
        ['debit', '事業主貸', 4_500],
        ['credit', '水道光熱費', 4_500],
      )
      expect(prorationSetup(db, fyId).candidates.map((c) => c.accountName)).toEqual(['通信費'])
    })
  })

  it('消費税と事業税は仕事だけの税金なので、租税公課の割合を掛けない。違うときは支払先の割合で決められる', () => {
    const { db, fyId } = setup()
    for (const [description, amount] of [
      ['自動車税', 34_500],
      ['2026年分の消費税（未払計上）', 115_800],
      ['シヨウヒゼイオヨビチホウシヨウヒゼイ', 93_500],
      ['個人事業税 第1期', 40_000],
    ] as const) {
      addExpense(db, fyId, '租税公課', amount, undefined, { description })
    }
    const id = upsertProrationSetting(db, {
      fiscalYearId: fyId,
      accountId: accId(db, '租税公課'),
      businessRatio: 30,
    })
    const setting = () => listProrationSettings(db, fyId)[0]
    expect(setting()).toMatchObject({ expenseAmount: 283_800, householdAmount: 24_150 })
    expect(setting().payees.map((p) => [p.amount, p.onlyBusiness, p.householdAmount])).toEqual([
      [115_800, true, 0],
      [93_500, true, 0],
      [40_000, true, 0],
      [34_500, false, 24_150],
    ])
    setPayeeRatio(db, fyId, id, { ...setting().payees[2], businessRatio: 50 })
    expect(setting().householdAmount).toBe(44_150)
  })

  it('按分の仕訳は、もとの経費の補助科目・部門・税区分ごとに分ける（部門別の損益と税抜の額が合う）', () => {
    const { db, fyId } = setup()
    const studio = createDepartment(db, '制作')
    const taxable = db.select().from(taxCategories).where(eq(taxCategories.code, 'PUR_10')).get()!
      .id
    const exempt = db
      .select()
      .from(taxCategories)
      .where(eq(taxCategories.code, 'NONTAX_PUR'))
      .get()!.id
    const line = (amount: number, departmentId: number | null, taxCategoryId: number) =>
      createManualEntry(db, {
        entryDate: '2026-04-01',
        description: '家賃',
        lines: [
          { side: 'debit', accountId: accId(db, '地代家賃'), departmentId, taxCategoryId, amount },
          { side: 'credit', accountId: accId(db, '普通預金'), amount },
        ],
      })
    line(330_000, studio, taxable)
    line(110_000, null, taxable)
    line(60_000, null, exempt)
    upsertProrationSetting(db, {
      fiscalYearId: fyId,
      accountId: accId(db, '地代家賃'),
      businessRatio: 40,
    })
    postProration(db, fyId)

    const [entry] = db
      .select()
      .from(journalEntries)
      .where(eq(journalEntries.source, 'proration'))
      .all()
    const credits = db
      .select()
      .from(journalLines)
      .where(and(eq(journalLines.entryId, entry.id), eq(journalLines.side, 'credit')))
      .all()
    expect(
      credits
        .map((l) => [l.amount, l.departmentId, l.taxCategoryId, l.taxAmount])
        .sort((a, b) => Number(b[0]) - Number(a[0])),
    ).toEqual([
      [198_000, studio, taxable, 18_000],
      [66_000, null, taxable, 6_000],
      [36_000, null, exempt, null],
    ])
    expect(prorationSetup(db, fyId).state).toMatchObject({
      amount: 300_000,
      bookedAmount: 300_000,
      upToDate: true,
    })
    // 経費に残る 200,000円のうち、課税仕入は 176,000円（消費税 16,000円）
    const rent = taxExcludedProfitAndLoss(db, fyId).expenses.rows.find(
      (r) => r.accountName === '地代家賃',
    )!
    expect(rent).toMatchObject({ gross: 200_000, tax: 16_000, net: 184_000 })
    const byDept = departmentProfitAndLoss(db, fyId)
    expect(byDept.expenses.rows.find((r) => r.accountName === '地代家賃')!.byDept).toEqual([
      132_000, 68_000,
    ])

    // 部門を付け替えると、額が同じでも入れ直しになる
    db.update(journalLines)
      .set({ departmentId: null })
      .where(eq(journalLines.departmentId, studio))
      .run()
    line(1, null, taxable)
    expect(prorationSetup(db, fyId).state.upToDate).toBe(false)
  })

  it('比率レンジ外は拒否', () => {
    const { db, fyId } = setup()
    expect(() =>
      upsertProrationSetting(db, {
        fiscalYearId: fyId,
        accountId: accId(db, '通信費'),
        businessRatio: 120,
      }),
    ).toThrow()
  })

  it('再起票が途中で失敗したら全体がロールバックされ、既存の起票が無傷で残る', () => {
    const { db, fyId } = setup()
    addExpense(db, fyId, '水道光熱費', 100000)
    addExpense(db, fyId, '通信費', 50000)
    upsertProrationSetting(db, {
      fiscalYearId: fyId,
      accountId: accId(db, '水道光熱費'),
      businessRatio: 60,
    })
    upsertProrationSetting(db, {
      fiscalYearId: fyId,
      accountId: accId(db, '通信費'),
      businessRatio: 60,
    })
    postProration(db, fyId)
    expect(
      db.select().from(journalEntries).where(eq(journalEntries.source, 'proration')).all(),
    ).toHaveLength(2)

    // 2件目（通信費）の起票で失敗させ、「既存削除済み・新規は一部だけ」の途中失敗を再現する。
    db.run(
      sql`CREATE TRIGGER fail_mid AFTER INSERT ON journal_entries WHEN NEW.description = '家事按分 通信費' BEGIN SELECT RAISE(ABORT, 'simulated failure'); END`,
    )
    expect(() => postProration(db, fyId)).toThrow()
    db.run(sql`DROP TRIGGER fail_mid`)

    // 洗い替えの削除ごとロールバックされ、起票済み2件が残る。
    expect(
      db.select().from(journalEntries).where(eq(journalEntries.source, 'proration')).all(),
    ).toHaveLength(2)
  })
})
