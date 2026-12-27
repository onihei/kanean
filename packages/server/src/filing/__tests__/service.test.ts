import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { eq } from 'drizzle-orm'
import { Hono } from 'hono'
import { yen } from '@kanean/shared'
import { setClosingCheck } from '../../closing/checks.js'
import { DbRouter, type DataDb } from '../../db/router.js'
import { seedDataPlane } from '../../db/data/seed.js'
import { accounts, fiscalYears, journalEntries, taxCategories } from '../../db/data/schema.js'
import { bulkEdit } from '../../journal/bulkEdit.js'
import { createManualEntry } from '../../journal/manualEntry.js'
import { updateBusinessSettings } from '../../masters/businessSettings.js'
import { createCounterparty } from '../../masters/counterparties.js'
import { getOrCreateCounterpartySubAccount } from '../../masters/subAccounts.js'
import { createFixedAsset } from '../../fixedAssets/register.js'
import { postDepreciation } from '../../fixedAssets/posting.js'
import type { BookVariables } from '../../books/middleware.js'
import { apiErrorHandler } from '../../http/errors.js'
import { filingRoutes } from '../../http/routes/filing.js'
import { filingPrecheck, buildFilingSheet } from '../service.js'
import {
  addFilingAttachment,
  createFilingRecord,
  deleteFilingRecord,
  listFilingRecords,
} from '../records.js'
import { attachmentDir } from '../../config.js'
import { upsertTaxReturnInputs } from '../../taxreturn/incomeTax.js'
import { saveConsumptionInputs } from '../../taxreturn/consumptionTax.js'
import { updateTaxProfile } from '../../taxreturn/profile.js'
import { recordWithheldSale } from '../../taxreturn/withheldSale.js'

/**
 * filing spec のサービス/ルート検証。
 * precheck は「提出可能」を語彙に持たない・入力指示書は空帳簿でも組める・
 * 完了記録は複数持てて添付ごと削除できる、を固定する。
 */

// attachments のパスガード（assertValidBookId）を通る ULID 形式。
const BOOK = '01ARZ3NDEKTSV4RRFFQ69G5FAV'

let tmp: string
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kanean-filing-'))
  process.env.DATA_DIR = tmp
})
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }))

function setup(withYear = true): { app: Hono<{ Variables: BookVariables }>; db: DataDb } {
  const router = new DbRouter()
  const db = router.bookDb(BOOK)
  seedDataPlane(db)
  if (withYear) {
    db.insert(fiscalYears)
      .values({
        startDate: '2026-01-01',
        endDate: '2026-12-31',
        status: 'open',
        createdAt: '2026-01-01T00:00:00Z',
      })
      .run()
  }
  const app = new Hono<{ Variables: BookVariables }>()
  app.onError(apiErrorHandler)
  app.use('*', (c, next) => {
    c.set('bookId', BOOK)
    return next()
  })
  app.route('/api', filingRoutes(router))
  return { app, db }
}

const fyIdOf = (db: DataDb): number => db.select().from(fiscalYears).all()[0].id

