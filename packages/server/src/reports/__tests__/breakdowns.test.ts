import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { eq } from 'drizzle-orm'
import type { FixedAssetInput } from '@kanean/shared'
import { DbRouter, type DataDb } from '../../db/router.js'
import { seedDataPlane } from '../../db/data/seed.js'
import {
  fiscalYears,
  journalEntries,
  journalLines,
  accounts,
  subAccounts,
  counterparties,
  fixedAssets,
  depreciationEntries,
  openingBalances,
  taxCategories,
} from '../../db/data/schema.js'
import { createManualEntry } from '../../journal/manualEntry.js'
import { buildBlueReturnStatement } from '../blueReturnStatement.js'
import { postProration, upsertProrationSetting } from '../../proration/proration.js'
import { disposeFixedAsset } from '../../fixedAssets/disposal.js'
import { createFixedAsset } from '../../fixedAssets/register.js'
import { postDepreciation } from '../../fixedAssets/posting.js'
import {
  depreciationBreakdown,
  interestBreakdown,
  professionalFees,
  salaryBreakdown,
  rentBreakdown,
  senjuBreakdown,
  monthlySalesPurchase,
  partnerBreakdown,
  reserveAllowanceCalc,
} from '../breakdowns.js'

let tmp: string
const USER = 'u_breakdowns'

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kanean-breakdowns-'))
  process.env.DATA_DIR = tmp
})
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }))

function accId(db: DataDb, name: string): number {
  return db.select().from(accounts).where(eq(accounts.name, name)).all()[0].id
}
function expenseBox(db: DataDb, fyId: number, code: string): number {
  const { pl } = buildBlueReturnStatement(db, fyId)
  return pl.expenses.find((b) => b.code === code)!.amount
}

function setup() {
  const db = new DbRouter().bookDb(USER)
  seedDataPlane(db)
  const now = '2026-01-01T00:00:00Z'
  db.insert(fiscalYears)
    .values({ startDate: '2026-01-01', endDate: '2026-12-31', status: 'open', createdAt: now })
    .run()
  const fy = db.select().from(fiscalYears).all()[0]
  const add = (
    date: string,
    lines: {
      account: string
      side: 'debit' | 'credit'
      amount: number
      sub?: number
      cp?: number
    }[],
    description: string | null = null,
  ) => {
    const e = db
      .insert(journalEntries)
      .values({
        fiscalYearId: fy.id,
        entryDate: date,
        description,
        source: 'manual',
        status: 'confirmed',
        createdAt: now,
        updatedAt: now,
      })
      .returning()
      .all()[0]
    lines.forEach((l, i) =>
      db
        .insert(journalLines)
        .values({
          entryId: e.id,
          lineNo: i + 1,
          side: l.side,
          accountId: accId(db, l.account),
          subAccountId: l.sub ?? null,
          counterpartyId: l.cp ?? null,
          amount: l.amount,
        })
        .run(),
    )
  }
  const mkSub = (accountName: string, name: string): number => {
    const now2 = '2026-01-01T00:00:00Z'
    return db
      .insert(subAccounts)
      .values({
        accountId: accId(db, accountName),
        name,
        isActive: true,
        sortOrder: 0,
        createdAt: now2,
        updatedAt: now2,
      })
      .returning()
      .all()[0].id
  }
  const mkCp = (name: string): number => {
    const now2 = '2026-01-01T00:00:00Z'
    return db
      .insert(counterparties)
      .values({ name, isActive: true, createdAt: now2, updatedAt: now2 })
      .returning()
      .all()[0].id
  }
  return { db, fyId: fy.id, add, mkSub, mkCp }
}

