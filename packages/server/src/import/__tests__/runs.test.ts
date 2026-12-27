import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { addAttachment, listAttachments } from '../../attachments/service.js'
import { attachmentDir } from '../../config.js'
import { attachments, fiscalYears, journalEntries, rawTransactions } from '../../db/data/schema.js'
import { seedDataPlane } from '../../db/data/seed.js'
import { DbRouter } from '../../db/router.js'
import { confirmEntry, listDrafts } from '../../journal/confirm.js'
import { registerService } from '../../masters/services.js'
import { bankImport } from '../bankImport.js'
import { listImportRuns, undoImport } from '../runs.js'
import { linkTransfer, unlinkTransfer } from '../settlement.js'

const BOOK = '01ARZ3NDEKTSV4RRFFQ69G5FAV'
let tmp: string
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kanean-runs-'))
  process.env.DATA_DIR = tmp
})
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }))

function start() {
  const router = new DbRouter()
  const db = router.bookDb(BOOK)
  seedDataPlane(db)
  db.insert(fiscalYears)
    .values({
      startDate: '2026-01-01',
      endDate: '2026-12-31',
      status: 'open',
      createdAt: '2026-01-01T00:00:00Z',
    })
    .run()
  registerService(db, { serviceKey: 'bank_ufj' })
  registerService(db, { serviceKey: 'bank_shinsei' })
  const take = (
    accountRef: string,
    ...rows: [date: string, direction: 'in' | 'out', amount: number, description: string][]
  ) =>
    bankImport(router, BOOK, {
      accountRef,
      fileName: `${accountRef}.csv`,
      transactions: rows.map(([txnDate, direction, amount, description]) => ({
        txnDate,
        direction,
        amount,
        description,
      })),
    })
  const left = () =>
    db
      .select({ text: rawTransactions.description, status: rawTransactions.status })
      .from(rawTransactions)
      .all()
  return { db, take, left }
}

describe('口座の取り込みの一覧', () => {
  it('新しい順に、期間と件数、確定した件数を返す。1件も入らなかった取り込みは出さない', () => {
    const { db, take } = start()
    take('bank_ufj-1', ['2026-01-10', 'out', 500, 'ア'], ['2026-01-20', 'out', 700, 'イ'])
    take('bank_ufj-1', ['2026-01-20', 'out', 700, 'イ'])
    take('bank_ufj-1', ['2026-02-03', 'in', 900, 'ウ'])
    take('bank_shinsei-1', ['2026-02-03', 'in', 100, 'エ'])
    confirmEntry(db, listDrafts(db, [1])[0].id)
    expect(listImportRuns(db, 'bank_ufj-1')).toMatchObject([
      { fileName: 'bank_ufj-1.csv', count: 1, from: '2026-02-03', to: '2026-02-03', confirmed: 0 },
      { count: 2, from: '2026-01-10', to: '2026-01-20', confirmed: 1 },
    ])
  })
})

describe('取り込みの取り消し', () => {
  it('明細と、そこから作った仕訳（確定したものも）を消し、同じ明細をもう一度取り込める', () => {
    const { db, take, left } = start()
    take('bank_ufj-1', ['2026-01-10', 'out', 500, 'ア'])
    const { batchId } = take(
      'bank_ufj-1',
      ['2026-02-03', 'in', 900, 'イ'],
      ['2026-02-05', 'out', 300, 'ウ'],
    )
    confirmEntry(db, listDrafts(db, [1]).at(-1)!.id)
    undoImport(db, BOOK, batchId)
    expect(left().map((r) => r.text)).toEqual(['ア'])
    expect(db.select().from(journalEntries).all()).toHaveLength(1)
    expect(take('bank_ufj-1', ['2026-02-03', 'in', 900, 'イ'])).toMatchObject({ acceptedRows: 1 })
    expect(() => undoImport(db, BOOK, batchId)).toThrow('その取り込みは、もうありません')
  })

  it('振替にまとめた相手の口座の明細は、確認待ちに戻す', () => {
    const { db, take, left } = start()
    take('bank_ufj-1', ['2026-01-10', 'out', 5000, 'フリコミ'])
    const { batchId } = take('bank_shinsei-1', ['2026-01-10', 'in', 5000, 'ニユウキン'])
    confirmEntry(db, linkTransfer(db, 1, 2))
    undoImport(db, BOOK, batchId)
    expect(left()).toEqual([{ text: 'フリコミ', status: 'journalized' }])
    expect(listDrafts(db, [1]).map((d) => d.description)).toEqual(['フリコミ'])
  })

  it('振替にまとめた2つの明細の証憑は、まとめるのをやめると、それぞれの明細に戻る', () => {
    const { db, take } = start()
    const { batchId } = take('bank_ufj-1', ['2026-01-10', 'out', 5000, 'フリコミ'])
    take('bank_shinsei-1', ['2026-01-10', 'in', 5000, 'ニユウキン'])
    const attach = (at: number, fileName: string) =>
      addAttachment(db, BOOK, {
        entryId: listDrafts(db, [1])[at].id,
        fileName,
        contentType: 'application/pdf',
        bytes: Buffer.from('%PDF-1.4'),
      })
    attach(0, '出金.pdf')
    attach(1, '入金.pdf')
    const files = () =>
      listDrafts(db, [1]).map((d) => [
        d.description,
        listAttachments(db, d.id).map((a) => a.fileName),
      ])
    const before = files()
    expect(before).toEqual([
      ['フリコミ', ['出金.pdf']],
      ['ニユウキン', ['入金.pdf']],
    ])
    linkTransfer(db, 1, 2)
    unlinkTransfer(db, 1)
    expect(files()).toEqual(before)
    // 片方の取り込みを取り消しても、もう片方の明細の証憑は残る。
    confirmEntry(db, linkTransfer(db, 1, 2))
    undoImport(db, BOOK, batchId)
    expect(files()).toEqual([['ニユウキン', ['入金.pdf']]])
    expect(fs.readdirSync(attachmentDir(BOOK))).toHaveLength(1)
  })

  it('付けた証憑も消える', () => {
    const { db, take } = start()
    const { batchId } = take('bank_ufj-1', ['2026-01-10', 'out', 500, 'ア'])
    addAttachment(db, BOOK, {
      entryId: listDrafts(db, [1])[0].id,
      fileName: 'a.pdf',
      contentType: 'application/pdf',
      bytes: Buffer.from('%PDF-1.4'),
    })
    expect(fs.readdirSync(attachmentDir(BOOK))).toHaveLength(1)
    undoImport(db, BOOK, batchId)
    expect(db.select().from(attachments).all()).toEqual([])
    expect(fs.readdirSync(attachmentDir(BOOK))).toEqual([])
  })
})
