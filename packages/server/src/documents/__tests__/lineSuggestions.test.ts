import { expect, it } from 'vitest'
import { createCounterparty } from '../../masters/counterparties.js'
import { createItem } from '../../masters/items.js'
import { createDocument, voidDocument } from '../documents.js'
import { suggestLines } from '../lineSuggestions.js'
import { invoice, line, openBook, useTempData } from './book.js'

useTempData()

it('その取引先の明細、品目、ほかの明細の順。同じ内容は新しい単価だけにする', () => {
  const { db } = openBook()
  const counterpartyId = createCounterparty(db, { name: '株式会社ソラノワ' })
  createItem(db, { name: '画面設計', unitPrice: 60_000, unit: '人日', taxRate: 10 })
  createDocument(
    db,
    invoice({
      issueDate: '2026-01-31',
      lines: [line(50_000, { description: '撮影' }), line(1, { description: '月額保守' })],
    }),
  )
  createDocument(
    db,
    invoice({
      issueDate: '2026-02-28',
      counterpartyId,
      lines: [line(280_000, { description: '月額保守' })],
    }),
  )
  createDocument(
    db,
    invoice({
      issueDate: '2026-03-31',
      counterpartyId,
      lines: [
        line(300_000, { description: '月額保守', unit: '式', withholding: true }),
        line(0, { description: null }),
      ],
    }),
  )
  voidDocument(
    db,
    createDocument(
      db,
      invoice({ counterpartyId, lines: [line(9, { description: '消した明細' })] }),
    ),
  )
  expect(suggestLines(db, counterpartyId)).toEqual([
    {
      itemId: null,
      description: '月額保守',
      unitPrice: 300_000,
      unit: '式',
      taxRate: 10,
      withholding: true,
    },
    {
      itemId: expect.any(Number),
      description: '画面設計',
      unitPrice: 60_000,
      unit: '人日',
      taxRate: 10,
      withholding: false,
    },
    {
      itemId: null,
      description: '撮影',
      unitPrice: 50_000,
      unit: null,
      taxRate: 10,
      withholding: false,
    },
  ])
})
