import { describe, expect, it } from 'vitest'
import type { BsAccountView, OpeningBalancesResponse, OpeningBalanceView } from '../../api.js'
import { openingAccounts, sideTotal, toSide, unsplitBanks } from '../opening.js'

const account = (
  id: number,
  name: string,
  part: BsAccountView['part'],
  normalBalance: string,
): BsAccountView => ({ id, name, part, normalBalance, section: '', sortOrder: id })
const balance = (
  accountId: number,
  side: string,
  amount: number,
  subAccountId: number | null = null,
): OpeningBalanceView => ({
  id: accountId * 100 + (subAccountId ?? 0),
  accountId,
  subAccountId,
  side,
  amount,
  accountName: '',
  subAccountName: null,
  section: '',
})

const CASH = account(1, '現金', '資産の部', 'debit')
const BANK = account(2, '普通預金', '資産の部', 'debit')
const CAR = account(3, '車両運搬具', '資産の部', 'debit')
const DEPRECIATED = account(4, '減価償却累計額', '資産の部', 'credit')
const LOAN = account(5, '長期借入金', '負債の部', 'credit')
const CAPITAL = account(6, '元入金', '資本の部', 'credit')

const book = (
  balances: OpeningBalanceView[],
  subAccounts: OpeningBalancesResponse['subAccounts'] = [],
): OpeningBalancesResponse => ({
  accounts: [CASH, BANK, CAR, DEPRECIATED, LOAN, CAPITAL],
  subAccounts,
  balances,
  provisional: false,
  totals: { totalDebit: 0, totalCredit: 0, difference: 0, balanced: true },
})
const names = (data: OpeningBalancesResponse, added: string[] = []) =>
  openingAccounts(data, new Set(added)).map((a) =>
    [a.account.name, ...a.rows.map((r) => r.label)].join('/'),
  )

describe('開始残高の欄', () => {
  it('残高が無くてもふだん使う科目は出し、ほかは残高があるか足したときだけ出す', () => {
    expect(names(book([]))).toEqual(['現金/現金', '普通預金/普通預金', '元入金/元入金'])
    expect(names(book([balance(3, 'debit', 1_508_300)]), ['5'])).toEqual([
      '現金/現金',
      '普通預金/普通預金',
      '車両運搬具/車両運搬具',
      '長期借入金/長期借入金',
      '元入金/元入金',
    ])
  })

  it('補助科目を分けた科目は補助科目ごとの欄にし、分けずに入れた残高は「補助科目なし」で見せる', () => {
    const subs = [
      { id: 21, accountId: 2, name: '三菱UFJ', sortOrder: 0, linked: true },
      { id: 22, accountId: 2, name: '新生', sortOrder: 1, linked: true },
    ]
    expect(names(book([], subs))).toContain('普通預金/三菱UFJ/新生')
    const [, bank] = openingAccounts(
      book([balance(2, 'debit', 1000), balance(2, 'debit', 500, 22)], subs),
      new Set(),
    )
    expect(bank.rows.map((r) => [r.label, r.amount])).toEqual([
      ['補助科目なし', 1000],
      ['三菱UFJ', null],
      ['新生', 500],
    ])
    expect(bank.total).toBe(1500)
  })

  it('補助科目が多い科目（取引先ごとの売掛金など）は、残高のある補助科目だけ出す', () => {
    const subs = Array.from({ length: 9 }, (_, i) => ({
      id: 20 + i,
      accountId: 2,
      name: `口座${i}`,
      sortOrder: i,
      linked: false,
    }))
    expect(names(book([balance(2, 'debit', 500, 24)], subs))).toContain('普通預金/口座4')
    expect(names(book([], subs))).toContain('普通預金/普通預金')
  })

  it('はじめから入っている補助科目（小口現金など）は、残高があるか足したときだけ出す', () => {
    const subs = [{ id: 11, accountId: 1, name: '小口現金', sortOrder: 0, linked: false }]
    expect(names(book([balance(1, 'debit', 300)], subs))).toContain('現金/現金')
    expect(names(book([balance(1, 'debit', 300)], subs), ['1/11'])).toContain(
      '現金/補助科目なし/小口現金',
    )
  })

  it('明細を取り込む口座があるのに、口座に分けていない預金を見つける', () => {
    const subs = [
      { id: 11, accountId: 1, name: '小口現金', sortOrder: 0, linked: false },
      { id: 21, accountId: 2, name: '三菱UFJ', sortOrder: 0, linked: true },
    ]
    const found = (balances: OpeningBalanceView[]) => {
      const data = book(balances, subs)
      return unsplitBanks(data, openingAccounts(data, new Set())).map((u) => [
        u.account.name,
        u.amount,
        u.to?.name ?? null,
      ])
    }
    expect(found([balance(1, 'debit', 300), balance(2, 'debit', 1000)])).toEqual([
      ['普通預金', 1000, '三菱UFJ'],
    ])
    expect(found([balance(2, 'debit', 1000, 21)])).toEqual([])
    // 口座が2つあるときは、残高の無いほうが1つなら、そこへ移せる
    subs.push({ id: 22, accountId: 2, name: '新生', sortOrder: 1, linked: true })
    expect(found([balance(2, 'debit', 1000)])).toEqual([['普通預金', 1000, null]])
    expect(found([balance(2, 'debit', 300), balance(2, 'debit', 700, 21)])).toEqual([
      ['普通預金', 300, '新生'],
    ])
  })

  it('資産の部の減価償却累計額は、合計から引く', () => {
    const accounts = openingAccounts(
      book([
        balance(3, 'debit', 1_508_300),
        balance(4, 'credit', 1_068_380),
        balance(6, 'credit', 439_920),
      ]),
      new Set(),
    )
    expect(accounts.find((a) => a.account.name === '減価償却累計額')).toMatchObject({
      contra: true,
      total: 1_068_380,
    })
    expect(sideTotal(accounts, 'assets')).toBe(439_920)
    expect(sideTotal(accounts, 'funding')).toBe(439_920)
  })

  it('ふだんと逆の向きの残高は負の額で扱う（当座貸越・元入金のマイナス）', () => {
    const [cash] = openingAccounts(book([balance(1, 'credit', 300)]), new Set())
    expect(cash.rows[0].amount).toBe(-300)
    expect(toSide(-300, 'debit')).toEqual({ side: 'credit', amount: 300 })
    expect(toSide(300, 'debit')).toEqual({ side: 'debit', amount: 300 })
    expect(toSide(300, 'credit')).toEqual({ side: 'credit', amount: 300 })
    expect(toSide(-300, 'credit')).toEqual({ side: 'debit', amount: 300 })
  })
})
