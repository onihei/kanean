import { describe, expect, it } from 'vitest'
import type { DraftView, EntryLineView, EntryView } from '../../api.js'
import {
  copyOf,
  draftInput,
  draftOf,
  draftProblem,
  emptyDraft,
  onDate,
  pairLines,
  partnersByRow,
  recallCounter,
  slipOf,
  type EntryDraft,
  type SideDraft,
} from '../entry.js'
import { NOTHING_RETIRED, type Masters } from '../masters.js'

let id = 0
const line = (over: Partial<EntryLineView>): EntryLineView => ({
  id: ++id,
  lineNo: 1,
  side: 'debit',
  accountId: 1,
  accountName: '',
  subAccountId: null,
  subAccountName: null,
  counterpartyId: null,
  counterpartyName: null,
  departmentId: null,
  departmentName: null,
  taxCategoryId: null,
  taxCategoryLabel: null,
  taxAmount: null,
  amount: 100,
  description: null,
  ...over,
})
const entry = (lines: EntryLineView[]): EntryView => ({
  ...({} as EntryView),
  id: 1,
  entryDate: '2026-04-01',
  description: '摘要',
  memo: null,
  slipNo: null,
  lines,
})
const side = (account: string | null, amount: number | null): SideDraft => ({
  account,
  amount,
  taxCategoryId: null,
  taxAmount: null,
  counterpartyId: null,
  departmentId: null,
  description: null,
  lineNo: null,
})
const draft = (...rows: [SideDraft, SideDraft][]): EntryDraft => ({
  ...emptyDraft('2026-04-01'),
  rows: rows.map(([debit, credit], key) => ({ key, debit, credit })),
})
const none = side(null, null)

describe('partnersByRow（仕訳帳に書き足す取引先）', () => {
  it('借方と貸方に同じ取引先が付いていても1度だけ書く', () => {
    const both = [
      line({ counterpartyName: '青葉不動産' }),
      line({ side: 'credit', counterpartyName: '青葉不動産' }),
    ]
    expect(partnersByRow(entry(both))).toEqual(['青葉不動産'])
  })

  it('補助科目か摘要で分かる名前は書かない', () => {
    const receivable = [
      line({ subAccountName: '株式会社ソラノワ', counterpartyName: '株式会社ソラノワ' }),
      line({ side: 'credit', counterpartyName: '株式会社ソラノワ' }),
    ]
    expect(partnersByRow(entry(receivable))).toEqual([''])
    expect(
      partnersByRow({
        ...entry([line({ counterpartyName: '青葉不動産' })]),
        description: '青葉不動産 家賃 4月分',
      }),
    ).toEqual([''])
  })

  it('支払先が何人もいる仕訳は、それぞれの行に書く', () => {
    const wages = [
      line({ counterpartyName: '佐藤' }),
      line({ counterpartyName: '鈴木' }),
      line({ side: 'credit' }),
    ]
    expect(partnersByRow(entry(wages))).toEqual(['佐藤', '鈴木'])
  })
})

describe('仕訳の入力', () => {
  it('借方と貸方を上から組にし、足りない側は空ける', () => {
    const [a, b, c] = [line({ side: 'credit' }), line({ side: 'debit' }), line({ side: 'debit' })]
    expect(pairLines([a, b, c])).toEqual([
      { debit: b, credit: a },
      { debit: c, credit: undefined },
    ])
  })

  it('登録できない理由を、直す場所がわかる言葉で返す', () => {
    expect(draftProblem(emptyDraft('2026-04-01'))).toBe('科目と金額を入れてください')
    expect(draftProblem({ ...draft([side('1', 100), side('2', 100)]), entryDate: '' })).toBe(
      '日付を入れてください',
    )
    expect(draftProblem(draft([side('1', 100), side(null, 100)]))).toBe(
      '貸方の科目を選んでください',
    )
    expect(draftProblem(draft([side('1', 100), side('2', 0)]))).toBe('貸方の金額を入れてください')
    expect(draftProblem(draft([side('1', 1100), side('2', 100)], [none, side('3', null)]))).toBe(
      '2行目の貸方の金額を入れてください',
    )
    expect(draftProblem(draft([side('1', 3000), side('2', 1000)]))).toBe(
      '借方と貸方が2,000円合っていません',
    )
    expect(draftProblem(draft([side('1', 300), side('2', 100)], [none, side('3', 200)]))).toBeNull()
  })

  it('直して登録しても、取込元の口座の行が1行目のまま変わらない', () => {
    const lines = [
      line({ lineNo: 1, side: 'credit', accountId: 10, subAccountId: 5 }),
      line({ lineNo: 2, side: 'debit', accountId: 20, taxCategoryId: 7, taxAmount: 9 }),
    ]
    const input = draftInput(draftOf(entry(lines)))
    expect(input.lines).toEqual([
      expect.objectContaining({ side: 'credit', accountId: 10, subAccountId: 5, amount: 100 }),
      expect.objectContaining({
        side: 'debit',
        accountId: 20,
        subAccountId: null,
        taxCategoryId: 7,
        taxAmount: 9,
      }),
    ])
  })

  it('空の行は送らず、空の文字は null で送る', () => {
    const input = draftInput({
      ...draft([side('1', 100), side('2', 100)], [none, none]),
      description: '  ',
      memo: ' メモ ',
    })
    expect(input).toMatchObject({ description: null, memo: 'メモ', slipNo: null })
    expect(input.lines).toHaveLength(2)
  })
})

