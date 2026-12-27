import type { DocumentType } from '@kanean/shared'
import { describe, expect, it } from 'vitest'
import type { DataDb } from '../../db/router.js'
import { createCounterparty } from '../../masters/counterparties.js'
import { createDocument, setDocumentStatus } from '../documents.js'
import { collectPayment, issueInvoice } from '../invoicing.js'
import { shiftMonthNames } from '@kanean/shared'
import { nextIssueDate, prefillDocument, type PrefillOptions } from '../prefill.js'
import { invoice, line, openBook, useTempData } from './book.js'

useTempData()

describe('前回の続きの日付', () => {
  it('毎月の同じ日を保つ。月末は月末のまま', () => {
    expect(nextIssueDate('2026-11-30', '2026-12-27')).toBe('2026-12-31')
    expect(nextIssueDate('2026-11-30', '2027-01-04')).toBe('2026-12-31')
    expect(nextIssueDate('2026-11-25', '2026-12-27')).toBe('2026-12-25')
  })
  it('間が空いていれば、直近の回に合わせる。近い回が無ければ今日にする', () => {
    expect(nextIssueDate('2026-08-31', '2026-12-27')).toBe('2026-12-31')
    expect(nextIssueDate('2026-12-20', '2026-12-27')).toBe('2026-12-27')
  })
})

describe('「11月分」のような月を進める', () => {
  it('月を進め、年が書いてあれば年もまたぐ', () => {
    expect(shiftMonthNames('保守（11月分）', 1)).toBe('保守（12月分）')
    expect(shiftMonthNames('保守（12月分）', 1)).toBe('保守（1月分）')
    // 請求日を前の月へ直したとき
    expect(shiftMonthNames('保守（1月分）', -1)).toBe('保守（12月分）')
    expect(shiftMonthNames('保守費用（2027年2月分）', -14)).toBe('保守費用（2025年12月分）')
    // 和暦・空白・全角・年をまたぐ範囲
    expect(shiftMonthNames('サーバー保守 令和8年12月分', 1)).toBe('サーバー保守 令和9年1月分')
    expect(shiftMonthNames('校正 2026年 12月分', 1)).toBe('校正 2027年 1月分')
    expect(shiftMonthNames('相談対応 １２月分', 1)).toBe('相談対応 １月分')
    expect(shiftMonthNames('顧問料（２０２６年１２月分）', 1)).toBe('顧問料（２０２７年１月分）')
    expect(shiftMonthNames('運用 2026年12月〜2027年1月分', 1)).toBe('運用 2027年1月〜2027年2月分')
    expect(shiftMonthNames('2026/09月分・26年09月度', 1)).toBe('2026/10月分・26年10月度')
    expect(shiftMonthNames('R8.12月分', 1)).toBe('R9.1月分')
    expect(shiftMonthNames('2026年12月分 運用', 1)).toBe('2027年1月分 運用')
    expect(shiftMonthNames('12月度 顧問料', 2)).toBe('2月度 顧問料')
    expect(shiftMonthNames('原稿料 11・12月号', 2)).toBe('原稿料 1・2月号')
    expect(shiftMonthNames('2026年10月〜12月分', 3)).toBe('2027年1月〜3月分')
  })
  it('日付や期間の月、月でない数はそのままにする', () => {
    expect(shiftMonthNames('12月10日の打合せ分', 1)).toBe('12月10日の打合せ分')
    expect(shiftMonthNames('13月分', 1)).toBe('13月分')
    expect(shiftMonthNames('12か月分', 1)).toBe('12か月分')
  })
})

