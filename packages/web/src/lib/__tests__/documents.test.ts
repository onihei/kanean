import { yen, type DocumentInput, type DocumentView } from '@kanean/shared'
import { describe, expect, it } from 'vitest'
import {
  daysOverdue,
  documentsInYear,
  dueText,
  headline,
  isBlank,
  lineAmount,
  mailText,
  moveLine,
  newLine,
  nextDraft,
  receiptText,
  statusLabel,
  toDraft,
  toInput,
  withIssueDate,
  withSaleDate,
  withSuggestion,
  withTermOf,
} from '../documents.js'

const input = (over: Partial<DocumentInput> = {}): DocumentInput => ({
  docType: 'invoice',
  docNo: '2026-001',
  counterpartyId: 1,
  honorific: '御中',
  subject: '保守 11月分',
  issueDate: '2026-11-30',
  dueDate: '2026-12-31',
  revenueRecognitionDate: '2026-11-30',
  lines: [{ description: '保守', quantity: 1, unit: '式', unitPrice: 100_000, taxRate: 10 }],
  ...over,
})
const view = (over: Partial<DocumentView> = {}): DocumentView =>
  ({
    id: 1,
    docType: 'invoice',
    docNo: '2026-001',
    status: 'issued',
    counterpartyName: '合同会社ルポ',
    honorific: '御中',
    subject: '保守',
    issueDate: '2026-11-30',
    dueDate: '2026-12-31',
    total: 110_000,
    withholdingTotal: 10_210,
    ...over,
  }) as DocumentView

describe('書類の編集', () => {
  it('金額だけの以前の明細は、数量1の単価として直せるようにする', () => {
    const draft = toDraft(
      input({ lines: [{ description: '一式', amount: 5_000 }, { description: '空' }] }),
    )
    expect(draft.lines).toMatchObject([
      { description: '一式', quantity: 1, unitPrice: 5_000 },
      { description: '空', quantity: 1, unitPrice: null },
    ])
    expect(draft.lines.map(lineAmount)).toEqual([5_000, null])
    expect(toInput(draft).lines[0]).not.toHaveProperty('key')
  })

  it('請求日を動かすと、支払期限は同じ約束のまま、取引日は同じ日だったときだけ動く', () => {
    expect(withIssueDate(toDraft(input()), '2026-12-31')).toMatchObject({
      issueDate: '2026-12-31',
      dueDate: '2027-01-31',
      revenueRecognitionDate: '2026-12-31',
    })
    expect(
      withIssueDate(toDraft(input({ revenueRecognitionDate: '2026-11-20' })), '2026-12-31'),
    ).toMatchObject({ dueDate: '2027-01-31', revenueRecognitionDate: '2026-11-20' })
    expect(withIssueDate(toDraft(input()), null)).toMatchObject({
      issueDate: null,
      dueDate: '2026-12-31',
    })
    // 取引先の支払条件（翌々月10日）を、いまの請求日に当てはめる。
    expect(
      withTermOf(toDraft(input()), { issueDate: '2026-12-28', dueDate: '2027-02-10' }),
    ).toMatchObject({ issueDate: '2026-11-30', dueDate: '2027-01-10' })
    expect(withTermOf(toDraft(input()), { issueDate: '2026-12-28', dueDate: null })).toMatchObject({
      dueDate: '2026-12-31',
    })
  })

  it('取引日が税率の変わる日をまたいだら、飲食料品の行だけ税率を合わせる', () => {
    const draft = toDraft(
      input({
        issueDate: '2027-03-31',
        revenueRecognitionDate: '2027-03-31',
        lines: [{ taxRate: 8 }, { taxRate: 10 }, { taxRate: 0 }],
      }),
    )
    expect(withIssueDate(draft, '2027-04-30').lines.map((l) => l.taxRate)).toEqual([1, 10, 0])
    expect(
      withSaleDate(withIssueDate(draft, '2027-04-30'), '2027-03-31').lines.map((l) => l.taxRate),
    ).toEqual([8, 10, 0])
  })

  it('候補を選ぶと、数量は残して内容と単価を入れる。飲食料品の税率はその日のもの', () => {
    const line = newLine({ quantity: 3, unit: '個' })
    const chosen = withSuggestion(
      line,
      {
        itemId: 2,
        description: '弁当',
        unitPrice: 1_000,
        unit: null,
        taxRate: 8,
        withholding: false,
      },
      '2027-04-01',
    )
    expect(chosen).toMatchObject({
      key: line.key,
      itemId: 2,
      description: '弁当',
      quantity: 3,
      unit: '個',
      unitPrice: 1_000,
      taxRate: 1,
    })
  })

  it('行を上下に動かす', () => {
    const lines = ['a', 'b', 'c'].map((description) => newLine({ description }))
    expect(moveLine(lines, 2, -1).map((l) => l.description)).toEqual(['a', 'c', 'b'])
    expect(moveLine(lines, 0, 1).map((l) => l.description)).toEqual(['b', 'a', 'c'])
  })

  it('件名も明細も書いていなければ白紙', () => {
    expect(isBlank(toDraft(input({ subject: null, lines: [{ quantity: 1 }] })))).toBe(true)
    expect(isBlank(toDraft(input({ subject: null })))).toBe(false)
  })
})