describe('filingPrecheck', () => {
  it('空帳簿では blocking が無く、所得控除未入力の warning を返す', () => {
    const { db } = setup()
    const pre = filingPrecheck(db, fyIdOf(db))
    expect(pre.year).toBe(2026)
    expect(pre.issues.filter((i) => i.level === 'blocking')).toEqual([])
    expect(pre.issues.map((i) => i.code)).toContain('deduction_inputs_missing')
    expect(pre.draftCount).toBe(0)
  })

  it('源泉所得税に入っていない源泉徴収と、年が終わっても入金を待っている売上の源泉徴収を知らせる', () => {
    const { db } = setup()
    const id = (name: string) =>
      db.select().from(accounts).where(eq(accounts.name, name)).all()[0].id
    const counterpartyId = createCounterparty(db, { name: '株式会社ソラノワ' })
    const code = (name: string) =>
      filingPrecheck(db, fyIdOf(db)).issues.find((i) => i.code === name)
    // 事業主貸のままにした源泉徴収。
    createManualEntry(db, {
      entryDate: '2026-04-30',
      lines: [
        { side: 'debit', accountId: id('普通預金'), amount: 29_937 },
        { side: 'debit', accountId: id('事業主貸'), amount: 3_063 },
        { side: 'credit', accountId: id('売上高'), amount: 33_000, counterpartyId },
      ],
    })
    expect(code('withholding_unmarked')).toMatchObject({
      level: 'warning',
      screen: 'incometax',
      message: expect.stringContaining('3,063円'),
    })

    // 毎月引かれて入金される相手の、入金がまだの売上。
    recordWithheldSale(db, {
      entryDate: '2026-11-25',
      saleDate: '2026-10-31',
      counterpartyId,
      gross: 165_000,
      withholding: 15_315,
    })
    const due = {
      accountId: id('売掛金'),
      subAccountId: getOrCreateCounterpartySubAccount(db, id('売掛金'), counterpartyId),
      counterpartyId,
    }
    createManualEntry(db, {
      entryDate: '2026-12-31',
      lines: [
        { side: 'debit', ...due, amount: 165_000 },
        { side: 'credit', accountId: id('売上高'), amount: 165_000, counterpartyId },
      ],
    })
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 11, 31) })
    expect(code('withholding_to_come')).toBeUndefined()
    vi.setSystemTime(new Date(2027, 0, 5))
    expect(code('withholding_to_come')).toMatchObject({
      level: 'warning',
      screen: 'incometax',
      message: expect.stringContaining('15,315円'),
    })
    vi.useRealTimers()
  })

  it('提出可能の宣言を持たない（判定はメッセージにも真偽値にも現れない）', () => {
    const { db } = setup()
    const pre = filingPrecheck(db, fyIdOf(db))
    // 判定フィールドは issues / draftCount のみ（ready / submittable のような宣言を持たない）
    expect(Object.keys(pre).sort()).toEqual([
      'disclaimer',
      'draftCount',
      'fiscalYearId',
      'issues',
      'year',
    ])
    expect(JSON.stringify(pre.issues)).not.toContain('提出可能')
    expect(pre.disclaimer).toContain('そのまま出せるとは限りません')
    expect(pre.disclaimer).toContain('税理士')
  })

  it('赤字を翌年へ繰り越せる年は、税金が0円でも申告が要ることを知らせる', () => {
    const { db } = setup()
    const fyId = fyIdOf(db)
    const codes = () => filingPrecheck(db, fyId).issues.map((i) => i.code)
    expect(codes()).not.toContain('loss_to_carry')

    upsertTaxReturnInputs(db, fyId, { carriedLosses: { 2025: 1_234_567 } })
    const issue = filingPrecheck(db, fyId).issues.find((i) => i.code === 'loss_to_carry')
    expect(issue).toMatchObject({ level: 'warning', screen: 'incometax' })
    expect(issue?.message).toContain('1,234,567円')
  })

  it('計算に入れていない所得があると答えた年は、作成コーナーで足すことを知らせる', () => {
    const { db } = setup()
    const fyId = fyIdOf(db)
    upsertTaxReturnInputs(db, fyId, { otherIncome: true })
    expect(
      filingPrecheck(db, fyId).issues.find((i) => i.code === 'other_income')?.message,
    ).toContain('作成コーナー')
    expect(buildFilingSheet(db, fyId).checksum.incomeTaxPartial).toBe(true)
  })

  it('帳簿に保険料や寄附の支払いがあるのに、控除に入れていなければ知らせる', () => {
    const { db } = setup()
    const fyId = fyIdOf(db)
    const drawings = db.select().from(accounts).where(eq(accounts.name, '事業主貸')).get()!
    const bank = db.select().from(accounts).where(eq(accounts.name, '普通預金')).get()!
    createManualEntry(db, {
      entryDate: '2026-05-10',
      description: '生命保険料 架空生命',
      lines: [
        { side: 'debit', accountId: drawings.id, amount: 60_000 },
        { side: 'credit', accountId: bank.id, amount: 60_000 },
      ],
    })
    const issue = () =>
      filingPrecheck(db, fyId).issues.find((i) => i.code === 'deduction_unclaimed')
    expect(issue()?.message).toContain('60,000円')
    upsertTaxReturnInputs(db, fyId, {
      worksheet: {
        lifeInsurance: {
          newGeneral: 60_000,
          oldGeneral: 0,
          newPension: 0,
          oldPension: 0,
          medicalCare: 0,
          hasChildUnder23: false,
        },
      },
    })
    expect(issue()).toBeUndefined()
  })

  it('draft 仕訳があれば件数付き warning になる', () => {
    const { db } = setup()
    const fyId = fyIdOf(db)
    db.insert(journalEntries)
      .values({
        fiscalYearId: fyId,
        entryDate: '2026-02-01',
        description: 'd',
        source: 'import',
        status: 'draft',
        createdAt: 'x',
        updatedAt: 'x',
      })
      .run()
    const pre = filingPrecheck(db, fyId)
    expect(pre.draftCount).toBe(1)
    const issue = pre.issues.find((i) => i.code === 'drafts_pending')
    expect(issue?.level).toBe('warning')
    expect(issue?.message).toContain('1件')
    expect(issue?.screen).toBe('services')
  })
})

