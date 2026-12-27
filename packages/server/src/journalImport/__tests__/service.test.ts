import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { JournalImportPlan } from '@kanean/shared'
import { asc, eq } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { executeRollover } from '../../closing/rollover.js'
import { syncCarryForward } from '../../closing/carryForward.js'
import { upsertOpeningBalance } from '../../closing/openingBalances.js'
import {
  attachments,
  auditLogs,
  counterparties,
  fiscalYears,
  importBatches,
  journalEntries,
  journalLines,
  mappingHistory,
  openingBalances,
  subAccounts,
} from '../../db/data/schema.js'
import { requireAccountIdByName } from '../../db/lookups.js'
import { seedDataPlane } from '../../db/data/seed.js'
import { DbRouter, type DataDb } from '../../db/router.js'
import { createInitialFiscalYear, listFiscalYears } from '../../fiscalYear/setup.js'
import { counterGuesser } from '../../journal/counterAccount.js'
import { listEntriesPage, updateEntry } from '../../journal/entries.js'
import { createManualEntry } from '../../journal/manualEntry.js'
import { listAccounts } from '../../masters/accounts.js'
import { getBusinessSettings } from '../../masters/businessSettings.js'
import { createCounterparty } from '../../masters/counterparties.js'
import { mergeCounterparties } from '../../masters/mergeCounterparties.js'
import { trialBalance } from '../../reports/reports.js'
import { importJournal, listJournalImports, previewJournal, undoJournalImport } from '../service.js'

const HEAD =
  '取引No,取引日,借方勘定科目,借方補助科目,借方部門,借方取引先,借方税区分,借方金額(円),貸方勘定科目,貸方補助科目,貸方部門,貸方取引先,貸方税区分,貸方金額(円),摘要,仕訳メモ'
const csv = (...lines: string[]) => Buffer.from([HEAD, ...lines].join('\r\n'))
/** 1行の仕訳。 */
const row = (
  no: number,
  date: string,
  debit: string,
  credit: string,
  amount: number,
  text = '',
  {
    debitTax = '',
    creditTax = '',
    debitSub = '',
    creditSub = '',
    debitPartner = '',
    creditPartner = '',
  } = {},
) =>
  [
    no,
    date,
    debit,
    debitSub,
    '',
    debitPartner,
    debitTax,
    amount,
    credit,
    creditSub,
    '',
    creditPartner,
    creditTax,
    amount,
    text,
    '',
  ].join(',')

let db: DataDb
let tmp: string
beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-12-20T09:00:00'), toFake: ['Date'] })
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kanean-journal-'))
  process.env.DATA_DIR = tmp
  db = new DbRouter().bookDb('import')
  seedDataPlane(db)
})
afterEach(() => {
  vi.useRealTimers()
  fs.rmSync(tmp, { recursive: true, force: true })
})

const id = (name: string) => requireAccountIdByName(db, name)
const years = () =>
  db
    .select()
    .from(fiscalYears)
    .all()
    .map((y) => `${y.startDate.slice(0, 4)} ${y.status}`)
    .sort()
const run = (buf: Buffer, plan: JournalImportPlan = {}) =>
  importJournal(db, buf, '仕訳帳.csv', plan)
const entriesOf = (year: number) =>
  listEntriesPage(
    db,
    db
      .select()
      .from(fiscalYears)
      .where(eq(fiscalYears.startDate, `${year}-01-01`))
      .get()!.id,
    {},
  ).entries
const brief = (year: number) =>
  entriesOf(year).map(
    (e) =>
      `${e.entryDate} ${e.description}: ${e.lines.map((l) => `${l.side === 'debit' ? '借' : '貸'}${[l.accountName, l.subAccountName].filter(Boolean).join('/')} ${l.amount}${l.taxCategoryLabel ? ` ${l.taxCategoryLabel}` : ''}`).join('、')}`,
  )

