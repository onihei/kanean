import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DbRouter, type DataDb } from '../../db/router.js'
import { seedDataPlane } from '../../db/data/seed.js'
import {
  accounts,
  fiscalYears,
  openingBalances,
  rawTransactions,
  subAccounts,
} from '../../db/data/schema.js'
import { syncCarryForward } from '../../closing/carryForward.js'
import { shiftOpening } from '../../closing/openingBalances.js'
import { openNextFiscalYear } from '../../closing/rollover.js'
import { confirmEntry, listDrafts } from '../../journal/confirm.js'
import { dropDuplicate } from '../../journal/duplicates.js'
import { withSuggestions } from '../../journal/draftSuggestions.js'
import { getEntry } from '../../journal/entries.js'
import { revertBulkEdit } from '../../journal/bulkEdit.js'
import { createManualEntry } from '../../journal/manualEntry.js'
import { registerService } from '../../masters/services.js'
import { bankImport } from '../bankImport.js'
import { importRows } from '../importer.js'
import { ignoreRawTransaction, restoreRawTransaction } from '../rawStatus.js'
import { adoptUnsplit, balanceBreak, reconcileBalances } from '../reconcile.js'
import { parseBankShinsei, parseBankUfj } from '../parsers/banks.js'
import { parseCardMufgVisa } from '../parsers/cardMufgVisa.js'

let tmp: string
const USER = 'u_reconcile'

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kanean-reconcile-'))
  process.env.DATA_DIR = tmp
})
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }))

function setup(): { db: DataDb; router: DbRouter } {
  const router = new DbRouter()
  const db = router.bookDb(USER)
  db.insert(fiscalYears)
    .values({
      startDate: '2026-01-01',
      endDate: '2026-12-31',
      status: 'open',
      createdAt: '2026-01-01T00:00:00Z',
    })
    .run()
  return { db, router }
}

const YEAR = { id: 1, startDate: '2026-01-01', endDate: '2026-12-31' }

const HEADER = '"日付","摘要","摘要内容","支払い金額","預かり金額","差引残高"'