describe('提出の前に、払い過ぎや入れ過ぎに気づけること', () => {
  const post = (db: DataDb, debit: string, credit: string, amount: number) => {
    const account = (name: string) =>
      db.select().from(accounts).where(eq(accounts.name, name)).get()!.id
    const sale = db.select().from(taxCategories).where(eq(taxCategories.code, 'SALE_10')).get()!.id
    createManualEntry(db, {
      entryDate: '2026-05-25',
      lines: [
        { side: 'debit', accountId: account(debit), amount },
        {
          side: 'credit',
          accountId: account(credit),
          amount,
          ...(credit === '売上高' && { taxCategoryId: sale }),
        },
      ],
    })
  }

  it('源泉徴収された売上に取引先が無ければ、金額と一緒に知らせる', () => {
    const { db } = setup()
    const fyId = fyIdOf(db)
    const found = () => filingPrecheck(db, fyId).issues.find((i) => i.code === 'payer_missing')
    const { saleEntryId, entryId } = recordWithheldSale(db, {
      entryDate: '2026-05-25',
      gross: 110_000,
    })
    expect(found()).toMatchObject({ level: 'warning', screen: 'incometax' })
    expect(found()?.message).toContain('110,000円')

    const payer = createCounterparty(db, { name: '株式会社あおぞら' })
    bulkEdit(db, { ids: [saleEntryId ?? entryId], counterpartyId: payer })
    expect(found()).toBeUndefined()
  })

  it('専従者給与と配偶者控除が両方あれば、別の人だと確かめるまで知らせる', () => {
    const { db } = setup()
    const fyId = fyIdOf(db)
    post(db, '普通預金', '売上高', 8_000_000)
    post(db, '専従者給与', '普通預金', 960_000)
    const found = () => filingPrecheck(db, fyId).issues.find((i) => i.code === 'family_double')
    expect(found()).toBeUndefined()
    upsertTaxReturnInputs(db, fyId, { worksheet: { spouse: { income: 0, elderly: false } } })
    expect(found()).toMatchObject({ level: 'warning', screen: 'incometax' })
    expect(found()?.message).toContain('同じ人なら')
    setClosingCheck(db, fyId, 'family', true)
    expect(found()).toBeUndefined()
  })

  it('白色申告で、専従者にした配偶者の控除も入っていれば、確かめた印があっても知らせる', () => {
    const { db } = setup()
    const fyId = fyIdOf(db)
    updateTaxProfile(db, fyId, { filingType: 'white' })
    post(db, '普通預金', '売上高', 8_000_000)
    upsertTaxReturnInputs(db, fyId, {
      familyWorkers: { spouse: true, others: 0 },
      worksheet: { spouse: { income: 0, elderly: false } },
    })
    setClosingCheck(db, fyId, 'family', true)
    expect(
      filingPrecheck(db, fyId).issues.find((i) => i.code === 'family_double')?.message,
    ).toContain('控除を外してください')
  })

  it('もう一方の計算のしかたのほうが消費税が少なければ、差額と一緒に知らせる', () => {
    const { db } = setup()
    const fyId = fyIdOf(db)
    updateTaxProfile(db, fyId, { taxMethod: 'simplified', taxBusinessCategory: 5 })
    post(db, '普通預金', '売上高', 5_500_000)
    saveConsumptionInputs(db, fyId, { basePeriodSales: yen(4_000_000) })
    const found = () =>
      filingPrecheck(db, fyId).issues.find((i) => i.code === 'tax_method_cheaper')?.message
    expect(found()).toBe(
      '消費税は、2割特例なら100,000円で、いまの簡易課税の計算より150,000円少なくなります',
    )
    saveConsumptionInputs(db, fyId, { specialRelief: true })
    expect(found()).toBeUndefined()
  })
})