describe('まだ年度の無い帳簿', () => {
  const file = csv(
    row(1, '2025/04/10', '通信費', '普通預金', 5500, '電話代', {
      debitTax: '課税仕入 10%',
      creditTax: '対象外',
      creditSub: '青葉銀行',
    }),
    row(2, '2025/04/30', '売掛金', '売上高', 110000, 'サイト制作', {
      debitSub: '株式会社みなと',
      creditTax: '課税売上 10% 五種',
    }),
    row(3, '2026/01/15', '外注費', '楽天カード', 33000, 'デザイン', {
      debitTax: '課税仕入 10%',
      debitPartner: '山川デザイン',
    }),
  )

  it('試し読みでは、作る年度・科目の入れ先・新しく作るものを示し、何も書かない', () => {
    const { reading, lacking } = previewJournal(db, file, {})
    expect(lacking).toEqual([])
    expect(reading).toMatchObject({
      total: 3,
      count: 3,
      from: '2025-04-10',
      to: '2026-01-15',
      known: 0,
      same: 0,
      existing: 0,
      partners: ['株式会社みなと', '山川デザイン'],
    })
    expect(reading!.years).toEqual([
      { year: 2025, count: 2, state: 'new', chosen: true, filed: true },
      { year: 2026, count: 1, state: 'new', chosen: true, filed: null },
    ])
    const target = (name: string) => reading!.accounts.find((a) => a.name === name)
    expect(target('通信費')).toMatchObject({
      target: { kind: 'use', accountId: id('通信費') },
      by: 'same',
    })
    expect(target('外注費')).toMatchObject({
      target: { kind: 'use', accountId: id('外注工賃') },
      by: 'word',
    })
    expect(target('楽天カード')).toMatchObject({
      target: { kind: 'sub', accountId: id('未払金') },
      by: 'guess',
    })
    expect(reading!.subs).toEqual([
      {
        account: '普通預金',
        name: '青葉銀行',
        count: 1,
        accountId: id('普通預金'),
        subAccountId: null,
      },
    ])
    expect(years()).toEqual([])
    expect(db.select().from(journalEntries).all()).toEqual([])
  })

  it('年度・補助科目・取引先を作り、確定した仕訳として入れる', () => {
    const result = run(file)
    expect(result).toMatchObject({
      count: 3,
      years: [
        { year: 2025, count: 2, isNew: true, filed: true },
        { year: 2026, count: 1, isNew: true, filed: false },
      ],
      made: { accounts: 0, subAccounts: 3, partners: 2, departments: 0 },
      needsOpening: true,
      hasAssets: false,
    })
    expect(years()).toEqual(['2025 open', '2026 open'])
    expect(brief(2025)).toEqual([
      '2025-04-10 電話代: 借通信費 5500 課税仕入 10%、貸普通預金/青葉銀行 5500 対象外',
      '2025-04-30 サイト制作: 借売掛金/株式会社みなと 110000 対象外、貸売上高 110000 課税売上 10% 第5種',
    ])
    expect(brief(2026)).toEqual([
      '2026-01-15 デザイン: 借外注工賃 33000 課税仕入 10%、貸未払金/楽天カード 33000 対象外',
    ])
    expect(entriesOf(2025).every((e) => e.status === 'confirmed')).toBe(true)
    // 得意先ごとの補助科目は、請求書と同じく取引先に結びつく。
    const [customer] = db
      .select()
      .from(subAccounts)
      .where(eq(subAccounts.name, '株式会社みなと'))
      .all()
    expect(
      db.select().from(counterparties).where(eq(counterparties.id, customer.counterpartyId!)).get()!
        .name,
    ).toBe('株式会社みなと')
    // 翌年の開始残高は、前の年の期末から決まる。
    syncCarryForward(db)
    const fy2026 = db
      .select()
      .from(fiscalYears)
      .where(eq(fiscalYears.startDate, '2026-01-01'))
      .get()!
    expect(
      db
        .select()
        .from(openingBalances)
        .where(eq(openingBalances.fiscalYearId, fy2026.id))
        .all()
        .map((o) => o.amount)
        .sort((a, b) => a - b),
    ).toEqual([5500, 104500, 110000])
    expect(trialBalance(db, fy2026.id).balanced).toBe(true)
  })

  it('申告の期限を過ぎた年は、前の会計ソフトで申告ずみとみなす。選び直せる', () => {
    const elsewhere = () => listFiscalYears(db).map((y) => y.filedElsewhere)
    run(file)
    expect(elsewhere()).toEqual([true, false])
    undoJournalImport(db, listJournalImports(db)[0].id)
    run(file, { filed: [] })
    expect(elsewhere()).toEqual([false, false])
    // 前からある年度は、選んだときだけ印を付ける。
    const more = csv(row(9, '2025/05/01', '雑費', '現金', 300))
    expect(previewJournal(db, more, {}).reading!.years).toMatchObject([
      { year: 2025, state: 'open', filed: false },
    ])
    run(more, { filed: [2025] })
    expect(elsewhere()).toEqual([true, false])
  })

  it('期限の前なら、去年の分もまだ申告していないとみなす', () => {
    vi.setSystemTime(new Date('2026-02-10T09:00:00'))
    expect(previewJournal(db, file, {}).reading!.years.map((y) => y.filed)).toEqual([false, null])
  })

  it('固定資産か減価償却の仕訳があれば、台帳への登録を案内できるように知らせる', () => {
    expect(run(csv(row(1, '2026/05/01', '器具備品', '現金', 250000, 'カメラ'))).hasAssets).toBe(
      true,
    )
    expect(run(csv(row(1, '2026/12/01', '減価償却費', '減価償却累計額', 10000))).hasAssets).toBe(
      true,
    )
  })

  it('減った額を資産の科目から直接引く仕訳帳なら、この帳簿の償却も直接法にする。取り消すと戻る', () => {
    const method = () => getBusinessSettings(db).depreciationRecordMethod
    expect(run(csv(row(1, '2025/12/31', '減価償却費', 'ソフトウェア', 50000))).directMethod).toBe(
      false,
    ) // 形のない資産は、間接法でも直接引く
    const { id: batch, directMethod } = run(
      csv(row(2, '2025/12/31', '減価償却費', '車両運搬具', 99000)),
    )
    expect(directMethod).toBe(true)
    expect(method()).toBe('direct')
    expect(getBusinessSettings(db).configured).toBe(false)
    undoJournalImport(db, batch)
    expect(method()).toBe('indirect')
  })

  it('減価償却累計額を使っている仕訳帳なら、間接法のまま', () => {
    expect(
      run(
        csv(
          row(1, '2025/12/31', '減価償却費', '減価償却累計額', 99000),
          row(2, '2025/12/31', '減価償却費', '工具器具備品', 88000),
        ),
      ).directMethod,
    ).toBe(false)
  })

  it('同じファイルをもう一度渡しても増えない。続きの入ったファイルなら、続きだけを取り込む', () => {
    run(file)
    expect(previewJournal(db, file, {}).reading).toMatchObject({
      total: 3,
      known: 3,
      count: 0,
      existing: 0,
    })
    expect(() => run(file)).toThrow('取り込む仕訳がありません')
    const more = csv(
      row(11, '2025/04/10', '通信費', '普通預金', 5500, '電話代', {
        debitTax: '課税仕入 10%',
        creditTax: '対象外',
        creditSub: '青葉銀行',
      }), // 番号だけ付け直された
      row(12, '2026/02/01', '雑費', '現金', 300, '鍵の複製'),
    )
    expect(run(more).count).toBe(1)
    expect(entriesOf(2026)).toHaveLength(2)
  })

  it('取り消すと、仕訳と、このために作った年度・科目・取引先が消える。変更の記録には残る', () => {
    const { id: batch } = run(
      csv(row(1, '2025/03/01', '諸会費', '青葉信用金庫', 12000, '年会費')),
      {},
    )
    expect(listAccounts(db).map((a) => a.name)).toContain('諸会費')
    expect(listJournalImports(db)).toMatchObject([
      {
        id: batch,
        fileName: '仕訳帳.csv',
        count: 1,
        from: '2025-03-01',
        to: '2025-03-01',
        edited: 0,
        closed: false,
      },
    ])
    expect(undoJournalImport(db, batch)).toEqual({ removed: 1, kept: 0 })
    expect(years()).toEqual([])
    expect(listAccounts(db, true).map((a) => a.name)).not.toContain('諸会費')
    expect(db.select().from(subAccounts).where(eq(subAccounts.name, '青葉信用金庫')).all()).toEqual(
      [],
    )
    expect(db.select().from(importBatches).all()).toEqual([])
    expect(db.select().from(mappingHistory).all()).toEqual([])
    expect(db.select().from(auditLogs).all()).toMatchObject([
      { action: 'delete', note: '仕訳帳の取り込みを取り消したため' },
    ])
  })

  it('翌年の開始残高に写した補助科目も、取り消すと残らない', () => {
    const { id: batch } = run(file)
    syncCarryForward(db)
    undoJournalImport(db, batch)
    expect(years()).toEqual([])
    expect(
      db
        .select()
        .from(subAccounts)
        .all()
        .map((s) => s.name),
    ).not.toContain('青葉銀行')
  })

  it('人が入れた開始残高は、その年度と一緒に残す', () => {
    const { id: batch } = run(file)
    const fy2025 = db
      .select()
      .from(fiscalYears)
      .where(eq(fiscalYears.startDate, '2025-01-01'))
      .get()!
    upsertOpeningBalance(db, {
      fiscalYearId: fy2025.id,
      accountId: id('現金'),
      side: 'debit',
      amount: 30000,
    })
    syncCarryForward(db)
    undoJournalImport(db, batch)
    expect(years()).toEqual(['2025 open'])
    expect(
      db
        .select()
        .from(openingBalances)
        .all()
        .map((o) => o.amount),
    ).toEqual([30000])
    expect(run(file).years.map((y) => y.isNew)).toEqual([false, true])
  })
})