describe('新しい書類の下書き', () => {
  const TODAY = '2026-12-27'
  const prefill = (db: DataDb, docType: DocumentType, from: PrefillOptions = {}, today = TODAY) =>
    prefillDocument(db, docType, from, today).document

  it('はじめての請求書は、今日の日付・翌月末の期限・設定の振込先で始まる', () => {
    const { db } = openBook()
    expect(prefill(db, 'invoice', {})).toMatchObject({
      docNo: '2026-001',
      counterpartyId: null,
      honorific: '御中',
      issueDate: TODAY,
      revenueRecognitionDate: TODAY,
      dueDate: '2027-01-31',
      paymentInfo: 'みなと銀行 普通 1234567',
      lines: [{ quantity: 1, unitPrice: null, taxRate: 10 }],
    })
  })

  it('取引先を選ぶと前回の請求書を写し、番号・日付・期限・「N月分」を次の回に進める', () => {
    const { db } = openBook()
    const counterpartyId = createCounterparty(db, { name: '株式会社ソラノワ' })
    const last = createDocument(
      db,
      invoice({
        docNo: '2026-041',
        counterpartyId,
        subject: '保守（2026年11月分）',
        issueDate: '2026-11-30',
        dueDate: '2026-12-31',
        revenueRecognitionDate: '2026-11-30',
        remarks: '手数料はご負担ください',
        memo: '内輪のメモ',
        lines: [line(300_000, { description: '保守 11月分', unit: '式' })],
      }),
    )
    issueInvoice(db, last)
    // 書きかけのものは手本にしない
    createDocument(db, invoice({ docNo: '2026-042', counterpartyId, subject: '書きかけ' }))
    expect(prefill(db, 'invoice', { counterpartyId })).toMatchObject({
      docNo: '2026-043',
      subject: '保守（2026年12月分）',
      issueDate: '2026-12-31',
      dueDate: '2027-01-31',
      revenueRecognitionDate: '2026-12-31',
      remarks: '手数料はご負担ください',
      memo: null,
      convertedFromId: null,
      lines: [
        { description: '保守 12月分', quantity: 1, unit: '式', unitPrice: 300_000, taxRate: 10 },
      ],
    })
    expect(prefillDocument(db, 'invoice', { counterpartyId }, TODAY).copiedFrom).toEqual({
      id: last,
      docNo: '2026-041',
      issueDate: '2026-11-30',
    })
  })

  it('期限は取引先の支払条件、無ければ前回の間隔に合わせる', () => {
    const { db } = openBook()
    const terms = createCounterparty(db, {
      name: '条件あり',
      paymentTermMonth: '2',
      paymentTermDay: '10',
      honorific: '様',
    })
    expect(prefill(db, 'invoice', { counterpartyId: terms })).toMatchObject({
      dueDate: '2027-02-10',
      honorific: '様',
    })
    const plain = createCounterparty(db, { name: '条件なし' })
    issueInvoice(
      db,
      createDocument(
        db,
        invoice({ counterpartyId: plain, issueDate: '2026-11-30', dueDate: '2027-01-31' }),
      ),
    )
    expect(prefill(db, 'invoice', { counterpartyId: plain })).toMatchObject({
      issueDate: '2026-12-31',
      dueDate: '2027-02-28',
    })
  })

  it('見積書から請求書を作る。もとの書類につなぎ、番号と日付は新しくする', () => {
    const { db } = openBook()
    const quote = createDocument(
      db,
      invoice({
        docType: 'quote',
        docNo: 'Q-7',
        subject: '改修（3月分）',
        remarks: '有効期限は1か月です',
      }),
    )
    setDocumentStatus(db, [quote], 'issued')
    expect(prefill(db, 'invoice', { fromId: quote })).toMatchObject({
      convertedFromId: quote,
      docNo: '2026-001',
      issueDate: TODAY,
      subject: '改修（3月分）',
      remarks: null,
      lines: [{ unitPrice: 100_000 }],
    })
  })

  it('納品書から作る請求書は、納品した日の売上にする', () => {
    const { db } = openBook()
    const delivery = createDocument(db, invoice({ docType: 'delivery', issueDate: '2026-12-10' }))
    expect(prefill(db, 'invoice', { fromId: delivery })).toMatchObject({
      issueDate: TODAY,
      revenueRecognitionDate: '2026-12-10',
    })
  })

  it('請求書から作る領収書は、入金した日の日付にする', () => {
    const { db } = openBook()
    const id = createDocument(db, invoice())
    issueInvoice(db, id)
    collectPayment(db, { documentId: id, paymentDate: '2026-04-28' })
    expect(prefill(db, 'receipt', { fromId: id })).toMatchObject({
      convertedFromId: id,
      issueDate: '2026-04-28',
      dueDate: null,
      revenueRecognitionDate: null,
      paymentInfo: null,
    })
  })

  it('飲食料品の税率が変わる日をまたいだら、軽減税率の行を1%にする', () => {
    const { db } = openBook()
    const from = createDocument(
      db,
      invoice({ issueDate: '2027-03-31', lines: [line(1000, { taxRate: 8 }), line(1000)] }),
    )
    expect(
      prefill(db, 'invoice', { fromId: from }, '2027-04-28').lines.map((l) => l.taxRate),
    ).toEqual([1, 10])
  })
})