describe('残高同期・突合（reconcileBalances）', () => {
  it('残高が連続して整合する取込は balanced（gap なし）', () => {
    const { db, router } = setup()
    const csv = [
      HEADER,
      '"2026/5/1","給与","","","300000","1300000"', // 入金300,000 → 残高1,300,000
      '"2026/5/2","家賃","","80000","","1220000"', // 出金80,000 → 1,300,000-80,000=1,220,000 ✓
      '"2026/5/3","売上入金","","","50000","1270000"', // 入金50,000 → 1,220,000+50,000=1,270,000 ✓
    ].join('\r\n')
    importRows(router, USER, {
      sourceType: 'bank_ufj',
      accountRef: 'ufj-1',
      rows: parseBankUfj(csv).rows,
    })

    const rep = reconcileBalances(db, YEAR)
    expect(rep.accounts).toHaveLength(1)
    const acc = rep.accounts[0]
    expect(acc.accountRef).toBe('ufj-1')
    expect(acc.rowCount).toBe(3)
    expect(acc.balanced).toBe(true)
    expect(acc.gaps).toHaveLength(0)
    expect(acc.lastBalance).toBe(1270000)
  })

  it('取りこぼし（中間取引の欠落）を残高の不連続として検知し差異額を出す', () => {
    const { db, router } = setup()
    // 5/1 出金1,000→残高9,000、5/3 出金200→残高9,300。本来は間に入金+500 があったはず。
    const csv = [
      HEADER,
      '"2026/5/1","A","","1000","","9000"',
      '"2026/5/3","C","","200","","9300"',
    ].join('\r\n')
    importRows(router, USER, {
      sourceType: 'bank_ufj',
      accountRef: 'ufj-1',
      rows: parseBankUfj(csv).rows,
    })

    const acc = reconcileBalances(db, YEAR).accounts[0]
    expect(acc.balanced).toBe(false)
    expect(acc.gaps).toHaveLength(1)
    const g = acc.gaps[0]
    expect(g.date).toBe('2026-05-03')
    expect(g.expectedPrevBalance).toBe(9500) // 5/3の出金200の前は9500で終わるはずが、取込内に見つからない
    expect(g.balance).toBe(9300)
    expect(g.delta).toBe(-200)
  })

  it('逆時系列CSV（同日を新しい順に列挙・残高が下に増える）でも誤検知しない（順序独立）', () => {
    const { db, router } = setup()
    // 真の順: 入金500→10500、出金200→10300、出金100→10200。新生CSVは新しい順に列挙されがち。
    const csv = [
      '"取引日","摘要","出金金額","入金金額","残高","メモ"',
      '"2026/05/01","C","100","","10200",""', // out 100 → 10200（pre 10300）
      '"2026/05/01","B","200","","10300",""', // out 200 → 10300（pre 10500）
      '"2026/05/01","A","","500","10500",""', // in 500 → 10500（pre 10000＝期首）
    ].join('\n')
    importRows(router, USER, {
      sourceType: 'bank_shinsei',
      accountRef: 'shinsei-1',
      rows: parseBankShinsei(csv).rows,
    })

    const acc = reconcileBalances(db, YEAR).accounts[0]
    expect(acc.balanced).toBe(true) // 旧実装（id順チェーン）では正常データを差異と誤検知していた
    expect(acc.gaps).toHaveLength(0)
  })

  it('クロスバッチの同日取引（後の取込が時系列上は先行する行を追加）でも誤検知しない', () => {
    const { db, router } = setup()
    // 真の順: 期首10000 → EARLY 出金50 → 9950 → LATE 出金150 → 9800。
    // バッチ1で LATE を先に取込、バッチ2で時系列上は先行する EARLY を後から取込。
    const late = [
      '"日付","摘要","摘要内容","支払い金額","預かり金額","差引残高"',
      '"2026/5/2","LATE","","150","","9800"',
    ].join('\r\n')
    const early = [
      '"日付","摘要","摘要内容","支払い金額","預かり金額","差引残高"',
      '"2026/5/2","EARLY","","50","","9950"',
    ].join('\r\n')
    importRows(router, USER, {
      sourceType: 'bank_ufj',
      accountRef: 'ufj-x',
      rows: parseBankUfj(late).rows,
    })
    importRows(router, USER, {
      sourceType: 'bank_ufj',
      accountRef: 'ufj-x',
      rows: parseBankUfj(early).rows,
    })

    const acc = reconcileBalances(db, YEAR).accounts[0]
    expect(acc.rowCount).toBe(2)
    expect(acc.balanced).toBe(true) // id順に依存せず残高チェーンで連結＝誤検知なし
    expect(acc.gaps).toHaveLength(0)
  })

  it('日跨ぎの取りこぼしを見逃さない（期首0→後日0復帰でも・残高チェーンは日付順を尊重）', () => {
    const { db, router } = setup()
    // 5/1 入金500→500（期首0）。5/2 出金300→0（本来は直前に -200 の取引があったはず）。
    // 値だけのマッチングだと期首pre 0 が 5/2行のpost 0 を予測元に消費して見逃す → 日付順で防ぐ。
    const d1 = [
      '"日付","摘要","摘要内容","支払い金額","預かり金額","差引残高"',
      '"2026/5/1","入金","","","500","500"',
    ].join('\r\n')
    const d2 = [
      '"日付","摘要","摘要内容","支払い金額","預かり金額","差引残高"',
      '"2026/5/2","出金","","300","","0"',
    ].join('\r\n')
    importRows(router, USER, {
      sourceType: 'bank_ufj',
      accountRef: 'ufj-z',
      rows: parseBankUfj(d1).rows,
    })
    importRows(router, USER, {
      sourceType: 'bank_ufj',
      accountRef: 'ufj-z',
      rows: parseBankUfj(d2).rows,
    })

    const acc = reconcileBalances(db, YEAR).accounts[0]
    expect(acc.balanced).toBe(false)
    expect(acc.gaps).toHaveLength(1)
    expect(acc.gaps[0].date).toBe('2026-05-02')
    expect(acc.gaps[0].expectedPrevBalance).toBe(300) // 5/2出金300の直前は300のはず（5/1は500で締め＝-200欠落）
  })

  it('残高列を持たない明細（カード等）は突合対象外（口座が出てこない）', () => {
    const { db, router } = setup()
    const cardCsv = [
      '"確定情報","お支払日","ご利用店名","ご利用日","支払回数","何回目","ご利用金額（円）","現地通貨額"',
      '"確定","2026年6月10日","店A","2026年5月5日","　１","","210",""',
    ].join('\r\n')
    importRows(router, USER, {
      sourceType: 'card_mufg_visa',
      accountRef: 'card-1',
      rows: parseCardMufgVisa(cardCsv).rows,
    })

    // カード行は balance=null なので突合対象外＝口座が出ない。
    expect(reconcileBalances(db, YEAR).accounts).toHaveLength(0)
    // ただし行自体は取り込まれている（balance は null）。
    const stored = db.select().from(rawTransactions).all()
    expect(stored).toHaveLength(1)
    expect(stored[0].balance).toBeNull()
  })
})