describe('書類の一覧', () => {
  it('請求書は源泉徴収後、見積書は源泉徴収前の額を出す', () => {
    expect(headline(view())).toBe(99_790)
    expect(headline(view({ docType: 'quote' }))).toBe(110_000)
  })

  it('入金待ちの請求書だけ、期限を過ぎた日数を出す', () => {
    expect(daysOverdue(view(), '2027-01-03')).toBe(3)
    expect(daysOverdue(view(), '2026-12-31')).toBe(0)
    expect(statusLabel(view(), '2027-01-03')).toEqual({ text: '3日超過', kind: 'error' })
    expect(statusLabel(view({ status: 'collected' }), '2027-01-03').text).toBe('入金済み')
    expect(statusLabel(view({ docType: 'quote' }), '2027-01-03').text).toBe('発行済み')
    expect([
      dueText('2027-01-05', '2027-01-03'),
      dueText('2027-01-03', '2027-01-03'),
      dueText('2027-01-01', '2027-01-03'),
    ]).toEqual(['あと2日', '今日まで', '2日超過'])
  })

  it('前の年度の片付いていない書類は持ち越し、翌年の日付のものは最も新しい年度に出す', () => {
    const y2025 = { startDate: '2025-01-01', endDate: '2025-12-31' }
    const y2026 = { startDate: '2026-01-01', endDate: '2026-12-31' }
    const docs = [
      view({ id: 1, issueDate: '2025-12-25' }),
      view({ id: 2, issueDate: '2025-12-25', status: 'collected' }),
      view({ id: 3, issueDate: '2025-12-25', docType: 'quote' }),
      view({ id: 4, issueDate: '2025-12-25', docType: 'quote', status: 'draft' }),
      view({ id: 5, issueDate: '2026-06-30', status: 'collected' }),
      view({ id: 6, issueDate: '2027-01-05', status: 'draft' }),
      view({ id: 7, issueDate: null, status: 'draft' }),
    ]
    expect(documentsInYear(docs, y2026, [y2025, y2026]).map((d) => d.id)).toEqual([1, 4, 5, 6, 7])
    expect(documentsInYear(docs, y2025, [y2025, y2026]).map((d) => d.id)).toEqual([1, 2, 3, 4])
  })
})

it('下書きを番号の順にたどり、最後の次は初めに戻る', () => {
  const docs = [
    view({ id: 3, docNo: '2026-045', status: 'draft' }),
    view({ id: 2, docNo: '2026-044', status: 'issued' }),
    view({ id: 1, docNo: '2026-043', status: 'draft' }),
  ]
  expect(nextDraft(docs, 1)?.id).toBe(3)
  expect(nextDraft(docs, 2)?.id).toBe(3)
  expect(nextDraft(docs, 3)?.id).toBe(1)
  expect(nextDraft(docs.slice(1), 1)).toBeUndefined()
})

it('入金は、引かれた手数料と、一緒に片付いた請求書を添えて読む', () => {
  expect(
    receiptText({
      amount: yen(110_000),
      withholding: yen(0),
      fee: yen(0),
      invoices: 1,
      from: 'here',
    }),
  ).toBe('110,000円が入りました')
  expect(
    receiptText({
      amount: yen(109_560),
      withholding: yen(0),
      fee: yen(440),
      invoices: 1,
      from: 'here',
    }),
  ).toBe('109,560円が入りました（振込手数料440円を引かれた額）')
  expect(
    receiptText({
      amount: yen(98_680),
      withholding: yen(10_880),
      fee: yen(440),
      invoices: 1,
      from: 'here',
    }),
  ).toBe('98,680円が入りました（源泉徴収10,880円と振込手数料440円を引かれた額）')
  expect(
    receiptText({
      amount: yen(440_000),
      withholding: yen(0),
      fee: yen(0),
      invoices: 3,
      from: 'here',
    }),
  ).toBe('ほか2枚の請求書と合わせて440,000円が入りました')
})

describe('送るメールの文面', () => {
  const issuer = {
    businessName: '青葉システムデザイン',
    ownerName: '青葉 みのり',
    phone: '03-0000-1234',
    email: null,
  } as Parameters<typeof mailText>[2]
  it('担当者がいれば担当者に宛てる', () => {
    const text = mailText(
      view(),
      { name: '合同会社ルポ', contactTitle: '経理部', contactName: '佐藤 花子' } as Parameters<
        typeof mailText
      >[1],
      issuer,
    )
    expect(text.split('\n').slice(0, 5)).toEqual([
      '合同会社ルポ',
      '経理部 佐藤 花子 様',
      '',
      'いつもお世話になっております。',
      '青葉システムデザイン 青葉 みのりです。',
    ])
    expect(text).toContain('「保守」の請求書をお送りします。')
    expect(text).toContain('ご請求金額　99,790円\nお支払期限　2026年12月31日')
    expect(text.endsWith('青葉システムデザイン\n青葉 みのり\nTEL 03-0000-1234')).toBe(true)
  })
  it('いなければ会社に敬称を付ける。期限の無い書類には書かない', () => {
    const text = mailText(
      view({ docType: 'receipt', dueDate: null, withholdingTotal: 0 }),
      { name: '合同会社ルポ' } as Parameters<typeof mailText>[1],
      issuer,
    )
    expect(text.startsWith('合同会社ルポ 御中\n')).toBe(true)
    expect(text).toContain('領収金額　110,000円\n\n青葉')
  })
})
