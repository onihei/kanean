import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { and, eq } from 'drizzle-orm'
import { DbRouter, type DataDb } from '../../db/router.js'
import { seedDataPlane } from '../../db/data/seed.js'
import {
  fiscalYears,
  journalEntries,
  journalLines,
  accounts,
  subAccounts,
} from '../../db/data/schema.js'
import { setClosingCheck } from '../../closing/checks.js'
import { createDocument } from '../../documents/documents.js'
import { collectPayment, issueInvoice } from '../../documents/invoicing.js'
import { createManualEntry } from '../../journal/manualEntry.js'
import { filingPrecheck } from '../../filing/service.js'
import { updateBusinessSettings } from '../../masters/businessSettings.js'
import { createCounterparty } from '../../masters/counterparties.js'
import { buildBlueReturnSummary } from '../blueReturn.js'
import { buildBlueStatementReport } from '../blueStatement.js'
import { buildIncomeTaxReturn, upsertTaxReturnInputs } from '../incomeTax.js'
import { updateTaxProfile } from '../profile.js'

let tmp: string
const USER = 'u_incometax'

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kanean-incometax-'))
  process.env.DATA_DIR = tmp
})
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }))

function accId(db: DataDb, name: string): number {
  return db.select().from(accounts).where(eq(accounts.name, name)).all()[0].id
}
function subId(db: DataDb, accountName: string, subName: string): number {
  return db
    .select({ id: subAccounts.id })
    .from(subAccounts)
    .where(and(eq(subAccounts.accountId, accId(db, accountName)), eq(subAccounts.name, subName)))
    .all()[0].id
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

function addEntry(
  db: DataDb,
  fyId: number,
  lines: { side: 'debit' | 'credit'; account: string; sub?: string; amount: number }[],
) {
  const e = db
    .insert(journalEntries)
    .values({
      fiscalYearId: fyId,
      entryDate: '2026-06-01',
      description: 't',
      source: 'manual',
      status: 'confirmed',
      createdAt: 'x',
      updatedAt: 'x',
    })
    .returning()
    .all()[0]
  let n = 1
  for (const l of lines) {
    db.insert(journalLines)
      .values({
        entryId: e.id,
        lineNo: n++,
        side: l.side,
        accountId: accId(db, l.account),
        subAccountId: l.sub ? subId(db, l.account, l.sub) : null,
        amount: l.amount,
      })
      .run()
  }
}

describe('確定申告書 第一表・第二表（所得税）組成', () => {
  it('ゴールデン: 売上500万・経費0 → 事業所得445万（55万控除）→ 申告納税額 259,800', () => {
    const { db, fyId } = setup()
    addEntry(db, fyId, [
      { side: 'debit', account: '普通預金', amount: 5_000_000 },
      { side: 'credit', account: '売上高', amount: 5_000_000 },
    ])

    const r = buildIncomeTaxReturn(db, fyId)
    expect(r.businessRevenue).toBe(5_000_000)
    expect(r.businessIncome).toBe(4_450_000) // 500万 − 青色控除55万
    expect(r.year).toBe(2026)
    expect(r.totalDeductions).toBe(1_040_000) // 基礎控除のみ（令和8年分・合計所得489万以下）
    expect(r.taxableIncome).toBe(3_410_000) // floor1000(4,450,000 − 1,040,000)
    expect(r.baseTax).toBe(254_500) // 3,410,000×0.20 − 427,500
    expect(r.surtax).toBe(5_344) // floor(254,500 × 0.021)
    expect(r.taxWithSurtax).toBe(259_844)
    expect(r.withholding).toBe(0)
    expect(r.payable).toBe(259_800) // 百円未満切捨て
    expect(r.refund).toBe(0)
  })

  it('所得控除の入力が課税所得に反映される', () => {
    const { db, fyId } = setup()
    addEntry(db, fyId, [
      { side: 'debit', account: '普通預金', amount: 5_000_000 },
      { side: 'credit', account: '売上高', amount: 5_000_000 },
    ])
    upsertTaxReturnInputs(db, fyId, { socialInsurance: 600_000 }) // 基礎104万 + 社保60万 = 164万

    const r = buildIncomeTaxReturn(db, fyId)
    expect(r.totalDeductions).toBe(1_640_000)
    expect(r.taxableIncome).toBe(2_810_000) // floor1000(4,450,000 − 1,640,000)
    expect(r.baseTax).toBe(183_500) // 2,810,000×0.10 − 97,500
    expect(r.payable).toBe(187_300) // floor100(183,500 + floor(183,500×0.021)=3,853 = 187,353)
  })

  it('源泉徴収税額を 事業主貸/源泉所得税 から自動集計し申告納税額から控除', () => {
    const { db, fyId } = setup()
    addEntry(db, fyId, [
      { side: 'debit', account: '普通預金', amount: 5_000_000 },
      { side: 'credit', account: '売上高', amount: 5_000_000 },
    ])
    // 源泉徴収 50,000（借)事業主貸/源泉所得税 50,000 / 貸)普通預金 50,000）。
    addEntry(db, fyId, [
      { side: 'debit', account: '事業主貸', sub: '源泉所得税', amount: 50_000 },
      { side: 'credit', account: '普通預金', amount: 50_000 },
    ])

    const r = buildIncomeTaxReturn(db, fyId)
    expect(r.withholding).toBe(50_000)
    // 259,844 − 50,000 = 209,844 → floor100 = 209,800
    expect(r.payable).toBe(209_800)
  })

  it('源泉徴収が税額を上回れば還付（payable=0, refund>0）', () => {
    const { db, fyId } = setup()
    addEntry(db, fyId, [
      { side: 'debit', account: '普通預金', amount: 5_000_000 },
      { side: 'credit', account: '売上高', amount: 5_000_000 },
    ])
    addEntry(db, fyId, [
      { side: 'debit', account: '事業主貸', sub: '源泉所得税', amount: 500_000 },
      { side: 'credit', account: '普通預金', amount: 500_000 },
    ])

    const r = buildIncomeTaxReturn(db, fyId)
    expect(r.withholding).toBe(500_000)
    expect(r.payable).toBe(0)
    expect(r.refund).toBe(240_156) // 500,000 − 259,844
  })

  it('upsertTaxReturnInputs は負値を弾く・部分更新できる', () => {
    const { db, fyId } = setup()
    upsertTaxReturnInputs(db, fyId, { socialInsurance: 300_000 })
    expect(() => upsertTaxReturnInputs(db, fyId, { medical: -1 })).toThrow(/医療費|medical|0以上/)
    // 部分更新: medical を弾いた後も socialInsurance は保持。
    upsertTaxReturnInputs(db, fyId, { lifeInsurance: 40_000 })
    addEntry(db, fyId, [
      { side: 'debit', account: '普通預金', amount: 5_000_000 },
      { side: 'credit', account: '売上高', amount: 5_000_000 },
    ])
    const r = buildIncomeTaxReturn(db, fyId)
    expect(r.inputs.socialInsurance).toBe(300_000)
    expect(r.inputs.lifeInsurance).toBe(40_000)
    expect(r.totalDeductions).toBe(1_380_000) // 基礎104万 + 社保30万 + 生保4万
  })

  it('基礎控除は年分で変わる（令和7年分は同じ所得で68万円）', () => {
    const { db, fyId } = setup()
    db.update(fiscalYears)
      .set({ startDate: '2025-01-01', endDate: '2025-12-31' })
      .where(eq(fiscalYears.id, fyId))
      .run()
    addEntry(db, fyId, [
      { side: 'debit', account: '普通預金', amount: 5_000_000 },
      { side: 'credit', account: '売上高', amount: 5_000_000 },
    ])
    const r = buildIncomeTaxReturn(db, fyId)
    expect(r.year).toBe(2025)
    expect(r.totalDeductions).toBe(680_000)
    expect(r.taxableIncome).toBe(3_770_000)
    expect(r.taxWithSurtax).toBe(333_356) // 326,500 + floor(326,500×0.021)=6,856
  })

  it('計算欄は同じ欄の直接入力より優先し、null で外すと直接入力に戻る', () => {
    const { db, fyId } = setup()
    addEntry(db, fyId, [
      { side: 'debit', account: '普通預金', amount: 5_000_000 },
      { side: 'credit', account: '売上高', amount: 5_000_000 },
    ])
    upsertTaxReturnInputs(db, fyId, {
      lifeInsurance: 12_000,
      worksheet: {
        lifeInsurance: {
          newGeneral: 100_000,
          oldGeneral: 0,
          newPension: 60_000,
          oldPension: 0,
          medicalCare: 0,
          hasChildUnder23: false,
        },
      },
    })
    const life = () =>
      buildIncomeTaxReturn(db, fyId).deductions.find((d) => d.key === 'lifeInsurance')!
    // 新生命 10万円 → 4万円 / 新個人年金 6万円 → 6万÷4＋2万 = 35,000円
    expect(life()).toMatchObject({ amount: 75_000, source: 'worksheet' })
    upsertTaxReturnInputs(db, fyId, { worksheet: { lifeInsurance: null } })
    expect(life()).toMatchObject({ amount: 12_000, source: 'manual' })
  })

  it('社会保険料・小規模企業共済・予定納税は、入力が無ければ帳簿の支払いの額を使う', () => {
    const { db, fyId } = setup()
    addEntry(db, fyId, [
      { side: 'debit', account: '普通預金', amount: 8_000_000 },
      { side: 'credit', account: '売上高', amount: 8_000_000 },
    ])
    const pay = (description: string, amount: number, entryDate = '2026-07-31') =>
      createManualEntry(db, {
        fiscalYearId: fyId,
        entryDate,
        description,
        lines: [
          { side: 'debit', accountId: accId(db, '事業主貸'), amount },
          { side: 'credit', accountId: accId(db, '普通預金'), amount },
        ],
      })
    pay('国民健康保険料', 437_000)
    pay('国民年金保険料', 213_400)
    pay('所得税 予定納税', 62_000)
    pay('日本生命 保険料', 48_000)

    const deduction = (r: ReturnType<typeof buildIncomeTaxReturn>, key: string) => {
      const { amount, source } = r.deductions.find((d) => d.key === key)!
      return [amount, source]
    }
    const r = buildIncomeTaxReturn(db, fyId)
    expect(r.inputs.socialInsurance).toBeNull()
    expect(deduction(r, 'socialInsurance')).toEqual([650_400, 'book'])
    expect(r.estimatedPrepaid).toBe(62_000)
    expect(deduction(r, 'lifeInsurance')).toEqual([0, 'manual']) // 証明書の区分が要るので、自動では入れない
    expect(r.payments.map((p) => p.name)).toEqual([
      '国民健康保険',
      '国民年金',
      '予定納税',
      '生命保険',
    ])

    // 入力した額は、0円でも帳簿より優先する。null で帳簿の額に戻る。
    upsertTaxReturnInputs(db, fyId, { socialInsurance: 0, estimatedPrepaid: 100_000 })
    const typed = buildIncomeTaxReturn(db, fyId)
    expect(deduction(typed, 'socialInsurance')).toEqual([0, 'manual'])
    expect(typed.estimatedPrepaid).toBe(100_000)
    upsertTaxReturnInputs(db, fyId, { socialInsurance: null, estimatedPrepaid: null })
    expect(buildIncomeTaxReturn(db, fyId)).toEqual(r)
  })

  it('予定納税と住宅ローン控除は100円単位。手数料の混ざった帳簿の額は、端数を落として知らせる', () => {
    const { db, fyId } = setup()
    expect(() => upsertTaxReturnInputs(db, fyId, { estimatedPrepaid: 100_836 })).toThrow(
      '予定納税は100円単位の額です',
    )
    expect(() => upsertTaxReturnInputs(db, fyId, { housingLoanCredit: 123_456 })).toThrow(
      '住宅ローン控除は100円単位の額です',
    )
    createManualEntry(db, {
      fiscalYearId: fyId,
      entryDate: '2026-07-31',
      description: '所得税 予定納税',
      lines: [
        { side: 'debit', accountId: accId(db, '事業主貸'), amount: 100_836 },
        { side: 'credit', accountId: accId(db, '普通預金'), amount: 100_836 },
      ],
    })
    expect(buildIncomeTaxReturn(db, fyId).estimatedPrepaid).toBe(100_800)
    const uneven = () => filingPrecheck(db, fyId).issues.filter((i) => i.code === 'prepaid_uneven')
    expect(uneven()).toHaveLength(1)
    upsertTaxReturnInputs(db, fyId, { estimatedPrepaid: 100_000 })
    expect(uneven()).toEqual([])
  })

  it('予定納税は、百円未満を切り捨てた申告納税額から引く', () => {
    const { db, fyId } = setup()
    addEntry(db, fyId, [
      { side: 'debit', account: '普通預金', amount: 5_000_000 },
      { side: 'credit', account: '売上高', amount: 5_000_000 },
    ])
    upsertTaxReturnInputs(db, fyId, { estimatedPrepaid: 300_000 })
    const r = buildIncomeTaxReturn(db, fyId)
    expect(r.declaredTax).toBe(259_800)
    expect(r.refund).toBe(40_200) // 300,000 − 259,800
    expect(r.payable).toBe(0)
  })
})

describe('家族への給与と、家族の控除', () => {
  const wages = (db: DataDb, fyId: number) =>
    addEntry(db, fyId, [
      { side: 'debit', account: '専従者給与', amount: 960_000 },
      { side: 'credit', account: '普通預金', amount: 960_000 },
    ])
  const sales = (db: DataDb, fyId: number, amount: number) =>
    addEntry(db, fyId, [
      { side: 'debit', account: '普通預金', amount },
      { side: 'credit', account: '売上高', amount },
    ])
  const SPOUSE = { spouse: { income: 400_000, elderly: false } }

  it('青色申告: 専従者給与と配偶者控除が両方あれば、同じ人でないかを聞く。控除を変えたら、また聞く', () => {
    const { db, fyId } = setup()
    sales(db, fyId, 8_000_000)
    const overlap = () => buildIncomeTaxReturn(db, fyId).familyOverlap
    upsertTaxReturnInputs(db, fyId, {
      worksheet: {
        ...SPOUSE,
        dependents: { general: 1, specific: 0, elderlyCohabiting: 0, elderlyOther: 0 },
      },
    })
    expect(overlap()).toBeNull()
    wages(db, fyId)
    expect(overlap()).toEqual({
      deductions: ['配偶者（特別）控除', '扶養控除'],
      certain: false,
      confirmed: false,
    })

    setClosingCheck(db, fyId, 'family', true)
    expect(overlap()?.confirmed).toBe(true)
    upsertTaxReturnInputs(db, fyId, { medical: 10_000 })
    expect(overlap()?.confirmed).toBe(true)
    upsertTaxReturnInputs(db, fyId, { worksheet: { dependents: null } })
    expect(overlap()).toEqual({
      deductions: ['配偶者（特別）控除'],
      certain: false,
      confirmed: false,
    })
  })

  it('白色申告: 続柄が分かるので、重なる控除だけを知らせる', () => {
    const { db, fyId } = setup()
    updateTaxProfile(db, fyId, { filingType: 'white' })
    sales(db, fyId, 8_000_000)
    const dependents = { general: 1, specific: 0, elderlyCohabiting: 0, elderlyOther: 0 }
    const overlap = (familyWorkers: { spouse: boolean; others: number }, worksheet: object) => {
      upsertTaxReturnInputs(db, fyId, {
        familyWorkers,
        worksheet: { spouse: null, dependents: null, ...worksheet },
      })
      return buildIncomeTaxReturn(db, fyId).familyOverlap
    }
    expect(overlap({ spouse: true, others: 0 }, { dependents })).toBeNull()
    expect(overlap({ spouse: true, others: 0 }, SPOUSE)).toEqual({
      deductions: ['配偶者（特別）控除'],
      certain: true,
      confirmed: false,
    })
    expect(overlap({ spouse: false, others: 1 }, { ...SPOUSE, dependents })).toEqual({
      deductions: ['扶養控除'],
      certain: false,
      confirmed: false,
    })
  })

  it('白色申告の事業専従者控除は、事業の所得から引く。青色申告の年は使わない', () => {
    const { db, fyId } = setup()
    sales(db, fyId, 2_400_000)
    upsertTaxReturnInputs(db, fyId, { familyWorkers: { spouse: true, others: 1 } })
    expect(buildBlueReturnSummary(db, fyId)).toMatchObject({
      familyDeduction: 0,
      income: 1_850_000,
    })

    updateTaxProfile(db, fyId, { filingType: 'white' })
    // 240万円 ÷ 3 ＝ 80万円。配偶者は86万円より低い80万円、そのほかは50万円まで。
    expect(buildBlueReturnSummary(db, fyId)).toMatchObject({
      familyWorkers: { spouse: true, others: 1 },
      familyDeduction: 1_300_000,
      income: 1_100_000,
    })
    expect(buildIncomeTaxReturn(db, fyId).businessIncome).toBe(1_100_000)
    expect(buildBlueStatementReport(db, fyId).pl.income.amount).toBe(1_100_000)
    expect(() =>
      upsertTaxReturnInputs(db, fyId, { familyWorkers: { spouse: true, others: -1 } }),
    ).toThrow('人数')
  })
})

describe('決算書に書き添えること', () => {
  it('開業した年は、開業の日を決算の期間の初めと、事業税の欄に使う。翌年からは使わない', () => {
    const { db, fyId } = setup()
    updateBusinessSettings(db, { openedOn: '2026-04-20' })
    expect(buildBlueStatementReport(db, fyId).period).toEqual({
      from: '2026-04-20',
      to: '2026-12-31',
    })
    expect(buildIncomeTaxReturn(db, fyId).openedOn).toBe('2026-04-20')

    updateBusinessSettings(db, { openedOn: '2025-04-20' })
    expect(buildBlueStatementReport(db, fyId).period).toEqual({
      from: '2026-01-01',
      to: '2026-12-31',
    })
    expect(buildIncomeTaxReturn(db, fyId).openedOn).toBeNull()
  })

  it('特殊事情は前後の空白を除いて残し、空にすると消える', () => {
    const { db, fyId } = setup()
    const notes = () => buildBlueStatementReport(db, fyId).specialNotes
    upsertTaxReturnInputs(db, fyId, { specialNotes: ' 5月に事務所を移転\nした ' })
    expect(notes()).toBe('5月に事務所を移転\nした')
    upsertTaxReturnInputs(db, fyId, { other: 0 })
    expect(notes()).toBe('5月に事務所を移転\nした')
    upsertTaxReturnInputs(db, fyId, { specialNotes: '  ' })
    expect(notes()).toBeNull()
    expect(() => upsertTaxReturnInputs(db, fyId, { specialNotes: 'あ'.repeat(501) })).toThrow(
      '500文字まで',
    )
  })
})

describe('未納付の源泉徴収税額', () => {
  it('還付になる年は、入金がまだの請求書の源泉徴収税額を分けて返す', () => {
    const { db, fyId } = setup()
    const issue = (docNo: string): number => {
      const line = {
        description: '原稿料',
        quantity: 1,
        unitPrice: 100_000,
        taxRate: 10,
        withholding: true,
      } as const
      const id = createDocument(db, {
        docType: 'invoice',
        docNo,
        counterpartyId: createCounterparty(db, { name: `架空出版 ${docNo}` }),
        issueDate: '2026-12-20',
        lines: [line],
      })
      issueInvoice(db, id)
      return id
    }
    const paid = issue('A-1')
    issue('A-2')
    collectPayment(db, { documentId: paid, paymentDate: '2026-12-25' })
    const r = buildIncomeTaxReturn(db, fyId)
    expect(r.declaredTax).toBeLessThan(0)
    expect(r).toMatchObject({ withholding: 20_420, unpaidWithholding: 10_210 })
  })
})
