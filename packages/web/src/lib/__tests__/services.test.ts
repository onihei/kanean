import { describe, expect, it } from 'vitest'
import type { Account, SubAccount } from '../../api.js'
import { NOTHING_RETIRED, type Masters } from '../masters.js'
import { openAccounts, sameService } from '../services.js'

const account = (id: number, name: string) => ({ id, name }) as Account
const sub = (
  id: number,
  accountId: number,
  name: string,
  over: Partial<SubAccount> = {},
): SubAccount => ({
  id,
  accountId,
  name,
  defaultTaxCategoryId: null,
  counterpartyId: null,
  linkedAccountRef: null,
  isActive: true,
  ...over,
})
const masters = (...subAccounts: SubAccount[]): Masters => ({
  accounts: [
    account(1, '普通預金'),
    account(2, '当座預金'),
    account(3, '未払金'),
    account(4, '現金'),
  ],
  subAccounts,
  taxCategories: [],
  counterparties: [],
  departments: [],
  retired: NOTHING_RETIRED,
})
const names = (subs: SubAccount[], kind: 'bank' | 'card' | 'ec', ...of: string[]) =>
  sameService(openAccounts(masters(...subs), kind), of, kind).map((s) => s.name)

describe('追加する銀行・カードと同じ、帳簿の補助科目', () => {
  it('預金はどの科目でも続きにできる。もうつないである口座と、現金は除く', () => {
    const subs = [
      sub(1, 1, '楽天銀行'),
      sub(2, 2, '五反田支店'),
      sub(3, 1, '三菱UFJ銀行', { linkedAccountRef: 'bank_ufj-1' }),
      sub(4, 4, '小口現金'),
      sub(5, 3, '楽天カード'),
    ]
    expect(openAccounts(masters(...subs), 'bank').map((s) => s.name)).toEqual([
      '楽天銀行',
      '五反田支店',
    ])
    expect(openAccounts(masters(...subs), 'card').map((s) => s.name)).toEqual(['楽天カード'])
  })

  it('ぴったり同じ名前があれば、それだけ。全角と半角の違いは見ない', () => {
    expect(
      names([sub(1, 1, '楽天銀行（貯蓄）'), sub(2, 1, '楽天銀行')], 'bank', '楽天銀行'),
    ).toEqual(['楽天銀行'])
    expect(names([sub(1, 3, 'ＪＣＢカード')], 'card', 'JCBカード')).toEqual(['ＪＣＢカード'])
  })

  it('支店名が付いていたり、縮めてあったりしても見つける。前の名前でも見つける', () => {
    expect(
      names([sub(1, 1, '楽天銀行 第一支店'), sub(2, 1, '楽天銀行 第二支店')], 'bank', '楽天銀行'),
    ).toHaveLength(2)
    expect(names([sub(1, 1, '三菱UFJ')], 'bank', '三菱UFJ銀行')).toEqual(['三菱UFJ'])
    expect(
      names(
        [sub(1, 1, '住信SBIネット銀行 法人口座')],
        'bank',
        'ドコモSMTBネット銀行',
        '住信SBIネット銀行',
      ),
    ).toHaveLength(1)
  })

  it('名前の一部が同じだけの、別の銀行・カードは選ばない', () => {
    expect(names([sub(1, 1, 'PayPay銀行')], 'bank', 'PayPay')).toEqual([])
    expect(names([sub(1, 3, 'Amazonカード')], 'ec', 'Amazon')).toEqual([])
    expect(names([sub(1, 1, 'み')], 'bank', 'みずほ銀行')).toEqual([])
    expect(names([sub(1, 1, '')], 'bank')).toEqual([])
  })
})