describe('飲食料品の税率が 1% になったあとの、軽減 8% の売上', () => {
  it('直し忘れかもしれない売上を、件数と金額で知らせる', () => {
    const { db } = setup(false)
    const fyId = db
      .insert(fiscalYears)
      .values({ startDate: '2027-01-01', endDate: '2027-12-31', status: 'open', createdAt: 'x' })
      .returning()
      .all()[0].id
    updateTaxProfile(db, fyId, { taxMethod: 'simplified', taxBusinessCategory: 2 })
    const account = (name: string) =>
      db
        .select()
        .from(accounts)
        .all()
        .find((a) => a.name === name)!.id
    const reduced = db
      .select()
      .from(taxCategories)
      .all()
      .find((c) => c.code === 'SALE_8')!.id
    const sell = (entryDate: string) =>
      createManualEntry(db, {
        fiscalYearId: fyId,
        entryDate,
        lines: [
          { side: 'debit', accountId: account('現金'), amount: 10_800 },
          { side: 'credit', accountId: account('売上高'), amount: 10_800, taxCategoryId: reduced },
        ],
      })
    const found = () =>
      filingPrecheck(db, fyId).issues.find((i) => i.code === 'food_rate_unchanged')?.message
    sell('2027-03-31')
    expect(found()).toBeUndefined()
    sell('2027-04-01')
    expect(found()).toContain('1件（10,800円）')
  })
})