describe('明細の残高と帳簿の残高', () => {
  const start = () => {
    const { db, router } = setup()
    seedDataPlane(db)
    registerService(db, { serviceKey: 'bank_ufj' })
    const sub = db
      .select()
      .from(subAccounts)
      .all()
      .find((s) => s.linkedAccountRef === 'bank_ufj-1')!
    const row = (
      txnDate: string,
      direction: 'in' | 'out',
      amount: number,
      balance: number,
      description = `${txnDate} ${amount}`,
    ) => ({ txnDate, direction, amount, balance, description })
    const take = (...transactions: ReturnType<typeof row>[]) =>
      bankImport(router, USER, { accountRef: 'bank_ufj-1', transactions })
    const confirmAll = () => listDrafts(db, [1]).forEach((d) => confirmEntry(db, d.id))
    const manual = (entryDate: string, side: 'debit' | 'credit', amount: number) => {
      const other = accountId(db, '雑費')
      return createManualEntry(db, {
        entryDate,
        description: '手入力',
        lines: [
          { side, accountId: sub.accountId, subAccountId: sub.id, amount },
          { side: side === 'debit' ? 'credit' : 'debit', accountId: other, amount },
        ],
      })
    }
    const opening = (amount: number) =>
      db
        .insert(openingBalances)
        .values({
          fiscalYearId: 1,
          accountId: sub.accountId,
          subAccountId: sub.id,
          side: 'debit',
          amount,
        })
        .run()
    return {
      db,
      sub,
      row,
      take,
      confirmAll,
      manual,
      opening,
      report: () => reconcileBalances(db, YEAR).accounts[0],
    }
  }
  const accountId = (db: DataDb, name: string) =>
    db
      .select()
      .from(accounts)
      .all()
      .find((a) => a.name === name)!.id

  it('期首残高と全部の明細が帳簿に入っていれば、差が無い', () => {
    const t = start()
    t.opening(100000)
    t.take(t.row('2026-02-01', 'in', 5000, 105000), t.row('2026-02-10', 'out', 2000, 103000))
    // 確定前は、差がまるごと確認待ちの分だと分かる
    expect(t.report()).toMatchObject({
      label: '普通預金/三菱UFJ銀行',
      lastDate: '2026-02-10',
      lastBalance: 103000,
      bookBalance: 100000,
      draftAmount: 3000,
      differences: [],
    })
    t.confirmAll()
    expect(t.report()).toMatchObject({ bookBalance: 103000, draftAmount: 0, differences: [] })
  })

  it('期首残高が違えば、最初の明細より前からの差として出す', () => {
    const t = start()
    t.opening(80000)
    t.take(t.row('2026-02-01', 'in', 5000, 105000), t.row('2026-02-10', 'out', 2000, 103000))
    t.confirmAll()
    // 最初の明細が2月なので、1月の明細を取り込んでいないだけかもしれない。開始残高を直すとは言わない
    expect(t.report().differences).toEqual([
      {
        date: null,
        amount: 20000,
        cause: {
          kind: 'opening',
          firstDate: '2026-02-01',
          books: 80000,
          statement: 100000,
          fix: null,
        },
      },
    ])
  })

  it('年のはじめからの明細なら、開始残高を明細に合わせられる', () => {
    const t = start()
    t.take(t.row('2026-01-05', 'in', 5000, 105000))
    const [d] = t.report().differences
    expect(d).toEqual({
      date: null,
      amount: 100000,
      cause: { kind: 'opening', firstDate: '2026-01-05', books: 0, statement: 100000, fix: 'set' },
    })
    shiftOpening(t.db, 1, [{ accountId: t.sub.accountId, subAccountId: t.sub.id, delta: d.amount }])
    expect(t.report().differences).toEqual([])
  })

  it('口座をあとから足して、開始残高が補助科目なしに残っていれば、口座へ移すように言う', () => {
    const t = start()
    t.db
      .insert(openingBalances)
      .values({ fiscalYearId: 1, accountId: t.sub.accountId, side: 'debit', amount: 100000 })
      .run()
    t.take(t.row('2026-02-01', 'in', 5000, 105000))
    expect(t.report().differences[0].cause).toMatchObject({
      books: 0,
      statement: 100000,
      fix: 'unsplit',
    })
  })

  it('前の年度から引き継いだ開始残高は、明細と違っても合わせにいかない', () => {
    const t = start()
    t.db
      .insert(fiscalYears)
      .values({
        startDate: '2025-01-01',
        endDate: '2025-12-31',
        status: 'closed',
        createdAt: '2025-01-01T00:00:00Z',
      })
      .run()
    t.opening(80000)
    t.take(t.row('2026-01-05', 'in', 5000, 105000))
    expect(t.report().differences[0].cause).toMatchObject({ fix: null })
  })

  it('締めていない前の年度に確認待ちが残っていても、確定すれば合うなら、差があるとは言わない', () => {
    const t = start()
    t.opening(100000)
    t.take(t.row('2026-12-01', 'in', 5000, 105000), t.row('2026-12-20', 'out', 2000, 103000))
    confirmEntry(t.db, listDrafts(t.db, [1])[0].id)
    const next = openNextFiscalYear(t.db)
    t.take(t.row('2027-01-05', 'out', 1000, 102000))
    const of2027 = () => {
      syncCarryForward(t.db)
      return reconcileBalances(t.db, next).accounts[0]
    }
    // 開始残高（暫定）は 105,000。前の年度の確認待ち △2,000 と、この年度の △1,000 を確定すると合う。
    expect(of2027()).toMatchObject({
      lastBalance: 102000,
      bookBalance: 105000,
      draftAmount: -3000,
      earlierDrafts: -2000,
      differences: [],
    })
    confirmEntry(t.db, listDrafts(t.db, [1])[0].id)
    expect(of2027()).toMatchObject({
      bookBalance: 103000,
      draftAmount: -1000,
      earlierDrafts: 0,
      differences: [],
    })
  })

  it('手入力との二重記帳は、その日の差として出す（明細の無い日でも分かる）', () => {
    const t = start()
    t.opening(100000)
    t.take(
      t.row('2026-02-01', 'out', 5000, 95000),
      t.row('2026-02-10', 'out', 2000, 93000),
      t.row('2026-02-20', 'out', 1000, 92000),
    )
    t.confirmAll()
    const id = t.manual('2026-02-12', 'credit', 2000)
    expect(t.report()).toMatchObject({ lastBalance: 92000, bookBalance: 90000 })
    // 差とちょうど同じ額の、明細に無い仕訳を原因として名指しする
    expect(t.report().differences).toEqual([
      { date: '2026-02-12', amount: 2000, cause: { kind: 'entry', id, description: '手入力' } },
    ])
  })

  it('除外した明細も差として出す（口座の動きが帳簿に無い）', () => {
    const t = start()
    t.opening(100000)
    t.take(t.row('2026-02-01', 'out', 5000, 95000), t.row('2026-02-10', 'out', 2000, 93000))
    ignoreRawTransaction(t.db, 2)
    expect(t.report().differences).toEqual([
      {
        date: '2026-02-10',
        amount: -2000,
        cause: { kind: 'raw', id: 2, description: '2026-02-10 2000' },
      },
    ])
  })

  it('記帳日が数日ずれただけの取引は、差として数えない', () => {
    const t = start()
    t.opening(100000)
    t.take(
      t.row('2026-02-01', 'out', 5000, 95000),
      t.row('2026-02-10', 'out', 2000, 93000),
      t.row('2026-02-20', 'out', 1000, 92000),
    )
    ignoreRawTransaction(t.db, 2)
    t.manual('2026-02-08', 'credit', 2000)
    expect(t.report().differences).toEqual([])
  })

  it('同じ日に動いて元に戻った日も、終わりの残高が決まる', () => {
    const t = start()
    t.opening(100000)
    t.take(
      t.row('2026-02-01', 'out', 1000, 99000),
      t.row('2026-02-03', 'out', 500, 99000, '戻り後'),
      t.row('2026-02-03', 'in', 500, 99500, '入金'),
    )
    expect(t.report()).toMatchObject({ lastBalance: 99000, balanced: true, differences: [] })
  })

  describe('口座を追加する前に入れた仕訳（補助科目が無い）と重なる明細', () => {
    const early = (t: ReturnType<typeof start>, entryDate: string, amount: number) =>
      createManualEntry(t.db, {
        entryDate,
        description: '仕入 容器',
        lines: [
          { side: 'debit', accountId: accountId(t.db, '消耗品費'), amount },
          { side: 'credit', accountId: t.sub.accountId, amount },
        ],
      })
    const subOf = (t: ReturnType<typeof start>, entryId: number) =>
      getEntry(t.db, entryId).lines.find((l) => l.accountId === t.sub.accountId)!.subAccountId
    const setupTwo = () => {
      const t = start()
      t.opening(100000)
      const ids = [early(t, '2026-02-02', 5000), early(t, '2026-02-10', 2000)]
      t.take(
        t.row('2026-02-01', 'out', 5000, 95000),
        t.row('2026-02-10', 'out', 2000, 93000),
        t.row('2026-02-20', 'out', 1000, 92000),
      )
      return { t, ids }
    }

    it('確認待ちに重なりがあることを数える。確定すれば残高は合うが、二重になる', () => {
      const { t } = setupTwo()
      expect(t.report()).toMatchObject({ duplicateDrafts: 2, unsplitEntries: 0, differences: [] })
    })

    it('重なる明細を載せないと、仕訳のほうがその口座に入り、残高が合う。戻すと元どおり', () => {
      const { t, ids } = setupTwo()
      const drafts = withSuggestions(t.db, listDrafts(t.db, [1]))
      const dropped = drafts.slice(0, 2).map((d) => {
        if (d.suggestion?.kind !== 'recorded') throw new Error('重なりの候補が無い')
        return { rawId: d.rawId!, ...dropDuplicate(t.db, d.id, d.suggestion.entryId) }
      })
      expect(ids.map((id) => subOf(t, id))).toEqual([t.sub.id, t.sub.id])
      t.confirmAll()
      expect(t.report()).toMatchObject({
        lastBalance: 92000,
        bookBalance: 92000,
        differences: [],
        duplicateDrafts: 0,
        unsplitEntries: 0,
      })

      for (const { rawId, logIds } of dropped) {
        restoreRawTransaction(t.db, rawId)
        expect(revertBulkEdit(t.db, logIds)).toMatchObject({ skipped: [] })
      }
      expect(ids.map((id) => subOf(t, id))).toEqual([null, null])
    })

    it('載せないことにしたあとからでも、まとめて口座へ移せる', () => {
      const { t, ids } = setupTwo()
      ignoreRawTransaction(t.db, 1)
      ignoreRawTransaction(t.db, 2)
      t.confirmAll()
      expect(t.report().unsplitEntries).toBe(2)
      expect(t.report().differences).toMatchObject([
        { date: '2026-02-01', cause: { kind: 'unsplit', id: ids[0], description: '仕入 容器' } },
        { date: '2026-02-10', cause: { kind: 'unsplit', id: ids[1] } },
      ])
      expect(adoptUnsplit(t.db, YEAR, t.sub.id)).toHaveLength(2)
      expect(t.report()).toMatchObject({ bookBalance: 92000, unsplitEntries: 0, differences: [] })
    })

    it('ただ載せない明細に、同じ額の仕訳が無ければ、何も言わない', () => {
      const t = start()
      t.opening(100000)
      t.take(t.row('2026-02-01', 'out', 5000, 95000))
      ignoreRawTransaction(t.db, 1)
      expect(t.report()).toMatchObject({
        unsplitEntries: 0,
        differences: [{ cause: { kind: 'raw' } }],
      })
    })
  })
})

