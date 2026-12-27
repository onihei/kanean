import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { eq } from 'drizzle-orm'
import { DbRouter, type DataDb } from '../../db/router.js'
import { seedDataPlane } from '../../db/data/seed.js'
import { accounts, fiscalYears, journalEntries } from '../../db/data/schema.js'
import { filingPrecheck } from '../../filing/service.js'
import { createFixedAsset } from '../../fixedAssets/register.js'
import { postDepreciation } from '../../fixedAssets/posting.js'
import { counterGuesser } from '../../journal/counterAccount.js'
import { createManualEntry } from '../../journal/manualEntry.js'
import {
  listProrationSettings,
  postProration,
  prorationSetup,
  upsertProrationSetting,
} from '../../proration/proration.js'
import { buildBlueReturnStatement } from '../../reports/blueReturnStatement.js'
import { postConsumptionAccrual } from '../consumptionTax.js'
import { upsertOpeningBalance } from '../openingBalances.js'
import { executeRollover, openNextFiscalYear } from '../rollover.js'
import { setClosingCheck } from '../checks.js'
import { closingStatus } from '../status.js'
import { postStock } from '../stock.js'
import { updateBusinessSettings } from '../../masters/businessSettings.js'
import { updateTaxProfile } from '../../taxreturn/profile.js'

let tmp: string
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kanean-closing-status-'))
  process.env.DATA_DIR = tmp
})
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }))

function setup(): { db: DataDb; fyId: number } {
  const db = new DbRouter().bookDb('u_closing_status')
  seedDataPlane(db)
  const fy = db
    .insert(fiscalYears)
    .values({ startDate: '2026-01-01', endDate: '2026-12-31', status: 'open', createdAt: 'x' })
    .returning()
    .all()[0]
  return { db, fyId: fy.id }
}

const accId = (db: DataDb, name: string): number =>
  db.select().from(accounts).where(eq(accounts.name, name)).all()[0].id

/** 借方・貸方1行ずつの確定した仕訳。 */
function book(
  db: DataDb,
  entryDate: string,
  debit: string,
  credit: string,
  amount: number,
): number {
  return createManualEntry(db, {
    entryDate,
    lines: [
      { side: 'debit', accountId: accId(db, debit), amount },
      { side: 'credit', accountId: accId(db, credit), amount },
    ],
  })
}