describe('白色申告', () => {
  it('専従者給与は経費にできないので、その科目の元帳と一緒に知らせる', () => {
    const { db } = setup()
    const fyId = fyIdOf(db)
    const account = (name: string) =>
      db
        .select()
        .from(accounts)
        .all()
        .find((a) => a.name === name)!.id
    createManualEntry(db, {
      fiscalYearId: fyId,
      entryDate: '2026-05-25',
      lines: [
        { side: 'debit', accountId: account('専従者給与'), amount: 80_000 },
        { side: 'credit', accountId: account('事業主借'), amount: 80_000 },
      ],
    })
    const found = () => filingPrecheck(db, fyId).issues.find((i) => i.code === 'white_family_wages')
    expect(found()).toBeUndefined()
    updateTaxProfile(db, fyId, { filingType: 'white' })
    expect(found()).toMatchObject({
      level: 'warning',
      ledger: { accountId: account('専従者給与'), subAccountId: null },
    })
    expect(found()?.message).toContain('80,000円')
  })

  it('少額減価償却資産の特例も青色申告だけなので、今年使っていれば知らせる', () => {
    const { db } = setup()
    const fyId = fyIdOf(db)
    const accountId = db
      .select()
      .from(accounts)
      .all()
      .find((a) => a.name === '工具器具備品')!.id
    createFixedAsset(db, {
      name: '複合機',
      accountId,
      acquisitionCost: 214_500,
      usefulLife: 5,
      acquiredDate: '2026-10-01',
      depreciationMethod: 'minor_special',
    })
    const found = () =>
      filingPrecheck(db, fyId).issues.find((i) => i.code === 'white_minor_special')
    expect(found()).toBeUndefined()
    updateTaxProfile(db, fyId, { filingType: 'white' })
    expect(found()).toMatchObject({ level: 'warning', screen: 'assets' })
  })

  it('入力指示書は、収支内訳書の画面で組む', () => {
    const { db } = setup()
    updateTaxProfile(db, fyIdOf(db), { filingType: 'white' })
    const { groups } = buildFilingSheet(db, fyIdOf(db))
    expect(groups.find((g) => g.id === 'statement/pl')?.screen).toBe(
      '収支内訳書（一般用・営業等）の入力',
    )
    expect(groups.some((g) => g.id === 'statement/balance')).toBe(false)
  })

  it('雑収入と家事消費は、売上先の行にも、軽減税率の売上にも数えない', () => {
    const { db } = setup()
    const fyId = fyIdOf(db)
    const account = (name: string) =>
      db.select().from(accounts).where(eq(accounts.name, name)).get()!.id
    const reduced = db.select().from(taxCategories).where(eq(taxCategories.code, 'SALE_8')).get()!
      .id
    const aoi = createCounterparty(db, { name: '株式会社あおい' })
    const ads = createCounterparty(db, { name: 'アフィリエイト社' })
    const sell = (
      name: string,
      amount: number,
      counterpartyId: number | null,
      taxCategoryId?: number,
    ) =>
      createManualEntry(db, {
        fiscalYearId: fyId,
        entryDate: '2026-05-25',
        lines: [
          { side: 'debit', accountId: account('普通預金'), amount },
          { side: 'credit', accountId: account(name), amount, counterpartyId, taxCategoryId },
        ],
      })
    sell('売上高', 1_000_000, aoi)
    sell('雑収入', 50_000, ads)
    sell('雑収入', 20_000, aoi)
    sell('家事消費等', 5_400, null, reduced)
    updateTaxProfile(db, fyId, { filingType: 'white' })
    const items = buildFilingSheet(db, fyId).groups.find((g) => g.id === 'statement/sales')!.items
    expect(items.filter((i) => i.amount !== null).map((i) => [i.field, i.amount])).toEqual([
      ['株式会社あおい 売上（収入）金額', 1_000_000],
      ['売上（収入）金額の合計', 1_000_000],
      ['売上（収入）金額の合計のうち軽減税率対象', 0],
      ['家事消費', 5_400],
      ['その他の収入', 70_000],
    ])
  })

  it('青色だった前の年の貸倒引当金を戻した年は、第一表の収入金額にも、収支内訳書の収入金額の合計を使う', () => {
    const { db } = setup()
    const fyId = fyIdOf(db)
    const account = (name: string) =>
      db.select().from(accounts).where(eq(accounts.name, name)).get()!.id
    for (const [debit, credit, amount] of [
      ['普通預金', '売上高', 3_000_000],
      ['貸倒引当金', '貸倒引当金戻入', 110_000],
    ] as const) {
      createManualEntry(db, {
        fiscalYearId: fyId,
        entryDate: '2026-05-25',
        lines: [
          { side: 'debit', accountId: account(debit), amount },
          { side: 'credit', accountId: account(credit), amount },
        ],
      })
    }
    const revenues = () => {
      const { groups } = buildFilingSheet(db, fyId)
      const amount = (id: string, field: string) =>
        groups.find((g) => g.id === id)!.items.find((i) => i.field === field)!.amount
      return [
        amount('statement/pl', '④ 収入金額の合計'),
        amount('income_tax/handover', '営業等の収入金額'),
        amount('income_tax/business', '収入金額'),
      ]
    }
    updateTaxProfile(db, fyId, { filingType: 'white' })
    expect(revenues()).toEqual([3_110_000, 3_110_000, 3_110_000])
  })
})

