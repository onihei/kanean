import { describe, expect, it } from 'vitest'
import type { DocumentInput } from '@kanean/shared'
import type { DataDb } from '../../db/router.js'
import { updateBusinessSettings } from '../../masters/businessSettings.js'
import { createCounterparty } from '../../masters/counterparties.js'
import { checkDocument } from '../check.js'
import { createDocument } from '../documents.js'
import { invoice, line, openBook, useTempData } from './book.js'
import { updateTaxProfile } from '../../taxreturn/profile.js'

useTempData()

const problems = (db: DataDb, doc: DocumentInput, selfId?: number) =>
  checkDocument(db, doc, selfId).problems.map((p) => p.text)
const notes = (db: DataDb, doc: DocumentInput) => checkDocument(db, doc).notes.map((n) => n.text)
const customer = (db: DataDb, name = '株式会社ソラノワ'): number => createCounterparty(db, { name })

describe('発行する前の確認', () => {
  it('揃っていれば何も出ない', () => {
    const { db } = openBook()
    expect(
      checkDocument(db, invoice({ counterpartyId: customer(db), paymentInfo: '普通 1' })),
    ).toMatchObject({ problems: [], notes: [], totals: { total: 110_000 } })
  })

  it('書きかけのところを、直す順に挙げる', () => {
    const { db } = openBook()
    expect(problems(db, { docType: 'invoice', lines: [{ quantity: 1 }] })).toEqual([
      '宛先を選んでください',
      '番号を入れてください',
      '請求日を入れてください',
      '明細に金額を入れてください',
    ])
    expect(
      problems(
        db,
        invoice({
          counterpartyId: customer(db),
          lines: [line(100, { description: ' ' }), line(-500, { taxRate: 8 })],
        }),
      ),
    ).toEqual(['1行目の内容を入れてください', '値引きが、8%（軽減）の金額を超えています'])
  })

  it('同じ種類の書類で番号が重なったら知らせる。自分自身と、別の種類は数えない', () => {
    const { db } = openBook()
    const counterpartyId = customer(db)
    const id = createDocument(db, invoice({ counterpartyId }))
    expect(problems(db, invoice({ counterpartyId }))).toEqual([
      '番号 2026-001 は、別の請求書で使っています',
    ])
    expect(problems(db, invoice({ counterpartyId }), id)).toEqual([])
    expect(problems(db, invoice({ docType: 'quote', counterpartyId }))).toEqual([])
  })

  it('請求書は、取引日が開いている年度に無いと発行できない', () => {
    const { db } = openBook()
    const doc = invoice({
      counterpartyId: customer(db),
      issueDate: '2027-01-05',
      revenueRecognitionDate: '2027-01-05',
    })
    expect(problems(db, doc)[0]).toMatch(/まだ始めていない2027年度の日付です/)
    expect(problems(db, { ...doc, docType: 'quote' })).toEqual([])
  })

  it('税率1%は2027年4月から。それより後の8%は、確かめるように書く', () => {
    const { db } = openBook()
    const counterpartyId = customer(db)
    expect(
      problems(
        db,
        invoice({ docType: 'quote', counterpartyId, lines: [line(100, { taxRate: 1 })] }),
      ),
    ).toEqual(['税率1%は、2027年4月1日からの取引に使います'])
    expect(
      notes(
        db,
        invoice({
          docType: 'quote',
          counterpartyId,
          issueDate: '2027-04-01',
          dueDate: null,
          revenueRecognitionDate: null,
          lines: [line(100, { taxRate: 8 })],
        }),
      )[0],
    ).toMatch(/2027年4月から1%/)
  })

  it('輸出免税の行があれば、使える相手と残す書類を知らせる', () => {
    const { db } = openBook()
    const doc = invoice({
      counterpartyId: customer(db),
      paymentInfo: '普通 1',
      lines: [line(100_000, { taxRate: 0 })],
    })
    expect(notes(db, doc)).toEqual([expect.stringContaining('海外の相手')])
  })

  it('登録番号が無ければ、適格請求書にならないと知らせる。免税なら知らせない', () => {
    const { db, fiscalYearId } = openBook()
    const doc = invoice({ counterpartyId: customer(db), paymentInfo: '普通 1' })
    updateBusinessSettings(db, { invoiceRegNo: null })
    expect(checkDocument(db, doc).notes).toEqual([
      {
        text: '登録番号が設定に入っていないので、適格請求書（インボイス）になりません',
        settings: true,
      },
    ])
    updateTaxProfile(db, fiscalYearId, { taxMethod: 'exempt' })
    expect(notes(db, doc)).toEqual([])
  })

  it('発行者の名前が無いと発行できない。振込先と期限は、確かめるように書く', () => {
    const { db } = openBook()
    const doc = invoice({ counterpartyId: customer(db), paymentInfo: null, dueDate: '2026-03-01' })
    expect(notes(db, doc)).toEqual(['振込先が空です', '支払期限が、請求日より前です'])
    updateBusinessSettings(db, { businessName: null })
    expect(checkDocument(db, doc).problems).toEqual([
      { text: '発行する人の屋号か氏名が、設定に入っていません', settings: true },
    ])
  })

  it('5万円以上の領収書は、紙なら収入印紙が要ると知らせる', () => {
    const { db } = openBook()
    const receipt = (amount: number) =>
      notes(
        db,
        invoice({
          docType: 'receipt',
          counterpartyId: customer(db),
          dueDate: null,
          lines: [line(amount)],
        }),
      )
    expect(receipt(49_999)).toEqual([])
    expect(receipt(50_000)[0]).toMatch(/収入印紙/)
  })

  it('同じ月に同じ件名と金額の請求書があれば、二重に請求していないか確かめるように書く', () => {
    const { db } = openBook()
    const doc = invoice({
      counterpartyId: customer(db),
      subject: '保守 3月分',
      paymentInfo: '普通 1',
    })
    const id = createDocument(db, doc)
    const again = { ...doc, docNo: '2026-002' }
    expect(notes(db, again)).toEqual([
      '同じ月に、同じ件名と金額の請求書 2026-001（2026/03/31 付）があります',
    ])
    expect(checkDocument(db, doc, id).notes).toEqual([])
    expect(notes(db, { ...again, issueDate: '2026-04-30' })).toEqual([])
    expect(notes(db, { ...again, lines: [line(1)] })).toEqual([])
  })

  it('PDF の書体に無い文字は、宛先の名前からも見つけて知らせる', () => {
    const { db } = openBook()
    expect(
      notes(
        db,
        invoice({
          counterpartyId: customer(db, '𠮷野商店'),
          paymentInfo: '普通 1',
          remarks: '髙﨑①㈱ ok 🍎',
        }),
      ),
    ).toEqual(['「🍎」「𠮷」は PDF の書体に無く、□ になります。別の字に変えてください'])
  })
})