describe('取り込む前に、残高のつながりを見る（balanceBreak）', () => {
  const row = (txnDate: string, direction: 'in' | 'out', amount: number, balance: number) => ({
    txnDate,
    direction,
    amount,
    balance,
  })
  const known = [row('2026-01-05', 'in', 5000, 105000), row('2026-01-20', 'out', 2000, 103000)]

  it('続きの明細や、前の期間の明細は、そのまま取り込める', () => {
    expect(balanceBreak(known, [row('2026-02-01', 'out', 1000, 102000)])).toBeNull()
    expect(balanceBreak(known, [row('2025-12-20', 'in', 1000, 100000)])).toBeNull()
    expect(balanceBreak([], [row('2026-02-01', 'out', 1000, 2000)])).toBeNull()
  })

  it('抜けていた間の明細は、つながりが良くなるので取り込める', () => {
    const gap = [...known, row('2026-03-01', 'out', 500, 101500)]
    expect(balanceBreak(gap, [row('2026-02-01', 'out', 1000, 102000)])).toBeNull()
  })

  it('別の口座の明細は、つながらないところを返す', () => {
    expect(
      balanceBreak(known, [
        row('2026-02-03', 'in', 300, 412300),
        row('2026-02-10', 'out', 300, 412000),
      ]),
    ).toEqual({ date: '2026-01-20', balance: 103000, nextDate: '2026-02-03', nextBalance: 412000 })
  })

  it('同じ期間の、別の口座の明細でも分かる', () => {
    expect(
      balanceBreak(known, [
        row('2026-01-04', 'in', 300, 412300),
        row('2026-01-10', 'out', 300, 412000),
      ]),
    ).toEqual({ date: '2026-01-04', balance: 412300, nextDate: '2026-01-05', nextBalance: 100000 })
  })

  it('間の明細が抜けているときも、抜けたところを返す', () => {
    expect(balanceBreak(known, [row('2026-03-01', 'out', 500, 90000)])).toEqual({
      date: '2026-01-20',
      balance: 103000,
      nextDate: '2026-03-01',
      nextBalance: 90500,
    })
  })
})
