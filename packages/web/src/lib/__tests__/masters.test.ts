import { describe, expect, it } from 'vitest'
import type { Account, SubAccount, TaxCategory } from '../../api.js'
import { findOptions } from '../../ui/inputs.js'
import {
  accountOptions,
  findIn,
  NOTHING_RETIRED,
  usualTaxCategories,
  type Masters,
} from '../masters.js'

const tax = (
  id: number,
  code: string,
  direction: string,
  over: Partial<TaxCategory> = {},
): TaxCategory => ({
  id,
  code,
  label: code,
  taxability: 'taxable',
  direction,
  rate: 10,
  adjustment: 'none',
  simplifiedCategory: null,
  used: false,
  ...over,
})
const taxCategories = [
  tax(1, 'PUR_10', 'purchase'),
  tax(2, 'PUR_8', 'purchase', { rate: 8 }),
  tax(3, 'PUR_10_RET', 'purchase', { adjustment: 'return' }),
  tax(4, 'SALE_10', 'sale'),
  tax(5, 'SALE_10_C1', 'sale', { simplifiedCategory: '第1種' }),
  tax(6, 'SALE_10_C2', 'sale', { simplifiedCategory: '第2種' }),
  tax(7, 'OUT', 'none', { rate: null, taxability: 'out_of_scope' }),
  tax(8, 'OUT_PUR', 'purchase', { rate: null, taxability: 'out_of_scope' }),
]
const account = (id: number, section: string, defaultTaxCategoryId: number | null) =>
  ({ id, name: `科目${id}`, section, defaultTaxCategoryId }) as Account
const masters: Masters = {
  accounts: [
    account(1, '経費', 1),
    account(2, '売上原価', 7),
    account(3, '売上', 4),
    account(4, '売上', 5),
    account(5, '流動資産', 7),
    account(6, '固定資産', 1),
    account(7, '経費', 8),
  ],
  subAccounts: [],
  taxCategories,
  counterparties: [],
  departments: [],
  retired: NOTHING_RETIRED,
}
const codes = (accountId: number) =>
  usualTaxCategories(masters, { accountId, subAccountId: null }, '2026-05-01').map((t) => t.code)

describe('科目ごとの税区分の候補', () => {
  it('経費は仕入の側だけ。既定が対象外の科目でも同じ', () => {
    expect(codes(1)).toEqual(['PUR_10', 'PUR_8', 'OUT'])
    expect(codes(2)).toEqual(['PUR_10', 'PUR_8', 'OUT'])
  })

  it('対象外は、その科目の既定のほうを1つだけ出す', () => {
    expect(codes(7)).toEqual(['PUR_10', 'PUR_8', 'OUT_PUR'])
  })

  it('売上は売上の側だけ。事業区分は、既定が指定している科目でだけその区分を出す', () => {
    expect(codes(3)).toEqual(['SALE_10', 'OUT'])
    expect(codes(4)).toEqual(['SALE_10', 'SALE_10_C1', 'OUT'])
  })

  it('預金などは対象外だけ、買うと課税仕入になる資産は仕入の側', () => {
    expect(codes(5)).toEqual(['OUT'])
    expect(codes(6)).toEqual(['PUR_10', 'PUR_8', 'OUT'])
  })
})

describe('科目を、ふだんの言葉で探す', () => {
  const names: [name: string, reading: string, ...subs: string[]][] = [
    ['普通預金', 'ふつうよきん', '三菱UFJ銀行', '楽天銀行 事業用'],
    ['売掛金', 'うりかけきん'],
    ['仮払消費税', 'かりばらいしょうひぜい'],
    ['工具器具備品', 'こうぐきぐびひん'],
    ['事業主貸', 'じぎょうぬしかし', '源泉所得税'],
    ['未払金', 'みばらいきん'],
    ['預り金', 'あずかりきん', '所得税', '住民税'],
    ['未払消費税', 'みばらいしょうひぜい'],
    ['借入金', 'かりいれきん'],
    ['事業主借', 'じぎょうぬしかり'],
    ['租税公課', 'そぜいこうか'],
    ['消耗品費', 'しょうもうひんひ'],
  ]
  const chart = (used: Record<string, number> = {}): Masters => ({
    ...masters,
    accounts: names.map(
      ([name, searchKey], i) =>
        ({
          id: i + 1,
          name,
          searchKey,
          category: '',
          reportType: i < 10 ? 'BS' : 'PL',
          usedCount: used[name] ?? 0,
          isActive: true,
        }) as Account,
    ),
    subAccounts: names.flatMap(([, , ...subs], i) =>
      subs.map(
        (name, n) =>
          ({ id: (i + 1) * 100 + n, accountId: i + 1, name, isActive: true }) as SubAccount,
      ),
    ),
  })
  const find = (text: string, flow?: 'in' | 'out', used?: Record<string, number>) =>
    findOptions(accountOptions(chart(used), undefined, flow), text).map((o) => o.label)

  it('自分の税金や保険料は、従業員の分の預り金より先に事業主貸を出す', () => {
    for (const word of [
      '住民税',
      '所得税',
      'じゅうみんぜい',
      '国保',
      '生活費',
      '引き出し',
      '医療費',
      '予定納税',
    ])
      expect(find(word, 'out')[0], word).toBe('事業主貸')
    expect(find('住民税', 'out')).toEqual(['事業主貸', '預り金 ／ 住民税'])
    expect(find('住民税', 'out', { 預り金: 3 })[0]).toBe('預り金 ／ 住民税')
  })

  it('入金なら、個人のお金は事業主借', () => {
    expect(find('私用', 'in')).toEqual(['事業主借'])
    expect(find('私用', 'out')).toEqual(['事業主貸'])
    expect(find('じぎょうぬし', 'in')).toEqual(['事業主貸', '事業主貸 ／ 源泉所得税', '事業主借'])
  })

  it('使わないことにした科目は、候補には出さず、名前だけを引けるようにする', () => {
    const meeting = {
      id: 50,
      name: '会議費',
      searchKey: 'かいぎひ',
      category: '',
      reportType: 'PL',
      usedCount: 9,
      isActive: false,
    } as Account
    const branch = { id: 501, accountId: 1, name: '閉じた口座', isActive: false } as SubAccount
    const all = {
      ...chart(),
      retired: { ...NOTHING_RETIRED, accounts: [meeting], subAccounts: [branch] },
    }
    const options = accountOptions(all)
    expect(options.filter((o) => o.retired).map((o) => [o.key, o.label])).toEqual([
      ['1/501', '普通預金 ／ 閉じた口座'],
      ['50', '会議費'],
    ])
    expect(findIn(all, 'accounts', 50)?.name).toBe('会議費')
    expect(findIn(all, 'accounts', 51)).toBeUndefined()
  })

  it('消費税は、納めたときの租税公課が先。税込の帳簿で使わない仮払消費税は最後', () => {
    expect(find('消費税')).toEqual(['租税公課', '未払消費税', '仮払消費税'])
  })

  it('口座は、銀行の名前のつづりでも読みでも見つかる', () => {
    for (const text of ['ufj', 'UFJ', 'みつびし', 'mitsub'])
      expect(find(text), text).toEqual(['普通預金 ／ 三菱UFJ銀行'])
    expect(find('らくてん じぎょう')).toEqual(['普通預金 ／ 楽天銀行 事業用'])
  })

  it('読みがゆれても見つかる', () => {
    expect(find('みはらい')).toEqual(['未払金', '未払消費税'])
    expect(find('ぱそこん')).toEqual(['消耗品費', '工具器具備品'])
  })
})
