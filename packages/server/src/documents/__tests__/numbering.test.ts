import { describe, expect, it } from 'vitest'
import { createDocument } from '../documents.js'
import { docNoOn, nextDocNo, nextNumber } from '../numbering.js'
import { invoice, openBook, useTempData } from './book.js'

useTempData()

describe('次の番号', () => {
  const next = (last: string | null, date = '2026-12-27') => nextNumber(last, date)

  it('はじめての書類は、年と3桁の連番', () => expect(next(null)).toBe('2026-001'))
  it('末尾の数字を進め、桁数を保つ', () => {
    expect(next('2026-041')).toBe('2026-042')
    expect(next('INV-0099')).toBe('INV-0100')
    expect(next('A-999')).toBe('A-1000')
    expect(next('87')).toBe('88')
  })
  it('番号の年や年月が日付と違えば、直して1から', () => {
    expect(next('2025-118')).toBe('2026-001')
    expect(next('INV-202611-03')).toBe('INV-202612-01')
    expect(next('2026-11-03')).toBe('2026-12-01')
    expect(next('2026/11/3')).toBe('2026/12/1')
  })
  it('年が続けて書いてある番号（20261242）は、全体を1つの数として進める', () => {
    expect(next('20261242')).toBe('20261243')
  })
  it('数字で終わらない番号には枝番を付ける', () => expect(next('2026-A')).toBe('2026-A-2'))
})

describe('書類の日付と番号', () => {
  it('年をまたいだら、その年の番号にする。もとの年へ戻せば、その年の続きになる', () => {
    const { db } = openBook()
    for (const docNo of ['2026-043', '2026-044']) createDocument(db, invoice({ docNo }))
    expect(docNoOn(db, 'invoice', '2026-045', '2026-12-31')).toBe('2026-045')
    expect(docNoOn(db, 'invoice', '2026-045', '2027-01-05')).toBe('2027-001')
    createDocument(db, invoice({ docNo: '2027-001' }))
    expect(docNoOn(db, 'invoice', '2027-001', '2026-12-31')).toBe('2026-045')
    expect(nextDocNo(db, 'invoice', '2027-01-10')).toBe('2027-002')
  })
  it('年の入っていない番号は、日付を変えてもそのままにする', () => {
    const { db } = openBook()
    expect(docNoOn(db, 'invoice', 'INV-0087', '2027-01-05')).toBe('INV-0087')
    expect(docNoOn(db, 'invoice', '見積A', '2027-01-05')).toBe('見積A')
  })
})