describe('飲食料品の税率が変わる日', () => {
  const category = (id: number, rate: number) => ({
    id,
    code: `PUR_${rate}`,
    label: '',
    rate,
    direction: 'purchase',
    adjustment: 'none',
    simplifiedCategory: null,
    taxability: 'taxable',
  })
  const masters = {
    accounts: [
      { id: 1, name: '仕入高' },
      { id: 2, name: '新聞図書費' },
    ],
    subAccounts: [],
    taxCategories: [category(10, 10), category(8, 8), category(1, 1)],
    retired: NOTHING_RETIRED,
  } as unknown as Masters
  const taxed = (account: string, taxCategoryId: number, taxAmount: number | null = 7) => ({
    ...side(account, 100),
    taxCategoryId,
    taxAmount,
  })

  it('日付がその日をまたいだら、軽減税率の行だけを替えて税額を計算し直させる', () => {
    const before = {
      ...draft([taxed('1', 8), taxed('2', 8)], [taxed('1', 10), none]),
      entryDate: '2027-03-31',
    }
    const after = onDate(before, '2027-04-01', masters)
    expect(after.entryDate).toBe('2027-04-01')
    expect(
      after.rows.map((r) => [
        r.debit.taxCategoryId,
        r.debit.taxAmount,
        r.credit.taxCategoryId,
        r.credit.taxAmount,
      ]),
    ).toEqual([
      [1, null, 8, 7], // 新聞は 8% のまま
      [10, 7, null, null],
    ])
    expect(onDate(after, '2027-03-31', masters).rows[0].debit.taxCategoryId).toBe(8)
  })

  it('またがなければ、選んだ税区分を変えない', () => {
    const picked = { ...draft([taxed('1', 8), none]), entryDate: '2027-04-01' } // 経過措置で 8% を選んだ
    expect(onDate(picked, '2027-05-01', masters).rows).toBe(picked.rows)
  })

  it('過去の仕訳を写すときも、写した先の日付の税率にする', () => {
    const past = entry([line({ lineNo: 1, accountId: 1, taxCategoryId: 8, taxAmount: 7 })])
    const copy = copyOf(past, '2027-04-01', masters)
    expect(copy).toMatchObject({ entryDate: '2027-04-01', description: '摘要' })
    expect(copy.rows[0].debit).toMatchObject({ taxCategoryId: 1, taxAmount: null, lineNo: null })
  })
})

describe('取り込んだ仕訳に、過去の仕訳を写す', () => {
  const masters = {
    accounts: [],
    subAccounts: [],
    taxCategories: [],
    retired: NOTHING_RETIRED,
  } as unknown as Masters
  // 普通預金（10）から 46,200 円出た明細。相手の科目はまだ仮のもの（99）。
  const imported = draftOf(
    entry([
      line({ lineNo: 1, side: 'credit', accountId: 10, amount: 46_200 }),
      line({ lineNo: 2, accountId: 99, amount: 46_200 }),
    ]),
  )
  const lines = (d: EntryDraft) => draftInput(d).lines.map((l) => [l.side, l.accountId, l.amount])

  it('口座の行・日付・摘要は明細のまま、相手の科目だけを写し、金額は口座の動きに合わせる', () => {
    const past = {
      ...entry([
        line({ accountId: 20, amount: 88_000 }),
        line({ lineNo: 2, side: 'credit', accountId: 10, amount: 88_000 }),
      ]),
      description: '前の月の外注費',
    }
    const after = recallCounter(imported, past, masters)
    expect(after).toMatchObject({
      entryDate: imported.entryDate,
      description: imported.description,
    })
    expect(lines(after)).toEqual([
      ['credit', 10, 46_200],
      ['debit', 20, 46_200],
    ])
  })

  it('いくつかに分けた仕訳は、いちばん大きい行で合わせる', () => {
    const past = entry([
      line({ accountId: 20, amount: 100_000 }),
      line({ lineNo: 2, accountId: 30, amount: 440 }),
      line({ lineNo: 3, side: 'credit', accountId: 40, amount: 10_210 }),
      line({ lineNo: 4, side: 'credit', accountId: 10, amount: 90_230 }),
    ])
    const after = recallCounter(imported, past, masters)
    expect(lines(after)).toEqual([
      ['credit', 10, 46_200],
      ['debit', 20, 55_970],
      ['debit', 30, 440],
      ['credit', 40, 10_210],
    ])
    expect(draftProblem(after)).toBeNull()
  })

  it('確かめる一覧から分けて開いた伝票も、口座の行が1行目になる', () => {
    const d = {
      entryDate: '2026-12-24',
      description: 'フリコミ',
      lines: [line({ side: 'debit', accountId: 10, amount: 89_790 })],
    } as unknown as DraftView
    const slip = slipOf(d, [
      line({ lineNo: 2, side: 'credit', accountId: 50, amount: 100_000 }),
      line({ lineNo: 3, side: 'debit', accountId: 60, subAccountId: 7, amount: 10_210 }),
    ])
    expect(slip.description).toBe('フリコミ')
    expect(lines(slip)).toEqual([
      ['debit', 10, 89_790],
      ['credit', 50, 100_000],
      ['debit', 60, 10_210],
    ])
  })
})