describe('buildFilingSheet', () => {
  it('空帳簿でも、決算書・所得税・消費税の順に組め、検算は 0 になる', () => {
    const { db } = setup()
    const sheet = buildFilingSheet(db, fyIdOf(db))
    expect(sheet.year).toBe(2026)
    expect([...new Set(sheet.groups.map((g) => g.part))]).toEqual([
      'statement',
      'income_tax',
      'consumption',
    ])
    expect(sheet.groups.every((g) => g.items.length > 0)).toBe(true)
    expect(sheet.consumptionApplicable).toBe(true) // 既定は簡易課税
    expect(sheet.checksum.incomeTaxPayable).toBe(0)
    expect(sheet.checksum.consumptionTotal).toBe(0)
  })

  it('帳簿の売上・資産・事業者の情報が、それぞれの画面に入る', () => {
    const { db } = setup()
    const fyId = fyIdOf(db)
    updateTaxProfile(db, fyId, { taxMethod: 'simplified', taxBusinessCategory: 5 })
    updateBusinessSettings(db, { ownerName: '青葉 みのり', invoiceRegNo: 'T1234567890123' })
    const account = (name: string) =>
      db
        .select()
        .from(accounts)
        .all()
        .find((a) => a.name === name)!.id
    const taxed = (code: string) =>
      db
        .select()
        .from(taxCategories)
        .all()
        .find((c) => c.code === code)!.id
    createManualEntry(db, {
      fiscalYearId: fyId,
      entryDate: '2026-06-01',
      lines: [
        { side: 'debit', accountId: account('普通預金'), amount: 1_100_000 },
        {
          side: 'credit',
          accountId: account('売上高'),
          amount: 1_100_000,
          taxCategoryId: taxed('SALE_10'),
        },
      ],
    })
    const asset = createFixedAsset(db, {
      name: 'ノートPC',
      accountId: account('工具器具備品'),
      acquisitionCost: 480_000,
      usefulLife: 4,
      acquiredDate: '2026-04-10',
      depreciationMethod: 'straight_line',
    })
    postDepreciation(db, fyId)

    const sheet = buildFilingSheet(db, fyId)
    const item = (group: string, field: string) =>
      sheet.groups.find((g) => g.id === group)?.items.find((i) => i.field === field)
    expect(item('statement/sales', '6月 売上（収入）金額')?.amount).toBe(1_100_000)
    expect(item(`statement/asset/${asset}`, '減価償却資産の細目')?.value).toBe('工具、器具及び備品')
    expect(item(`statement/asset/${asset}`, '本年の減価償却費')?.amount).toBe(90_000) // 480,000×0.25×9/12
    expect(item('statement/owner', '氏名（漢字）')?.value).toBe('青葉 みのり')
    expect(item('consumption/start', 'インボイス（適格請求書）発行事業者ですか')?.value).toBe(
      'はい',
    )
    expect(item('consumption/sales/5', '売上（収入）金額')?.amount).toBe(1_100_000)
    expect(item('consumption/result', '消費税及び地方消費税の合計税額')?.amount).toBe(
      sheet.checksum.consumptionTotal,
    )
  })
})

describe('完了記録', () => {
  it('作成→一覧→控え添付→添付ごと削除が一巡する（同一年分複数可）', () => {
    const { db } = setup()
    const fyId = fyIdOf(db)
    const r1 = createFilingRecord(db, fyId, {
      taxKind: 'income_tax',
      method: 'corner_etax',
      submittedOn: '2027-03-10',
      receiptNumber: '20270310123456789012',
    })
    const r2 = createFilingRecord(db, fyId, {
      taxKind: 'consumption',
      method: 'corner_etax',
      submittedOn: '2027-03-10',
    })
    expect(listFilingRecords(db)).toHaveLength(2)
    expect(listFilingRecords(db, 2026)).toHaveLength(2)
    expect(listFilingRecords(db, 2025)).toHaveLength(0)

    const meta = addFilingAttachment(db, BOOK, r1.id, {
      fileName: '申告書控え.pdf',
      contentType: 'application/pdf',
      bytes: Buffer.from('%PDF-1.4 test'),
    })
    expect(meta.sha256).toMatch(/^[0-9a-f]{64}$/)
    const listed = listFilingRecords(db).find((r) => r.id === r1.id)
    expect(listed?.attachments).toHaveLength(1)
    expect(fs.readdirSync(attachmentDir(BOOK))).toHaveLength(1)

    deleteFilingRecord(db, BOOK, r1.id)
    expect(listFilingRecords(db).map((r) => r.id)).toEqual([r2.id])
    expect(fs.readdirSync(attachmentDir(BOOK))).toHaveLength(0)
  })

  it('存在しない記録への添付・削除はエラーになる', () => {
    const { db } = setup()
    expect(() =>
      addFilingAttachment(db, BOOK, 999, {
        fileName: 'a.pdf',
        contentType: 'application/pdf',
        bytes: Buffer.from('x'),
      }),
    ).toThrow('見つかりません')
    expect(() => deleteFilingRecord(db, BOOK, 999)).toThrow('見つかりません')
  })

  it('添付の形式・サイズ制約は attachments と同一（テキストは拒否）', () => {
    const { db } = setup()
    const r = createFilingRecord(db, fyIdOf(db), {
      taxKind: 'income_tax',
      method: 'paper',
      submittedOn: '2027-03-01',
    })
    expect(() =>
      addFilingAttachment(db, BOOK, r.id, {
        fileName: 'a.txt',
        contentType: 'text/plain',
        bytes: Buffer.from('x'),
      }),
    ).toThrow('対応していないファイル形式')
  })
})