describe('もう使っている帳簿', () => {
  const add = (date: string, debit: string, credit: string, amount: number, description: string) =>
    createManualEntry(db, {
      entryDate: date,
      description,
      lines: [
        { side: 'debit', accountId: id(debit), amount },
        { side: 'credit', accountId: id(credit), amount },
      ],
    })

  it('同じ日・同じ科目・同じ金額の仕訳は、選ばないかぎり重ねて入れない', () => {
    createInitialFiscalYear(db, 2026)
    add('2026-05-01', '消耗品費', '現金', 1000, 'コピー用紙')
    add('2026-05-09', '会議費', '現金', 700, '打合せ')
    const file = csv(
      row(1, '2026/05/01', '消耗品費', '現金', 1000, '用紙'),
      row(2, '2026/05/01', '消耗品費', '現金', 1000, 'ペン'),
      row(3, '2026/05/20', '雑費', '現金', 90, '切手'),
    )
    expect(previewJournal(db, file, {}).reading).toMatchObject({
      total: 3,
      same: 1,
      count: 2,
      existing: 1,
    })
    expect(previewJournal(db, file, { keepSame: true }).reading).toMatchObject({
      same: 1,
      count: 3,
    })
    run(file)
    expect(entriesOf(2026).map((e) => e.description)).toEqual([
      'コピー用紙',
      'ペン',
      '打合せ',
      '切手',
    ])
  })

  it('締めた年度・離れた年・先の年の仕訳は取り込まない', () => {
    createInitialFiscalYear(db, 2025)
    executeRollover(db, 1)
    const file = csv(
      row(1, '2024/05/01', '雑費', '現金', 1),
      row(2, '2025/05/01', '雑費', '現金', 2),
      row(3, '2026/05/01', '雑費', '現金', 3),
      row(4, '2072/05/01', '雑費', '現金', 4),
    )
    expect(
      previewJournal(db, file, {}).reading!.years.map((y) => [y.year, y.state, y.chosen]),
    ).toEqual([
      [2024, 'before', false],
      [2025, 'closed', false],
      [2026, 'open', true],
      [2072, 'future', false],
    ])
    expect(run(file, { years: [2025, 2026] }).years).toEqual([
      { year: 2026, count: 1, isNew: false, filed: false },
    ])
    expect(years()).toEqual(['2025 closed', '2026 open'])
  })

  it('科目や取引先の入れ先は、これから取り込む仕訳に出てくるものだけを聞く', () => {
    createInitialFiscalYear(db, 2025)
    executeRollover(db, 1)
    const line = row(3, '2026/05/01', '雑費', '現金', 30, '鍵の複製', {
      debitPartner: '鍵のみどり',
    })
    const file = csv(
      row(1, '2025/05/01', '締めた年の科目', '現金', 2, '', { debitPartner: '去年の店' }),
      line,
    )
    const before = previewJournal(db, file, {}).reading!
    expect(before).toMatchObject({
      total: 2,
      count: 1,
      from: '2025-05-01',
      to: '2026-05-01',
      amount: 30,
      partners: ['鍵のみどり'],
    })
    expect(before.accounts.map((a) => a.name)).toEqual(['雑費', '現金'])
    expect(run(file).made.partners).toBe(1)
    // 続きの入ったファイルでは、前に取り込んだ分の入れ先は聞き直さない。
    const next = previewJournal(
      db,
      csv(line, row(4, '2026/06/01', '通信費', '現金', 50, '電話代')),
      {},
    ).reading!
    expect(next).toMatchObject({ known: 1, count: 1, partners: [] })
    expect(next.accounts.map((a) => a.name)).toEqual(['通信費', '現金'])
  })

  it('取引先の名前は、かなや法人格の書き方が違っても、1つの取引先にする', () => {
    createInitialFiscalYear(db, 2026)
    createCounterparty(db, { name: 'ヤマト運輸株式会社' })
    const file = csv(
      ...[
        'さくらインターネット',
        'サクラインターネット',
        '㈱さくらインターネット',
        'やまと運輸株式会社',
        'カフェみどり',
        'かふぇみどり',
      ].map((debitPartner, i) =>
        row(i + 1, `2026/05/0${i + 1}`, '通信費', '現金', 100 + i, `利用料${i}`, { debitPartner }),
      ),
    )
    expect(previewJournal(db, file, {}).reading!.partners).toEqual([
      'さくらインターネット',
      'カフェみどり',
    ])
    expect(run(file)).toMatchObject({ made: { partners: 2 } })
    const used = db
      .select({ name: counterparties.name })
      .from(journalLines)
      .innerJoin(counterparties, eq(journalLines.counterpartyId, counterparties.id))
      .orderBy(asc(journalLines.id))
      .all()
    expect(used.map((c) => c.name)).toEqual([
      'さくらインターネット',
      'さくらインターネット',
      'さくらインターネット',
      'ヤマト運輸株式会社',
      'カフェみどり',
      'カフェみどり',
    ])
  })

  it('使わないことにした取引先より、使っている取引先に入れる', () => {
    createInitialFiscalYear(db, 2026)
    const former = createCounterparty(db, { name: 'ミナト製作所' })
    mergeCounterparties(db, former, createCounterparty(db, { name: '株式会社ミナト製作所' }))
    run(
      csv(row(1, '2026/05/01', '売掛金', '売上高', 100, '部品', { debitPartner: 'ミナト製作所' })),
    )
    expect(
      db
        .select({ name: subAccounts.name })
        .from(subAccounts)
        .innerJoin(journalLines, eq(journalLines.subAccountId, subAccounts.id))
        .all(),
    ).toEqual([{ name: '株式会社ミナト製作所' }])
  })

  it('開始残高をまだ入れていなければ、前の年も足せる。入れてあれば断る', () => {
    createInitialFiscalYear(db, 2026)
    const file = csv(row(1, '2025/05/01', '雑費', '現金', 2))
    expect(previewJournal(db, file, {}).reading!.years).toEqual([
      { year: 2025, count: 1, state: 'new', chosen: true, filed: true },
    ])
    upsertOpeningBalance(db, {
      fiscalYearId: 1,
      accountId: id('現金'),
      side: 'debit',
      amount: 5000,
    })
    expect(previewJournal(db, file, {}).reading!.years).toEqual([
      { year: 2025, count: 1, state: 'opening', chosen: false, filed: null },
    ])
    expect(() => run(file)).toThrow('取り込む仕訳がありません')
  })

  it('入れ先の分からない科目は、選ぶまで取り込めない', () => {
    createInitialFiscalYear(db, 2026)
    const file = csv(
      row(1, '2026/05/01', '謎の科目', '現金', 2, 'なぞ', { debitTax: '課税仕入 10%' }),
    )
    expect(
      previewJournal(db, file, {}).reading!.accounts.find((a) => a.name === '謎の科目'),
    ).toMatchObject({ target: null, by: null, count: 1, debit: 2, credit: 0 })
    expect(() => run(file)).toThrow('「謎の科目」の入れ先を選んでください')
    run(file, { accounts: { 謎の科目: { kind: 'new', statementItemId: null } } })
    expect(brief(2026)).toEqual(['2026-05-01 なぞ: 借謎の科目 2 課税仕入 10%、貸現金 2 対象外'])
    // 作った科目の既定の税区分は、ファイルでいちばん多く使っていたもの。
    expect(listAccounts(db).find((a) => a.name === '謎の科目')).toMatchObject({
      reportType: 'PL',
      category: '経費',
      defaultTaxCategoryId: entriesOf(2026)[0].lines[0].taxCategoryId,
    })
  })

  it('補助科目・税区分の入れ先を選び直せる', () => {
    createInitialFiscalYear(db, 2026)
    db.insert(subAccounts)
      .values({
        accountId: id('普通預金'),
        name: '青葉銀行',
        linkedAccountRef: 'aoba',
        createdAt: '',
        updatedAt: '',
      })
      .run()
    const [own] = db.select().from(subAccounts).where(eq(subAccounts.name, '青葉銀行')).all()
    const file = csv(
      row(1, '2026/05/01', '雑費', '普通預金', 2, 'x', {
        creditSub: '青葉銀行 本店',
        debitTax: '課税仕入 5%',
      }),
    )
    const { reading } = previewJournal(db, file, {})
    // よく似た名前の口座が1つだけなら、それに入れる。
    expect(reading!.subs).toEqual([
      {
        account: '普通預金',
        name: '青葉銀行 本店',
        count: 1,
        accountId: id('普通預金'),
        subAccountId: own.id,
      },
    ])
    expect(reading!.taxes).toEqual([
      { name: '課税仕入 5%', count: 1, taxCategoryId: null, unknown: true },
    ])
    const out = previewJournal(db, file, { taxes: { '課税仕入 5%': null } }).reading!.taxes
    expect(out).toEqual([{ name: '課税仕入 5%', count: 1, taxCategoryId: null, unknown: true }])
    run(file, { subs: { 普通預金: { '青葉銀行 本店': null } } })
    expect(brief(2026)).toEqual([
      '2026-05-01 x: 借雑費 2 課税仕入 10%、貸普通預金/青葉銀行 本店 2 対象外',
    ])
  })

  it('取り消しても、もとからある仕訳・使っている科目・証憑を付けた仕訳は残る', () => {
    createInitialFiscalYear(db, 2026)
    const { id: batch } = run(
      csv(
        row(1, '2026/05/01', '諸会費', '現金', 100, 'a'),
        row(2, '2026/05/02', '諸会費', '現金', 200, 'b'),
        row(3, '2026/05/03', '雑費', '現金', 300, 'c'),
      ),
    )
    const [first, second] = entriesOf(2026)
    add('2026-06-01', '諸会費', '現金', 50, '手入力')
    db.insert(attachments)
      .values({
        targetType: 'journal_entry',
        targetId: first.id,
        fileName: '領収書.pdf',
        storagePath: 'x',
        uploadedAt: '',
      })
      .run()
    vi.advanceTimersByTime(60_000)
    updateEntry(db, second.id, {
      entryDate: '2026-05-02',
      description: 'b2',
      lines: second.lines.map((l) => ({
        side: l.side as 'debit',
        accountId: l.accountId,
        amount: l.amount,
      })),
    })
    expect(listJournalImports(db)).toMatchObject([{ count: 3, edited: 1 }])
    expect(undoJournalImport(db, batch)).toEqual({ removed: 2, kept: 1 })
    expect(entriesOf(2026).map((e) => e.description)).toEqual(['a', '手入力'])
    expect(listAccounts(db).map((a) => a.name)).toContain('諸会費')
    expect(years()).toEqual(['2026 open'])
    expect(listJournalImports(db)).toMatchObject([{ id: batch, count: 1 }])
  })
})

