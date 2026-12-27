import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { eq } from 'drizzle-orm'
import { yen } from '@kanean/shared'
import { DbRouter, type DataDb } from '../../db/router.js'
import { seedDataPlane } from '../../db/data/seed.js'
import {
  fiscalYears,
  journalEntries,
  journalLines,
  accounts,
  subAccounts,
  taxCategories,
} from '../../db/data/schema.js'
import { createFilingRecord } from '../../filing/records.js'
import { postDepreciation } from '../../fixedAssets/posting.js'
import { createFixedAsset } from '../../fixedAssets/register.js'
import { asset } from '../../fixedAssets/__tests__/book.js'
import { createManualEntry } from '../../journal/manualEntry.js'
import { postProration, upsertProrationSetting } from '../../proration/proration.js'
import { buildTaxForecast, TAX_FORECAST_DISCLAIMER } from '../forecast.js'
import { upsertTaxReturnInputs } from '../incomeTax.js'
import { updateTaxProfile } from '../profile.js'

let tmp: string
const USER = 'u_forecast'

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kanean-forecast-'))
  process.env.DATA_DIR = tmp
})
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }))

function accId(db: DataDb, name: string): number {
  return db.select().from(accounts).where(eq(accounts.name, name)).all()[0].id
}
function taxCode(db: DataDb, code: string): number {
  return db.select().from(taxCategories).where(eq(taxCategories.code, code)).all()[0].id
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

/** 借)普通預金 / 貸)売上高（税区分＋内税付き）の confirmed 売上仕訳。 */
function addSale(db: DataDb, fyId: number, gross: number, tax: number) {
  const e = db
    .insert(journalEntries)
    .values({
      fiscalYearId: fyId,
      entryDate: '2026-03-01',
      description: '売上',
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
      accountId: accId(db, '普通預金'),
      amount: gross,
    })
    .run()
  db.insert(journalLines)
    .values({
      entryId: e.id,
      lineNo: 2,
      side: 'credit',
      accountId: accId(db, '売上高'),
      amount: gross,
      taxCategoryId: taxCode(db, 'SALE_10'),
      taxAmount: tax,
    })
    .run()
}

/** 借)消耗品費 / 貸)普通預金 の confirmed 経費仕訳。 */
function addExpense(db: DataDb, fyId: number, amount: number) {
  const e = db
    .insert(journalEntries)
    .values({
      fiscalYearId: fyId,
      entryDate: '2026-03-15',
      description: '経費',
      source: 'manual',
      status: 'confirmed',
      createdAt: 'x',
      updatedAt: 'x',
    })
    .returning()
    .all()[0]
  db.insert(journalLines)
    .values({ entryId: e.id, lineNo: 1, side: 'debit', accountId: accId(db, '消耗品費'), amount })
    .run()
  db.insert(journalLines)
    .values({ entryId: e.id, lineNo: 2, side: 'credit', accountId: accId(db, '普通預金'), amount })
    .run()
}

/** 共通 fixture: 上半期に 税込売上330万（内税30万）・経費30万 → ㊸＝300万。 */
function setupHalfYear(): { db: DataDb; fyId: number } {
  const { db, fyId } = setup()
  addSale(db, fyId, 3_300_000, 300_000)
  addExpense(db, fyId, 300_000)
  return { db, fyId }
}

// 「今日」= 2026-06-15（ローカル暦月＝6月 → 経過6ヶ月）。TZ 非依存にするため成分指定で構築。
const JUNE_15 = new Date(2026, 5, 15)

describe('buildTaxForecast — 納税予測（年換算）', () => {
  it('(a) 6ヶ月経過: ㊸300万が600万に年換算され、税額チェーンが年額で再計算される', () => {
    const { db, fyId } = setupHalfYear()
    const r = buildTaxForecast(db, fyId, { now: JUNE_15 })

    expect(r.fiscalYearId).toBe(fyId)
    expect(r).toMatchObject({ elapsedMonths: 6, lastMonth: 3 })
    // 実績: ㊸ 300万 − 青色控除55万 = ㊺ 245万。売上（収入金額）は税込330万。
    expect(r.actual.businessIncome).toBe(2_450_000)
    expect(r.actual.sales).toBe(3_300_000)

    // 年換算: ㊸ 600万 → 青色控除55万（定額のまま）→ ㊺ 545万。
    expect(r.projected.businessIncome).toBe(5_450_000)
    // 課税所得 = floor1000(5,450,000 − 基礎控除670,000) = 4,780,000（令和8年分・489万超655万以下）。
    expect(r.projected.taxableIncome).toBe(4_780_000)
    // 所得税 528,500（20%区分）＋復興税 floor(528,500×0.021)=11,098 = 539,598。
    expect(r.projected.incomeTax).toBe(539_598)
    // 住民税概算 = (5,450,000 − 住民税の基礎控除430,000)×10% + 5,000 = 507,000。
    expect(r.projected.residentTax).toBe(507_000)
    // 個人事業税概算 = (6,000,000 − 2,900,000)×5% = 155,000（課税標準は青色控除前㊸）。
    expect(r.projected.businessTax).toBe(155_000)
    // 消費税: 税抜300万を年換算600万 → 第5種 簡易課税で 国税234,000＋地方66,000 = 300,000。
    expect(r.projected.consumptionTax).toBe(300_000)
    expect(r.projected.totalTax).toBe(539_598 + 507_000 + 155_000 + 300_000) // 1,501,598
    // ふるさと納税の目安 = 502,000×20% ÷ (90%−20%×1.021) + 2,000 = 146,294 → 千円未満切捨て。
    expect(r.projected.donationLimit).toBe(146_000)

    expect(r.whatIf).toBeUndefined()
    expect(r.disclaimer).toBe(TAX_FORECAST_DISCLAIMER)
    expect(r.disclaimer).toContain('参考の数字')
  })

  it('(a) 12ヶ月経過（年度末以降）は年換算が恒等＝実績と一致する', () => {
    const { db, fyId } = setupHalfYear()
    const r = buildTaxForecast(db, fyId, { now: new Date(2027, 1, 1) }) // 年度超過 → 12 にクランプ
    expect(r.elapsedMonths).toBe(12)
    expect(r.projected.businessIncome).toBe(r.actual.businessIncome)
  })

  it('固定資産を売った代金は1回きりなので、年換算せずに消費税へ足す', () => {
    const { db, fyId } = setupHalfYear()
    // 借)普通預金 / 貸)事業主借 1,100,000（簡易課税の第4種）。
    createManualEntry(db, {
      fiscalYearId: fyId,
      entryDate: '2026-04-01',
      description: '社用車の売却代金',
      lines: [
        { side: 'debit', accountId: accId(db, '普通預金'), amount: 1_100_000 },
        {
          side: 'credit',
          accountId: accId(db, '事業主借'),
          amount: 1_100_000,
          taxCategoryId: taxCode(db, 'SALE_10_C4'),
        },
      ],
    })
    const r = buildTaxForecast(db, fyId, { now: JUNE_15 })
    // 第5種 6,000,000（年換算後）と第4種 1,000,000（そのまま）。
    // 国税 78,000×6=468,000 と 78,000。控除は 468,000×50% + 78,000×60% = 280,800 → 差引 265,200。
    // 地方 265,200×22/78 = 74,800。合計 340,000。年換算してしまうと 380,000 になる。
    expect(r.projected.consumptionTax).toBe(340_000)
    expect(r.projected.businessIncome).toBe(5_450_000) // 譲渡所得なので、事業の所得は変わらない
  })

  it('(b) extraExpense で所得系の税額が下がり delta が負になる（消費税は不変）', () => {
    const { db, fyId } = setupHalfYear()
    const r = buildTaxForecast(db, fyId, { now: JUNE_15, extraExpense: yen(1_000_000) })

    // 基準（projected）は what-if の影響を受けない。
    expect(r.projected.totalTax).toBe(1_501_598)

    const w = r.whatIf!
    expect(w.extraExpense).toBe(1_000_000)
    expect(w.extraDeduction).toBe(0)
    // ㊸ 600万 − 100万 = 500万 → ㊺ 445万 → 基礎控除は104万円に上がり、課税所得 341万。
    expect(w.businessIncome).toBe(4_450_000)
    expect(w.taxableIncome).toBe(3_410_000)
    // 所得税 254,500 ＋ 復興税 5,344 = 259,844。
    expect(w.incomeTax).toBe(259_844)
    expect(w.residentTax).toBe(407_000) // (4,450,000 − 430,000)×10% + 5,000
    expect(w.businessTax).toBe(105_000) // (5,000,000 − 2,900,000)×5%
    expect(w.consumptionTax).toBe(300_000) // 簡易課税は売上のみ依存＝経費追加で不変
    expect(w.totalTax).toBe(259_844 + 407_000 + 105_000 + 300_000) // 1,071,844
    expect(w.delta).toBe(1_071_844 - 1_501_598) // −429,754
    expect(w.delta).toBeLessThan(0)
  })

  it('(b) extraDeduction は所得控除にのみ効く（事業税・消費税は不変）', () => {
    const { db, fyId } = setupHalfYear()
    const r = buildTaxForecast(db, fyId, { now: JUNE_15, extraDeduction: yen(500_000) })

    const w = r.whatIf!
    expect(w.extraExpense).toBe(0)
    expect(w.extraDeduction).toBe(500_000)
    expect(w.businessIncome).toBe(5_450_000) // ㊺ は変わらない
    expect(w.taxableIncome).toBe(4_280_000) // floor1000(5,450,000 − 670,000 − 500,000)
    expect(w.incomeTax).toBe(437_498) // 428,500 + floor(428,500×0.021)=8,998
    expect(w.residentTax).toBe(457_000) // (5,450,000 − 430,000 − 500,000)×10% + 5,000
    expect(w.businessTax).toBe(155_000) // 所得控除は事業税の課税標準に影響しない
    expect(w.consumptionTax).toBe(300_000)
    expect(w.delta).toBe(437_498 + 457_000 + 155_000 + 300_000 - 1_501_598) // −152,100
    expect(w.delta).toBeLessThan(0)
  })

  it('(c) 存在しない会計年度は throw（HTTP 層が 400 に変換する契約）', () => {
    const db = new DbRouter().bookDb(USER)
    seedDataPlane(db)
    expect(() => buildTaxForecast(db, 999)).toThrow(/会計年度/)
  })

  it('決算の仕訳は年に1回なので年換算せず、まだ入れていなくても台帳と割合から見込む', () => {
    const { db, fyId } = setupHalfYear()
    // 1,000,000円・5年・1月取得 → 今年の償却 200,000。
    createFixedAsset(db, asset(db, { acquisitionCost: 1_000_000, acquiredDate: '2026-01-10' }))
    // 消耗品費 300,000 の 60% が家事分。残り半年も同じなら 1年で 360,000。
    upsertProrationSetting(db, {
      fiscalYearId: fyId,
      accountId: accId(db, '消耗品費'),
      subAccountId: null,
      businessRatio: 40,
    })
    const planned = buildTaxForecast(db, fyId, { now: JUNE_15 })
    expect(planned.assumed).toEqual(['depreciation', 'proration'])
    // ㊸ = 600万 − 200,000 ＋ 360,000
    expect(planned.projected.businessIncome).toBe(6_160_000 - 550_000)

    // 入れた後も、見込みは変わらない（12/6 倍しない）。
    postDepreciation(db, fyId)
    postProration(db, fyId)
    const booked = buildTaxForecast(db, fyId, { now: JUNE_15 })
    expect(booked.assumed).toEqual([])
    expect(booked.projected).toEqual(planned.projected)
  })

  it('申告で納める額は、源泉徴収と予定納税を引いて、申告書と同じ端数にする。予定納税の予告も出す', () => {
    const { db, fyId } = setupHalfYear()
    const entry = (description: string, sub: string, amount: number) =>
      createManualEntry(db, {
        fiscalYearId: fyId,
        entryDate: '2026-05-10',
        description,
        lines: [
          {
            side: 'debit',
            accountId: accId(db, '事業主貸'),
            subAccountId: db.select().from(subAccounts).where(eq(subAccounts.name, sub)).all()[0]
              .id,
            amount,
          },
          { side: 'credit', accountId: accId(db, '普通預金'), amount },
        ],
      })
    entry('報酬から引かれた所得税', '源泉所得税', 51_050)
    const r = buildTaxForecast(db, fyId, { now: JUNE_15 })
    // 年 539,598。源泉徴収は半年 51,050 → 1年 102,100。差引 437,498 → 437,400。
    expect(r.projected.incomeTax).toBe(539_598)
    expect(r.prepaid).toBe(102_100)
    expect(r.atFiling).toEqual({
      incomeTax: { amount: 437_400, due: '2027-03-15', filed: false },
      consumption: { amount: 300_000, due: '2027-03-31', filed: false },
    })
    // 提出の記録を付けた税金は、これから納める分に数えない。
    createFilingRecord(db, fyId, {
      taxKind: 'income_tax',
      method: 'corner_etax',
      submittedOn: '2027-03-01',
    })
    expect(buildTaxForecast(db, fyId, { now: new Date(2027, 2, 2) }).atFiling).toMatchObject({
      incomeTax: { filed: true },
      consumption: { filed: false },
    })
    // 437,498 ÷ 3 = 145,832 → 145,800 を2回
    expect(r.nextYearPrepayment).toBe(145_800)
  })

  it('白色申告の事業専従者控除は、所得税と個人事業税の両方から引く。青色申告の年は引かない', () => {
    const { db, fyId } = setupHalfYear()
    updateTaxProfile(db, fyId, { filingType: 'white' })
    const alone = buildTaxForecast(db, fyId, { now: JUNE_15 }).projected
    // 1年で600万。配偶者は 86万円まで（600万 ÷ 2人 ＝ 300万 より小さい）。
    upsertTaxReturnInputs(db, fyId, { familyWorkers: { spouse: true, others: 0 } })
    const withFamily = buildTaxForecast(db, fyId, { now: JUNE_15 }).projected
    expect(alone.businessIncome).toBe(6_000_000)
    expect(withFamily.businessIncome).toBe(5_140_000)
    // 個人事業税は 5%: (600万 − 290万) × 5% ＝ 155,000 → (514万 − 290万) × 5% ＝ 112,000
    expect([alone.businessTax, withFamily.businessTax]).toEqual([155_000, 112_000])

    updateTaxProfile(db, fyId, { filingType: 'blue' })
    expect(buildTaxForecast(db, fyId, { now: JUNE_15 }).projected.businessTax).toBe(155_000)
  })

  it('消費税を計算しない年は、税額の横に短い理由を書く', () => {
    const { db, fyId } = setupHalfYear()
    const noteOf = () => buildTaxForecast(db, fyId, { now: JUNE_15 }).consumptionNote
    updateTaxProfile(db, fyId, { taxMethod: 'simplified' })
    expect(noteOf()).toBeNull()
    updateTaxProfile(db, fyId, { taxMethod: 'exempt' })
    expect(noteOf()).toBe('納めません（免税）')
    updateTaxProfile(db, fyId, { taxMethod: 'general' })
    expect(noteOf()).toBe('計算できません（一般課税）')
  })

  it('仕訳が無い年度は全額0の予測（免責は付く）', () => {
    const { db, fyId } = setup()
    const r = buildTaxForecast(db, fyId, { now: JUNE_15 })
    expect(r.actual.businessIncome).toBe(0)
    expect(r.projected.totalTax).toBe(0)
    expect(r.disclaimer).toContain('税理士')
  })
})