describe('決算の手順の状態', () => {
  it('何も無い年度は、どの決算の仕訳も要らない', () => {
    const { db, fyId } = setup()
    const s = closingStatus(db, fyId)
    expect(s.entries).toEqual({ confirmed: 0, drafts: 0, unbookedRows: 0, suspense: null })
    expect(s.balances).toEqual({ checked: 0, unbalanced: [] })
    expect(s.openItems).toEqual([])
    expect(s.depreciation).toEqual({
      count: 0,
      amount: 0,
      bookedAmount: null,
      upToDate: true,
      skipped: [],
      outside: { matched: { count: 0, amount: 0 }, others: [] },
      unregistered: 0,
      differing: [],
    })
    expect(s.proration).toEqual({ count: 0, amount: 0, bookedAmount: null, upToDate: true })
    expect(s.checks).toEqual([])
    expect(s.filing).toEqual({
      year: 2026,
      incomeTax: { due: '2027-03-15', filed: false, difference: null },
      consumption: { due: '2027-03-31', filed: false, difference: null },
    })
  })

  it('家事按分は、入れたあとで経費が増えると「合っていない」に戻る', () => {
    const { db, fyId } = setup()
    book(db, '2026-05-01', '通信費', '普通預金', 10_000)
    upsertProrationSetting(db, {
      fiscalYearId: fyId,
      accountId: accId(db, '通信費'),
      businessRatio: 60,
    })
    expect(closingStatus(db, fyId).proration).toEqual({
      count: 1,
      amount: 4_000,
      bookedAmount: null,
      upToDate: false,
    })
    postProration(db, fyId)
    expect(closingStatus(db, fyId).proration).toEqual({
      count: 1,
      amount: 4_000,
      bookedAmount: 4_000,
      upToDate: true,
    })
    // 按分の仕訳そのものは、按分のもとになる経費から除く。
    expect(listProrationSettings(db, fyId)[0]).toMatchObject({
      expenseAmount: 10_000,
      householdAmount: 4_000,
    })
    book(db, '2026-06-01', '通信費', '普通預金', 5_000)
    expect(closingStatus(db, fyId).proration).toEqual({
      count: 1,
      amount: 6_000,
      bookedAmount: 4_000,
      upToDate: false,
    })
    expect(filingPrecheck(db, fyId).issues.map((i) => i.code)).toContain('proration_outdated')
  })

  it('減価償却は、台帳を変えると「合っていない」に戻る', () => {
    const { db, fyId } = setup()
    const asset = (name: string, acquisitionCost: number) =>
      createFixedAsset(db, {
        name,
        accountId: accId(db, '工具器具備品'),
        acquisitionCost,
        acquiredDate: '2026-01-10',
        depreciationMethod: 'straight_line',
        usefulLife: 4,
      })
    asset('PC', 240_000)
    const before = closingStatus(db, fyId).depreciation
    expect(before).toMatchObject({ count: 1, amount: 60_000, bookedAmount: null, upToDate: false })
    postDepreciation(db, fyId)
    expect(closingStatus(db, fyId).depreciation).toMatchObject({
      bookedAmount: 60_000,
      upToDate: true,
    })
    asset('モニター', 120_000)
    expect(closingStatus(db, fyId).depreciation).toMatchObject({
      count: 2,
      amount: 90_000,
      bookedAmount: 60_000,
      upToDate: false,
    })
  })

  it('台帳に無い大きな購入を数え、申告前の点検でも知らせる', () => {
    const { db, fyId } = setup()
    book(db, '2026-05-01', '消耗品費', '普通預金', 180_000)
    book(db, '2026-05-02', '消耗品費', '普通預金', 99_999)
    expect(closingStatus(db, fyId).depreciation.unregistered).toBe(1)
    expect(
      filingPrecheck(db, fyId).issues.find((i) => i.code === 'asset_unregistered')?.message,
    ).toContain('大きな購入が1件')
  })

  it('期末に残っている売掛金・未払金を出し、未確定勘定は別に数える', () => {
    const { db, fyId } = setup()
    book(db, '2026-12-20', '売掛金', '売上高', 330_000)
    book(db, '2026-12-25', '外注工賃', '未払金', 55_000)
    book(db, '2026-12-28', '未確定勘定', '普通預金', 1_200)
    const s = closingStatus(db, fyId)
    expect(s.openItems.map(({ name, kind, balance }) => ({ name, kind, balance }))).toEqual([
      { name: '売掛金', kind: 'receivable', balance: 330_000 },
      { name: '未払金', kind: 'payable', balance: 55_000 },
    ])
    expect(s.entries.suspense).toEqual({ accountId: accId(db, '未確定勘定'), amount: 1_200 })
  })

  it('確かめた印は年度ごとに持ち、外せる', () => {
    const { db, fyId } = setup()
    setClosingCheck(db, fyId, 'stock', true)
    setClosingCheck(db, fyId, 'openItems', true)
    setClosingCheck(db, fyId, 'stock', true)
    expect(closingStatus(db, fyId).checks).toEqual(['openItems', 'stock'])
    setClosingCheck(db, fyId, 'openItems', false)
    expect(closingStatus(db, fyId).checks).toEqual(['stock'])
    expect(() => setClosingCheck(db, fyId, 'nope' as never, true)).toThrow()
  })
})