describe('科目の推測', () => {
  it('取り込んだ仕訳の摘要から、これから取り込む明細の科目を推測する', () => {
    createInitialFiscalYear(db, 2026)
    const { learned } = run(
      csv(
        row(1, '2026/05/27', '通信費', '普通預金', 3300, 'アオバツウシン', {
          creditSub: '青葉銀行',
        }),
        row(2, '2026/06/27', '通信費', '普通預金', 3300, 'アオバツウシン', {
          creditSub: '青葉銀行',
        }),
        row(3, '2026/06/28', '会議費', '楽天カード', 900, 'ミナトコーヒー'),
        row(4, '2026/06/28', '消耗品費', '楽天カード', 900, 'ナンデモヤ'),
        row(5, '2026/06/29', '雑費', '楽天カード', 900, 'ナンデモヤ'), // 毎回違う科目
        row(6, '2026/06/30', '雑費', '現金', 900, '手書きの支払い'), // 口座の明細ではない
      ),
    )
    expect(learned).toBe(2)
    const guess = counterGuesser(db, 'bank_ufj', 'x')
    const out = { amount: 3300, direction: 'out', txnDate: '2026-07-27' } as const
    expect(guess({ ...out, description: 'ｱｵﾊﾞﾂｳｼﾝ' })).toMatchObject({
      accountId: id('通信費'),
      reason: '取り込んだ仕訳帳と同じ科目（2回）',
      confidence: 'high',
    })
    expect(guess({ ...out, description: 'ミナトコーヒー' })).toMatchObject({
      accountId: id('会議費'),
      confidence: 'medium',
    })
    expect(guess({ ...out, direction: 'in', description: 'アオバツウシン' })).toMatchObject({
      confidence: 'medium',
    })
    expect(guess({ ...out, description: 'ナンデモヤ' })).toBeNull()
  })
})