describe('filing ルート', () => {
  it('open 年度なし: 参照系は 200 + null、記録作成は 400', async () => {
    const { app } = setup(false)
    const pre = await app.request('/api/filing/precheck')
    expect(pre.status).toBe(200)
    expect(await pre.json()).toEqual({ precheck: null })
    const sheet = await app.request('/api/filing/instruction-sheet')
    expect(sheet.status).toBe(200)
    expect(await sheet.json()).toEqual({ sheet: null })
    const post = await app.request('/api/filing/records', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ taxKind: 'income_tax', method: 'paper', submittedOn: '2027-03-01' }),
    })
    expect(post.status).toBe(400)
  })

  it('不正な入力を 400 で拒否する（taxKind / method / submittedOn / year）', async () => {
    const { app } = setup()
    const bad = async (body: object) =>
      (
        await app.request('/api/filing/records', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        })
      ).status
    expect(await bad({ taxKind: 'gift_tax', method: 'paper', submittedOn: '2027-03-01' })).toBe(400)
    expect(await bad({ taxKind: 'income_tax', method: 'fax', submittedOn: '2027-03-01' })).toBe(400)
    expect(await bad({ taxKind: 'income_tax', method: 'paper', submittedOn: '3/1' })).toBe(400)
    expect(await bad({ taxKind: 'income_tax', method: 'paper', submittedOn: '2027-02-30' })).toBe(
      400,
    ) // 無い日付
    expect(await bad({ taxKind: 'income_tax', method: 'paper', submittedOn: '2026-12-31' })).toBe(
      400,
    ) // まだ年の途中
    expect((await app.request('/api/filing/records?year=abc')).status).toBe(400)
  })

  it('記録の作成と添付が HTTP 経由で一巡する', async () => {
    const { app } = setup()
    const created = await app.request('/api/filing/records', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        taxKind: 'income_tax',
        method: 'corner_etax',
        submittedOn: '2027-03-10',
        receiptNumber: 'R123',
      }),
    })
    expect(created.status).toBe(200)
    const { record } = (await created.json()) as { record: { id: number } }
    const attached = await app.request(
      `/api/filing/records/${record.id}/attachments?fileName=${encodeURIComponent('控え.pdf')}`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/pdf' },
        body: '%PDF-1.4 x',
      },
    )
    expect(attached.status).toBe(200)
    const list = (await (await app.request('/api/filing/records')).json()) as {
      records: { attachments: unknown[] }[]
    }
    expect(list.records[0].attachments).toHaveLength(1)
    const del = await app.request(`/api/filing/records/${record.id}`, { method: 'DELETE' })
    expect(del.status).toBe(200)
    expect(
      ((await (await app.request('/api/filing/records')).json()) as { records: unknown[] }).records,
    ).toHaveLength(0)
  })
})