describe('内訳ページ（breakdowns / form-mapping §1.3〜§1.7）', () => {
  it('給料賃金内訳: 補助科目か取引先の名前で、人ごとに集計する。合計が損益⑳に一致', () => {
    const { db, fyId, add, mkSub, mkCp } = setup()
    const taro = mkSub('給料賃金', '田中太郎')
    const hanako = mkCp('佐藤花子')
    const city = mkCp('横浜市')
    const bank = { account: '普通預金', side: 'credit' as const }
    // 補助科目が人の名前なら、同じ仕訳にある住民税の納め先より優先する。
    add('2026-06-25', [
      { account: '給料賃金', side: 'debit', amount: 300_000, sub: taro },
      { ...bank, amount: 290_000 },
      { account: '預り金', side: 'credit', amount: 10_000, cp: city },
    ])
    add('2026-07-25', [
      { account: '給料賃金', side: 'debit', amount: 200_000 },
      { ...bank, amount: 200_000, cp: hanako },
    ])
    // 「残業手当」は人の名前ではない。
    const overtime = db
      .select()
      .from(subAccounts)
      .where(eq(subAccounts.name, '残業手当'))
      .all()[0].id
    add('2026-07-31', [
      { account: '給料賃金', side: 'debit', amount: 20_000, sub: overtime, cp: hanako },
      { ...bank, amount: 20_000 },
    ])
    add('2026-08-25', [
      { account: '給料賃金', side: 'debit', amount: 400_000, sub: overtime },
      { ...bank, amount: 400_000 },
    ])

    const bd = salaryBreakdown(db, fyId)
    expect(bd.rows).toEqual([
      { name: '田中太郎', amount: 300_000 },
      { name: '佐藤花子', amount: 220_000 },
      { name: null, amount: 400_000 }, // 名前の分からない分は最後
    ])
    expect(bd.total).toBe(920_000)
    expect(bd.total).toBe(expenseBox(db, fyId, 'AOIRO.PL.EXP_SALARY')) // ⑳連動
  })

  it('利子割引料内訳: 金融機関のほかの借入先だけを1件ずつ出す。合計が損益㉒に一致', () => {
    const { db, fyId, add, mkCp } = setup()
    const brother = mkCp('青葉一郎')
    const bank = mkCp('架空信用金庫')
    db.insert(openingBalances)
      .values({
        fiscalYearId: fyId,
        accountId: accId(db, '借入金'),
        side: 'credit',
        amount: 1_000_000,
      })
      .run()
    // 元金と利息を1つの仕訳で払う。借入金の残高は、期首から返した分を引いたもの。
    add('2026-06-30', [
      { account: '借入金', side: 'debit', amount: 200_000 },
      { account: '利子割引料', side: 'debit', amount: 60_000 },
      { account: '普通預金', side: 'credit', amount: 260_000, cp: brother },
    ])
    add('2026-06-30', [
      { account: '長期借入金', side: 'debit', amount: 50_000 },
      { account: '利子割引料', side: 'debit', amount: 9_000, cp: bank },
      { account: '普通預金', side: 'credit', amount: 59_000 },
    ])
    add('2026-07-31', [
      { account: '利子割引料', side: 'debit', amount: 800 },
      { account: '普通預金', side: 'credit', amount: 800 },
    ])

    const bd = interestBreakdown(db, fyId)
    expect(bd).toEqual({
      rows: [
        { name: '青葉一郎', address: null, outstanding: 800_000, paid: 60_000, amount: 60_000 },
      ],
      rest: 9_800,
      total: 69_800,
    })
    expect(bd.total).toBe(expenseBox(db, fyId, 'AOIRO.PL.EXP_INTEREST'))
  })

  it('利子割引料内訳: 借入先が2人とも同じ借入金の科目なら、期末の残高は決めない。補助科目で分けてあれば出す', () => {
    const { db, fyId, add, mkCp, mkSub } = setup()
    const [ichiro, jiro] = [mkCp('青葉一郎'), mkCp('青葉二郎')]
    const borrow = (cp: number, amount: number, sub?: number) =>
      add('2026-02-01', [
        { account: '普通預金', side: 'debit', amount },
        { account: '借入金', side: 'credit', amount, cp, sub },
      ])
    const interest = (cp: number) =>
      add('2026-12-20', [
        { account: '利子割引料', side: 'debit', amount: 1_000, cp },
        { account: '普通預金', side: 'credit', amount: 1_000 },
      ])
    borrow(ichiro, 300_000)
    borrow(jiro, 500_000)
    interest(ichiro)
    interest(jiro)
    expect(interestBreakdown(db, fyId).rows.map((r) => r.outstanding)).toEqual([null, null])

    const saburo = mkCp('青葉三郎')
    borrow(saburo, 700_000, mkSub('借入金', '三郎'))
    interest(saburo)
    expect(interestBreakdown(db, fyId).rows.find((r) => r.name === '青葉三郎')?.outstanding).toBe(
      700_000,
    )
  })

  it('報酬の内訳: 士業への支払いを取引先ごとに出し、源泉徴収した額を添える', () => {
    const { db, fyId, add, mkCp } = setup()
    const office = mkCp('架空税理士事務所')
    const cafe = mkCp('喫茶みなと')
    const pay = { account: '普通預金', side: 'credit' as const }
    add('2026-03-20', [
      { account: '支払手数料', side: 'debit', amount: 330_000, cp: office },
      { ...pay, amount: 299_370 },
      { account: '預り金', side: 'credit', amount: 30_630 },
    ])
    add(
      '2026-05-10',
      [
        { account: '雑費', side: 'debit', amount: 50_000 },
        { ...pay, amount: 50_000 },
      ],
      '弁護士への相談料',
    )
    // 士業への支払いではないもの。
    add(
      '2026-05-11',
      [
        { account: '支払手数料', side: 'debit', amount: 440 },
        { ...pay, amount: 440 },
      ],
      '振込手数料',
    )
    add(
      '2026-05-12',
      [
        { account: '雑費', side: 'debit', amount: 6_000 },
        { ...pay, amount: 6_000 },
      ],
      '税理士会の図書',
    )
    add(
      '2026-05-13',
      [
        { account: '会議費', side: 'debit', amount: 1_200, cp: cafe },
        { ...pay, amount: 1_200 },
      ],
      '税理士と打合せ',
    )

    expect(professionalFees(db, fyId)).toEqual({
      rows: [
        {
          name: '架空税理士事務所',
          address: null,
          paid: 330_000,
          amount: 330_000,
          withholding: 30_630,
        },
        { name: null, address: null, paid: 50_000, amount: 50_000, withholding: 0 },
      ],
      lines: [
        { label: '支払手数料', amount: 330_000 },
        { label: '雑費', amount: 50_000 },
      ],
    })
  })

  it('報酬の内訳: 家事按分をした科目は、按分の後の額を必要経費にする', () => {
    const { db, fyId, add, mkCp } = setup()
    const office = mkCp('架空法律事務所')
    add('2026-03-20', [
      { account: '支払手数料', side: 'debit', amount: 100_000, cp: office },
      { account: '普通預金', side: 'credit', amount: 100_000 },
    ])
    upsertProrationSetting(db, {
      fiscalYearId: fyId,
      accountId: accId(db, '支払手数料'),
      businessRatio: 80,
    })
    postProration(db, fyId)
    expect(professionalFees(db, fyId)).toMatchObject({
      rows: [{ paid: 100_000, amount: 80_000 }],
      lines: [{ label: '支払手数料', amount: 80_000 }],
    })
  })

  it('地代家賃内訳: 取引先別に集計し、合計が損益㉓に一致', () => {
    const { db, fyId, add, mkCp } = setup()
    const owner = mkCp('オーナー不動産')
    add('2026-01-10', [
      { account: '地代家賃', side: 'debit', amount: 120_000, cp: owner },
      { account: '普通預金', side: 'credit', amount: 120_000 },
    ])
    add('2026-02-10', [
      { account: '地代家賃', side: 'debit', amount: 120_000, cp: owner },
      { account: '普通預金', side: 'credit', amount: 120_000 },
    ])

    const bd = rentBreakdown(db, fyId)
    expect(bd.rows).toEqual([
      {
        counterpartyId: owner,
        name: 'オーナー不動産',
        address: null,
        paid: 240_000,
        amount: 240_000,
      },
    ])
    expect(bd.total).toBe(240_000)
    expect(bd.total).toBe(expenseBox(db, fyId, 'AOIRO.PL.EXP_RENT')) // ㉓連動
  })

  it('地代家賃内訳: 家事按分は支払額の割合で支払先へ割り戻し、マイナス行を作らない', () => {
    const { db, fyId, add, mkCp } = setup()
    const home = mkCp('住居の大家')
    const parking = mkCp('駐車場')
    add('2026-01-10', [
      { account: '地代家賃', side: 'debit', amount: 100_001, cp: home },
      { account: '普通預金', side: 'credit', amount: 100_001 },
    ])
    add('2026-01-11', [
      { account: '地代家賃', side: 'debit', amount: 10_000, cp: parking },
      { account: '普通預金', side: 'credit', amount: 10_000 },
    ])
    upsertProrationSetting(db, {
      fiscalYearId: fyId,
      accountId: accId(db, '地代家賃'),
      businessRatio: 40,
    })
    postProration(db, fyId) // 家事分 = floor(110,001 × 60%) = 66,000

    const bd = rentBreakdown(db, fyId)
    // 駐車場は 10,000 の40%でちょうど 4,000。端数の1円は、割り切れない大家の側に残る。
    expect(bd.rows).toEqual([
      expect.objectContaining({ counterpartyId: home, paid: 100_001, amount: 40_001 }),
      expect.objectContaining({ counterpartyId: parking, paid: 10_000, amount: 4_000 }),
    ])
    expect(bd.total).toBe(44_001)
    expect(bd.total).toBe(expenseBox(db, fyId, 'AOIRO.PL.EXP_RENT'))
  })

  it('地代家賃内訳: 補助科目ごとの按分は、その補助科目の支払先だけに割り戻す', () => {
    const { db, fyId, add, mkCp, mkSub } = setup()
    const homeSub = mkSub('地代家賃', '自宅')
    const home = mkCp('住居の大家')
    const office = mkCp('貸事務所')
    add('2026-01-10', [
      { account: '地代家賃', side: 'debit', amount: 100_000, cp: home, sub: homeSub },
      { account: '普通預金', side: 'credit', amount: 100_000 },
    ])
    add('2026-01-11', [
      { account: '地代家賃', side: 'debit', amount: 50_000, cp: office },
      { account: '普通預金', side: 'credit', amount: 50_000 },
    ])
    upsertProrationSetting(db, {
      fiscalYearId: fyId,
      accountId: accId(db, '地代家賃'),
      subAccountId: homeSub,
      businessRatio: 30,
    })
    postProration(db, fyId)

    const byPayee = Object.fromEntries(rentBreakdown(db, fyId).rows.map((r) => [r.name, r.amount]))
    expect(byPayee).toEqual({ 住居の大家: 30_000, 貸事務所: 50_000 })
  })

  it('月別売上: 家事消費等・雑収入は月の行に入れず別に返す。計は損益①と一致', () => {
    const { db, fyId, add } = setup()
    add('2026-03-01', [
      { account: '普通預金', side: 'debit', amount: 500_000 },
      { account: '売上高', side: 'credit', amount: 500_000 },
    ])
    add('2026-03-05', [
      { account: '事業主貸', side: 'debit', amount: 12_000 },
      { account: '家事消費等', side: 'credit', amount: 12_000 },
    ])
    add('2026-03-09', [
      { account: '普通預金', side: 'debit', amount: 3_400 },
      { account: '雑収入', side: 'credit', amount: 3_400 },
    ])

    const m = monthlySalesPurchase(db, fyId)
    expect(m.rows[2].sales).toBe(500_000)
    expect(m).toMatchObject({ homeConsumption: 12_000, miscIncome: 3_400, salesTotal: 515_400 })
    expect(m.salesTotal).toBe(buildBlueReturnStatement(db, fyId).pl.sales.amount)
  })

  it('売上先の明細: 売上行に取引先が無ければ相手行の取引先を使い、決められない分は分けて返す', () => {
    const { db, fyId, add, mkCp } = setup()
    const a = mkCp('A社')
    const b = mkCp('B社')
    add('2026-03-01', [
      { account: '売掛金', side: 'debit', amount: 300_000, cp: a },
      { account: '売上高', side: 'credit', amount: 300_000 },
    ])
    add('2026-03-02', [
      { account: '普通預金', side: 'debit', amount: 700_000 },
      { account: '売上高', side: 'credit', amount: 700_000, cp: b },
    ])
    // 相手行に取引先が2つある仕訳は、どちらの売上か決められない。
    add('2026-03-03', [
      { account: '売掛金', side: 'debit', amount: 10_000, cp: a },
      { account: '売掛金', side: 'debit', amount: 20_000, cp: b },
      { account: '売上高', side: 'credit', amount: 30_000 },
    ])
    add('2026-03-04', [
      { account: '現金', side: 'debit', amount: 5_000 },
      { account: '売上高', side: 'credit', amount: 5_000 },
    ])

    const p = partnerBreakdown(db, fyId, 'sales')
    expect(p.rows.map((r) => [r.name, r.amount])).toEqual([
      ['B社', 700_000],
      ['A社', 300_000],
    ])
    expect(p.unassigned).toBe(35_000)
    expect(p.total).toBe(buildBlueReturnStatement(db, fyId).pl.sales.amount)
  })

  it('専従者給与内訳: 合計が損益の専従者に一致', () => {
    const { db, fyId, add, mkSub } = setup()
    const senjuPerson = mkSub('専従者給与', '配偶者')
    add('2026-06-25', [
      { account: '専従者給与', side: 'debit', amount: 960_000, sub: senjuPerson },
      { account: '普通預金', side: 'credit', amount: 960_000 },
    ])

    const bd = senjuBreakdown(db, fyId)
    expect(bd.total).toBe(960_000)
    const { pl } = buildBlueReturnStatement(db, fyId)
    expect(bd.total).toBe(pl.senju.amount)
  })

  it('貸倒引当金繰入額の計算: ②=売掛金+受取手形・③=floor(②×5.5%)・⑤=RESERVE_IN（§1.8）', () => {
    const { db, fyId, add } = setup()
    add('2026-11-30', [
      { account: '売掛金', side: 'debit', amount: 1_000_000 },
      { account: '売上高', side: 'credit', amount: 1_000_000 },
    ])
    add('2026-11-30', [
      { account: '受取手形', side: 'debit', amount: 100_001 },
      { account: '売上高', side: 'credit', amount: 100_001 },
    ])
    add('2026-12-31', [
      { account: '貸倒引当金繰入', side: 'debit', amount: 60_000 },
      { account: '貸倒引当金', side: 'credit', amount: 60_000 },
    ])

    const rc = reserveAllowanceCalc(db, fyId)
    expect(rc.individual).toBe(0) // ① 未モデル化
    expect(rc.grossReceivables).toBe(1_100_001) // ② 売掛金+受取手形 期末
    expect(rc.limit).toBe(60_500) // ③ floor(1,100,001 × 5.5% = 60,500.055)
    expect(rc.lumpReserve).toBe(60_000) // ④ = ⑤ − ①
    expect(rc.total).toBe(60_000) // ⑤ = RESERVE_IN 実績
    const { pl } = buildBlueReturnStatement(db, fyId)
    expect(rc.total).toBe(pl.reserveIn.amount) // ⑤ == 損益 貸倒引当金繰入
  })

  it('貸倒引当金繰入額の計算: 繰入なし（⑤=0）でも例外なく 0 を返す', () => {
    const { db, fyId, add } = setup()
    add('2026-11-30', [
      { account: '売掛金', side: 'debit', amount: 500_000 },
      { account: '売上高', side: 'credit', amount: 500_000 },
    ])
    const rc = reserveAllowanceCalc(db, fyId)
    expect(rc.total).toBe(0) // ⑤ 繰入なし
    expect(rc.grossReceivables).toBe(500_000) // ② は債権があれば算出される
    expect(rc.limit).toBe(27_500) // ③ = 500,000 × 5.5%
  })

  it('減価償却内訳: 必要経費算入額合計が損益⑱に一致（depreciation_entries 基準）', () => {
    const { db, fyId, add } = setup()
    const now = '2026-01-01T00:00:00Z'
    // 固定資産2件 + 当年度の depreciation_entries（businessAmount は事業分）。
    const a1 = db
      .insert(fixedAssets)
      .values({
        name: 'PC',
        acquisitionCost: 300_000,
        depreciationMethod: 'straight_line',
        usefulLife: 4,
        depreciationRate: 0.25,
        businessUseRatio: 100,
        includeInBlueReturn: true,
        status: 'active',
        createdAt: now,
        updatedAt: now,
      })
      .returning()
      .all()[0]
    const a2 = db
      .insert(fixedAssets)
      .values({
        name: '車両',
        acquisitionCost: 2_000_000,
        depreciationMethod: 'straight_line',
        usefulLife: 6,
        depreciationRate: 0.167,
        businessUseRatio: 80,
        includeInBlueReturn: true,
        status: 'active',
        createdAt: now,
        updatedAt: now,
      })
      .returning()
      .all()[0]
    db.insert(depreciationEntries)
      .values({
        fixedAssetId: a1.id,
        fiscalYearId: fyId,
        openingBookValue: 300_000,
        depreciationAmount: 75_000,
        businessAmount: 75_000,
        closingBookValue: 225_000,
      })
      .run()
    db.insert(depreciationEntries)
      .values({
        fixedAssetId: a2.id,
        fiscalYearId: fyId,
        openingBookValue: 2_000_000,
        depreciationAmount: 334_000,
        businessAmount: 267_200,
        closingBookValue: 1_666_000,
      })
      .run()
    // 損益⑱に反映される 減価償却費（事業分のみ。実際の postDepreciation と同じ）。
    add('2026-12-31', [
      { account: '減価償却費', side: 'debit', amount: 75_000 + 267_200 },
      { account: '事業主貸', side: 'debit', amount: 334_000 - 267_200 },
      { account: '減価償却累計額', side: 'credit', amount: 75_000 + 334_000 },
    ])

    const bd = depreciationBreakdown(db, fyId)
    expect(bd.rows).toHaveLength(2)
    expect(bd.businessAmountTotal).toBe(342_200) // 75,000 + 267,200（必要経費算入額）
    expect(bd.businessAmountTotal).toBe(expenseBox(db, fyId, 'AOIRO.PL.EXP_DEP')) // ⑱連動
  })

  it('減価償却内訳: 実 postDepreciation 起票後も businessAmountTotal == ⑱（実カップリング回帰）', () => {
    const { db, fyId } = setup()
    // 事業利用80%の straight_line 資産を登録し、当年度の償却仕訳を実際に起票する。
    createFixedAsset(db, {
      name: '撮影機材',
      accountId: accId(db, '工具器具備品'),
      acquisitionCost: 1_200_000,
      depreciationMethod: 'straight_line',
      usefulLife: 5,
      businessUseRatio: 80,
      acquiredDate: '2026-01-10',
    })
    const posted = postDepreciation(db, fyId)
    expect(posted.posted).toBeGreaterThan(0)

    const bd = depreciationBreakdown(db, fyId)
    expect(bd.rows.length).toBeGreaterThan(0)
    // posting.ts が business_amount を減価償却費へ計上する実経路を通しても⑱と一致する。
    expect(bd.businessAmountTotal).toBe(expenseBox(db, fyId, 'AOIRO.PL.EXP_DEP'))
    expect(bd.businessAmountTotal).toBe(posted.totalBusinessAmount)
  })

  it('減価償却内訳: 償却率を保持していない資産も、耐用年数から率・期間・摘要が決まる', () => {
    const { db, fyId } = setup()
    const asset = (name: string, extra: Partial<FixedAssetInput>) =>
      createFixedAsset(db, {
        name,
        accountId: accId(db, '工具器具備品'),
        acquisitionCost: 398_800,
        acquiredDate: '2026-02-14',
        depreciationMethod: 'straight_line',
        ...extra,
      })
    asset('ノートPC', { depreciationMethod: 'straight_line', usefulLife: 4 })
    asset('椅子', { depreciationMethod: 'minor_special', acquisitionCost: 178_200 })
    asset('プリンタ', { depreciationMethod: 'declining_balance', usefulLife: 5 })
    asset('中古の車', { firstUsedMonth: '2020-04', legalLife: 6, acquisitionCost: 600_000 })
    const sold = asset('カメラ', { usefulLife: 5 })
    disposeFixedAsset(db, sold, {
      kind: 'sale',
      date: '2026-09-15',
      price: 300_000,
      accountId: accId(db, '普通預金'),
    })
    postDepreciation(db, fyId)

    const rows = Object.fromEntries(depreciationBreakdown(db, fyId).rows.map((r) => [r.name, r]))
    expect(rows['ノートPC']).toMatchObject({
      basis: 398_800,
      rateText: '0.250',
      months: 11,
      note: '',
      guaranteeAmount: null,
    })
    expect(rows['ノートPC'].depreciationAmount).toBe(91_392) // 398,800×0.25×11/12 の円未満切上げ
    expect(rows['椅子']).toMatchObject({
      rateText: '',
      months: null,
      note: '措法28の2',
      depreciationAmount: 178_200,
    })
    expect(rows['プリンタ']).toMatchObject({
      rateText: '0.400',
      months: 11,
      guaranteeAmount: 43_071,
    }) // 398,800×0.108 = 43,070.4 の円未満切上げ
    // 6年のうち5年10か月を使った中古: 2か月 + 70か月×20% = 16か月 → 2年に満たないので2年。
    expect(rows['中古の車']).toMatchObject({ usefulLife: 2, rateText: '0.500', note: '中古' })
    expect(rows['カメラ']).toMatchObject({
      months: 8,
      note: '9/15 売却',
      closingBookValue: 398_800 - 53_174,
    }) // 398,800×0.2×8/12 の円未満切上げ
    // 申告書の入力に使う事実。
    expect(rows['ノートPC']).toMatchObject({
      kind: 'equipment',
      statementItem: '工具器具備品',
      serviceStart: '2026-02-14',
      openingBookValue: 398_800,
      used: false,
      disposal: null,
    })
    expect(rows['中古の車'].used).toBe(true)
    expect(rows['カメラ'].disposal).toEqual({ date: '2026-09-15', kind: 'sale' })
  })

  it('月別売上仕入: 月別集計し、年計が ①売上・③仕入 に一致（値引も符号反映）', () => {
    const { db, fyId, add } = setup()
    add('2026-03-15', [
      { account: '普通預金', side: 'debit', amount: 500_000 },
      { account: '売上高', side: 'credit', amount: 500_000 },
    ])
    add('2026-03-20', [
      { account: '売上値引・返品', side: 'debit', amount: 20_000 },
      { account: '普通預金', side: 'credit', amount: 20_000 },
    ]) // 3月の値引
    add('2026-09-15', [
      { account: '普通預金', side: 'debit', amount: 800_000 },
      { account: '売上高', side: 'credit', amount: 800_000 },
    ])
    add('2026-04-10', [
      { account: '仕入高', side: 'debit', amount: 300_000 },
      { account: '普通預金', side: 'credit', amount: 300_000 },
    ])

    const m = monthlySalesPurchase(db, fyId)
    expect(m.rows).toHaveLength(12)
    expect(m.rows[2].sales).toBe(480_000) // 3月 = 500,000 − 値引20,000
    expect(m.rows[8].sales).toBe(800_000) // 9月
    expect(m.rows[3].purchases).toBe(300_000) // 4月
    expect(m.salesTotal).toBe(1_280_000)
    expect(m.purchasesTotal).toBe(300_000)
    // 年計連動。
    const { pl } = buildBlueReturnStatement(db, fyId)
    expect(m.salesTotal).toBe(pl.sales.amount) // ①
    expect(m.purchasesTotal).toBe(pl.purchase.amount) // ③
  })

  it('月別売上仕入: 軽減税率の分を、返品を引いて出す', () => {
    const { db, fyId } = setup()
    const category = (code: string) =>
      db.select().from(taxCategories).where(eq(taxCategories.code, code)).all()[0].id
    const post = (account: string, side: 'debit' | 'credit', code: string, amount: number) =>
      createManualEntry(db, {
        fiscalYearId: fyId,
        entryDate: '2026-05-10',
        lines: [
          { side, accountId: accId(db, account), amount, taxCategoryId: category(code) },
          { side: side === 'debit' ? 'credit' : 'debit', accountId: accId(db, '普通預金'), amount },
        ],
      })
    post('売上高', 'credit', 'SALE_10', 110_000)
    post('売上高', 'credit', 'SALE_8', 54_000)
    post('売上高', 'debit', 'SALE_8_RET', 5_400)
    post('仕入高', 'debit', 'PUR_8', 21_600)
    post('仕入高', 'debit', 'PUR_10', 33_000)

    const m = monthlySalesPurchase(db, fyId)
    expect(m.salesTotal).toBe(158_600)
    expect(m.reducedSales).toBe(48_600) // 54,000 − 5,400
    expect(m.reducedPurchases).toBe(21_600)
  })

  it('空データ: 全内訳が空配列・合計0で例外を投げない', () => {
    const { db, fyId } = setup()
    expect(depreciationBreakdown(db, fyId).businessAmountTotal).toBe(0)
    expect(salaryBreakdown(db, fyId).total).toBe(0)
    expect(rentBreakdown(db, fyId).total).toBe(0)
    expect(senjuBreakdown(db, fyId).total).toBe(0)
    expect(monthlySalesPurchase(db, fyId).salesTotal).toBe(0)
  })
})