describe('前の会計ソフトで申告した年度', () => {
  it('家事按分は、割合を決めてあっても入れない。申告は済んだものとし、点検は帳簿のことだけにする', () => {
    const { db, fyId } = setup()
    book(db, '2026-05-10', '地代家賃', '現金', 100_000)
    upsertProrationSetting(db, {
      fiscalYearId: fyId,
      accountId: accId(db, '地代家賃'),
      businessRatio: 40,
    })
    expect(closingStatus(db, fyId).proration).toMatchObject({ count: 1, upToDate: false })
    expect(filingPrecheck(db, fyId).issues.map((i) => i.code)).toContain('proration_outdated')

    setClosingCheck(db, fyId, 'elsewhere', true)
    const s = closingStatus(db, fyId)
    expect(s.proration).toEqual({ count: 0, amount: 0, bookedAmount: null, upToDate: true })
    expect(s.filing.incomeTax).toMatchObject({ filed: true, difference: null })
    expect(() => postProration(db, fyId)).toThrow('前の会計ソフトで申告した年度です')
    book(db, '2026-05-11', '未確定勘定', '現金', 300)
    expect(filingPrecheck(db, fyId).issues.map((i) => i.code)).toEqual([
      'filed_elsewhere',
      'suspense_remaining',
      'balance_below_zero',
    ])
  })

  it('開始残高が要るのは、いちばん古い年度だけ。開業した年なら、無くてよい', () => {
    const { db, fyId } = setup()
    const opening = () => closingStatus(db, fyId).opening
    expect(opening()).toBe('missing')
    updateBusinessSettings(db, { openedOn: '2026-04-01' })
    expect(opening()).toBe('none')
    updateBusinessSettings(db, { openedOn: '2019-04-01' })
    expect(opening()).toBe('missing')
    // 開業日を入れなくても、始めた年だと印を付けられる
    setClosingCheck(db, fyId, 'noOpening', true)
    expect(opening()).toBe('none')
    upsertOpeningBalance(db, {
      fiscalYearId: fyId,
      accountId: accId(db, '現金'),
      side: 'debit',
      amount: 5_000,
    })
    expect(opening()).toBe('entered')
    expect(closingStatus(db, openNextFiscalYear(db).id).opening).toBe('carried')
  })
})

describe('棚卸', () => {
  const amounts = (db: DataDb, fyId: number) => {
    const { pl } = buildBlueReturnStatement(db, fyId)
    return JSON.stringify(pl)
  }

  it('期首の在庫を原価へ、数えた在庫を資産へ振り替え、入れ直すと置き換わる', () => {
    const { db, fyId } = setup()
    const goods = accId(db, '商品')
    upsertOpeningBalance(db, {
      fiscalYearId: fyId,
      accountId: goods,
      side: 'debit',
      amount: 50_000,
    })
    book(db, '2026-04-01', '仕入高', '普通預金', 200_000)
    expect(closingStatus(db, fyId).stock).toMatchObject({ purchases: 200_000, manual: false })
    expect(filingPrecheck(db, fyId).issues.map((i) => i.code)).toContain('stock_missing')

    postStock(db, fyId, [{ accountId: goods, amount: 70_000 }])
    postStock(db, fyId, [{ accountId: goods, amount: 80_000 }])
    const s = closingStatus(db, fyId).stock
    expect(s.items[0]).toEqual({ accountId: goods, name: '商品', opening: 50_000, closing: 80_000 })
    expect(
      db.select().from(journalEntries).where(eq(journalEntries.source, 'stock')).all(),
    ).toHaveLength(2)
    // 売上原価 = 期首 50,000 + 仕入 200,000 − 期末 80,000
    expect(amounts(db, fyId)).toContain('170000')
    expect(filingPrecheck(db, fyId).issues.map((i) => i.code)).not.toContain('stock_missing')
  })

  it('在庫が無くなった年は、0円でも期首の在庫を原価へ移す', () => {
    const { db, fyId } = setup()
    const goods = accId(db, '商品')
    upsertOpeningBalance(db, {
      fiscalYearId: fyId,
      accountId: goods,
      side: 'debit',
      amount: 50_000,
    })
    expect(postStock(db, fyId, [{ accountId: goods, amount: 0 }]).items[0]).toMatchObject({
      opening: 50_000,
      closing: 0,
    })
  })

  it('手で入れた棚卸の仕訳があれば、二重に入れない', () => {
    const { db, fyId } = setup()
    book(db, '2026-12-31', '商品', '期末商品棚卸高', 30_000)
    expect(closingStatus(db, fyId).stock.manual).toBe(true)
    expect(() => postStock(db, fyId, [{ accountId: accId(db, '商品'), amount: 30_000 }])).toThrow(
      '二重',
    )
  })
})

describe('消費税の未払計上', () => {
  it('計算した納付額を租税公課と未払消費税に入れ、取り消せる', () => {
    const { db, fyId } = setup()
    updateTaxProfile(db, fyId, { taxMethod: 'simplified', taxBusinessCategory: 5 })
    book(db, '2026-06-01', '普通預金', '売上高', 1_100_000)
    // 100万円の売上: 消費税10万円 × (1 − 50%) = 5万円
    expect(closingStatus(db, fyId).consumptionTax).toEqual({
      count: 1,
      amount: 50_000,
      bookedAmount: null,
      upToDate: false,
    })
    postConsumptionAccrual(db, fyId, true)
    expect(closingStatus(db, fyId).consumptionTax).toEqual({
      count: 1,
      amount: 50_000,
      bookedAmount: 50_000,
      upToDate: true,
    })
    // 売上が増えたら、入れ直しを促す。
    book(db, '2026-07-01', '普通預金', '売上高', 110_000)
    expect(filingPrecheck(db, fyId).issues.map((i) => i.code)).toContain(
      'consumption_accrual_outdated',
    )
    postConsumptionAccrual(db, fyId, false)
    expect(closingStatus(db, fyId).consumptionTax?.bookedAmount).toBeNull()
    expect(filingPrecheck(db, fyId).issues.map((i) => i.code)).not.toContain(
      'consumption_accrual_outdated',
    )
  })

  it('翌年の納付は、未払の精算として推測する（計上していなければ租税公課のまま）', () => {
    const { db, fyId } = setup()
    updateTaxProfile(db, fyId, { taxMethod: 'simplified', taxBusinessCategory: 5 })
    book(db, '2026-06-01', '普通預金', '売上高', 1_100_000)
    const payment = {
      description: 'シヨウヒゼイ',
      amount: 50_000,
      direction: 'out',
      txnDate: '2027-04-01',
    } as const
    const account = () => {
      const id = counterGuesser(db, 'bank_ufj', 'acc')(payment)?.accountId
      return db
        .select()
        .from(accounts)
        .all()
        .find((a) => a.id === id)?.name
    }
    openNextFiscalYear(db)
    expect(account()).toBe('租税公課')
    postConsumptionAccrual(db, fyId, true)
    executeRollover(db, fyId)
    expect(account()).toBe('未払消費税')
  })
})

describe('家事按分の設定の引き継ぎ', () => {
  it('次の年度を始めると、割合を写す', () => {
    const { db, fyId } = setup()
    upsertProrationSetting(db, {
      fiscalYearId: fyId,
      accountId: accId(db, '地代家賃'),
      businessRatio: 40,
    })
    const next = openNextFiscalYear(db)
    expect(listProrationSettings(db, next.id)).toMatchObject([
      { accountName: '地代家賃', businessRatio: 40, expenseAmount: 0 },
    ])
  })

  it('設定がまだ無い年度には、前の年の割合と、金額のある候補を出す', () => {
    const { db, fyId } = setup()
    const next = db
      .insert(fiscalYears)
      .values({ startDate: '2027-01-01', endDate: '2027-12-31', status: 'open', createdAt: 'x' })
      .returning()
      .all()[0]
    upsertProrationSetting(db, {
      fiscalYearId: fyId,
      accountId: accId(db, '地代家賃'),
      businessRatio: 40,
    })
    book(db, '2027-02-01', '水道光熱費', '普通預金', 8_000)
    const setupView = prorationSetup(db, next.id)
    expect(setupView.prior).toMatchObject([{ accountName: '地代家賃', businessRatio: 40 }])
    expect(setupView.candidates).toMatchObject([{ accountName: '水道光熱費', amount: 8_000 }])
  })

  it('経費でない科目と減価償却費には設定できない', () => {
    const { db, fyId } = setup()
    expect(() =>
      upsertProrationSetting(db, {
        fiscalYearId: fyId,
        accountId: accId(db, '普通預金'),
        businessRatio: 40,
      }),
    ).toThrow('経費の科目')
    expect(() =>
      upsertProrationSetting(db, {
        fiscalYearId: fyId,
        accountId: accId(db, '減価償却費'),
        businessRatio: 40,
      }),
    ).toThrow('固定資産')
  })
})
