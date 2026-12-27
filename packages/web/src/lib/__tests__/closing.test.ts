import { yen } from '@kanean/shared'
import { describe, expect, it } from 'vitest'
import type { ClosingStatus } from '../../api.js'
import {
  closingSteps,
  handoverSteps,
  isPending,
  parseRatio,
  prepaidNote,
  unbookedEntries,
  type ClosingStep,
  type StepKey,
} from '../closing.js'

type Depreciation = ClosingStatus['depreciation']
const depreciation = (over: Partial<Depreciation> = {}): Depreciation => ({
  count: 0,
  amount: yen(0),
  bookedAmount: null,
  upToDate: true,
  skipped: [],
  outside: { matched: { count: 0, amount: yen(0) }, others: [] },
  unregistered: 0,
  differing: [],
  ...over,
})
/** 台帳から作ったのではない償却の仕訳。 */
const outside = (matched: number, ...others: number[]): Depreciation['outside'] => ({
  matched: { count: matched > 0 ? 1 : 0, amount: yen(matched) },
  others: others.map((amount, id) => ({
    id,
    date: '2026-12-31',
    description: null,
    amount: yen(amount),
    only: true,
  })),
})

/** 何も残っていない帳簿。 */
const status = (over: Partial<ClosingStatus> = {}): ClosingStatus => ({
  entries: { confirmed: 12, drafts: 0, unbookedRows: 0, suspense: null },
  balances: { checked: 2, unbalanced: [], short: [] },
  missingPayments: [],
  oddBalances: [],
  invoiceGaps: [],
  openItems: [],
  stock: { items: [], outdated: null, purchases: yen(0), ownUse: yen(0), manual: false },
  depreciation: depreciation(),
  proration: { count: 0, amount: yen(0), bookedAmount: null, upToDate: true },
  allowance: null,
  consumptionTax: null,
  opening: 'entered',
  checks: ['openItems', 'stock', 'proration'],
  balanced: true,
  filing: { year: 2026 } as ClosingStatus['filing'],
  ...over,
})
const steps = (over: Partial<ClosingStatus> = {}, closed = false): ClosingStep[] => {
  const { books, entries } = closingSteps(status(over), closed)
  return [...books, ...entries]
}
const step = (key: StepKey, over: Partial<ClosingStatus>, closed = false) =>
  steps(over, closed).find((s) => s.key === key)

describe('決算の手順', () => {
  it('残りが無ければ、どの行もこれからやることにしない', () => {
    expect(steps().filter(isPending)).toEqual([])
    expect(steps().map((s) => [s.key, s.state])).toEqual([
      ['entries', 'done'],
      ['balances', 'done'],
      ['openItems', 'done'],
      ['stock', 'done'],
      ['depreciation', 'off'],
      ['proration', 'done'],
    ])
  })

  it('家事消費は、仕入のある年だけ聞く。入れたか、無いと印を付ければ済む', () => {
    const stock = (over: Partial<ClosingStatus['stock']>) => ({
      items: [],
      outdated: null,
      purchases: yen(300_000),
      ownUse: yen(0),
      manual: false,
      ...over,
    })
    expect(step('ownUse', {})).toBeUndefined()
    expect(step('ownUse', { stock: stock({}) })?.state).toBe('todo')
    expect(step('ownUse', { stock: stock({}), checks: ['ownUse'] })?.state).toBe('done')
    expect(step('ownUse', { stock: stock({ ownUse: yen(8_000) }) })).toMatchObject({
      state: 'done',
      detail: '8,000円を家事消費等に入れました',
    })
  })

  it('貸倒引当金は、入れるかどうかを選べる。前の年の分は、必ず収入に戻す', () => {
    const allowance = (over: Partial<NonNullable<ClosingStatus['allowance']>>) =>
      step('allowance', {
        allowance: {
          receivables: yen(880_000),
          limit: yen(48_400),
          carried: yen(0),
          provided: null,
          upToDate: true,
          manual: false,
          ...over,
        },
      })
    expect(allowance({})).toMatchObject({
      state: 'option',
      detail:
        '年末の売掛金など880,000円の5.5%、48,400円を2026年の経費にできます。同じ額が、2027年の収入に戻ります',
    })
    expect(allowance({ provided: yen(48_400) })).toMatchObject({
      state: 'done',
      detail: '48,400円を2026年の経費に入れました',
    })
    expect(allowance({ provided: yen(30_000), upToDate: false })?.state).toBe('warn')
    expect(allowance({ carried: yen(12_000), upToDate: false })).toMatchObject({
      state: 'todo',
      detail: expect.stringMatching(
        /^2025年の経費にした12,000円を、2026年の収入に戻します。年末の売掛金など/,
      ),
    })
    expect(allowance({ carried: yen(12_000), limit: yen(0) })).toMatchObject({
      state: 'done',
      detail: '2025年の12,000円は、2026年の収入に戻しました',
    })
  })

  it('売掛金が入金待ちの請求書より少ない取引先は、請求書を開いて結び付けてもらう', () => {
    const invoiceGaps = [
      { counterpartyId: 3, name: '株式会社ミナト', short: yen(88_000), documentId: 12 },
    ]
    expect(step('invoiceGap', { invoiceGaps })).toMatchObject({
      state: 'warn',
      title: '㈱ミナトの売掛金が、入金待ちの請求書より88,000円少なくなっています',
      documentId: 12,
    })
  })

  it('開始残高が無ければ先に入れてもらい、そのせいで合わない残高は並べない。始めた年なら要らないと印を付ける', () => {
    const over: Partial<ClosingStatus> = {
      opening: 'missing',
      balances: {
        checked: 1,
        unbalanced: [{ label: 'A銀行', difference: yen(-500), gaps: 0 }],
        short: [],
      },
      oddBalances: [
        {
          accountId: 1,
          subAccountId: null,
          balance: yen(-1),
          title: '現金がマイナスになっています',
          detail: '原因',
        },
      ],
    }
    expect(steps(over).map((s) => s.key)).toEqual([
      'entries',
      'opening',
      'openItems',
      'stock',
      'depreciation',
      'proration',
    ])
    expect(step('opening', over)?.state).toBe('todo')
    expect(step('opening', { opening: 'none', checks: ['noOpening'] })?.state).toBe('off')
    expect(step('opening', { opening: 'entered' })).toBeUndefined()
    // 締めた年度では、あとから言わない
    expect(step('opening', over, true)).toBeUndefined()
  })

  it('確認待ちの仕訳・未確定勘定・合わない口座を知らせる', () => {
    const entries = (over: Partial<ClosingStatus['entries']>) => ({
      entries: { confirmed: 12, drafts: 0, unbookedRows: 0, suspense: null, ...over },
    })
    expect(step('entries', entries({ drafts: 3, unbookedRows: 2 }))).toMatchObject({
      state: 'todo',
      detail:
        '確認待ちの仕訳が3件、仕訳になっていない取込明細が2件あります。確定するまで決算書に入りません',
    })
    expect(step('entries', entries({ confirmed: 0 }))).toMatchObject({
      state: 'todo',
      detail: expect.stringContaining('まだ1件もありません'),
    })
    expect(
      step('suspense', entries({ suspense: { accountId: 9, amount: yen(-1200) } })),
    ).toMatchObject({
      state: 'warn',
      detail: expect.stringContaining('1,200円'),
      ledger: { accountId: 9, subAccountId: null },
    })
    const unbalanced = [
      { label: 'A銀行', difference: yen(-500), gaps: 0 },
      { label: 'B銀行', difference: yen(0), gaps: 1 },
    ]
    expect(step('balances', { balances: { checked: 2, unbalanced, short: [] } })?.detail).toContain(
      'A銀行（500円の差）、B銀行（明細に抜けが1か所）',
    )
    expect(step('balances', { balances: { checked: 0, unbalanced: [], short: [] } })?.state).toBe(
      'off',
    )
  })

  it('残高が合っていても、明細が年末まで届いていない口座があれば、名指しで残す', () => {
    const short = [{ label: 'A銀行', lastDate: '2026-12-06' }]
    expect(step('balances', { balances: { checked: 2, unbalanced: [], short } })).toMatchObject({
      state: 'todo',
      detail: expect.stringContaining('A銀行は12月6日まで'),
    })
    expect(step('balances', {})?.detail).toBe('2つの口座とも、明細の残高と帳簿の残高が同じです')
    expect(step('balances', { balances: { checked: 1, unbalanced: [], short: [] } })?.detail).toBe(
      '明細の残高と帳簿の残高が同じです',
    )
  })

  it('マイナスの残高は、科目ごとに1行ずつ、元帳へのリンクを付けて出す', () => {
    const odd = (accountId: number, name: string) => ({
      accountId,
      subAccountId: null,
      balance: yen(-1),
      title: `${name}がマイナスになっています（△1円）`,
      detail: '原因',
    })
    expect(
      steps({ oddBalances: [odd(1, '現金'), odd(2, '売掛金')] }).filter(
        (s) => s.key === 'oddBalance',
      ),
    ).toEqual([
      {
        key: 'oddBalance',
        state: 'warn',
        title: '現金がマイナスになっています（△1円）',
        detail: '原因',
        ledger: { accountId: 1, subAccountId: null },
      },
      {
        key: 'oddBalance',
        state: 'warn',
        title: '売掛金がマイナスになっています（△1円）',
        detail: '原因',
        ledger: { accountId: 2, subAccountId: null },
      },
    ])
  })

  it('減価償却は、入れていない・古い・入れ済みを分ける', () => {
    const posted = (over: Partial<Depreciation>) =>
      step('depreciation', {
        depreciation: depreciation({ count: 2, amount: yen(80_000), upToDate: false, ...over }),
      })
    expect(posted({})?.state).toBe('todo')
    expect(posted({ bookedAmount: yen(50_000) })).toMatchObject({
      state: 'warn',
      detail: expect.stringContaining('入っている50,000円を、80,000円に'),
    })
    // 前の版の一括償却のように、額は同じで科目だけが違うとき。
    expect(posted({ bookedAmount: yen(80_000) })).toMatchObject({
      state: 'warn',
      detail: expect.stringContaining('経費の80,000円は変わりません'),
    })
    expect(posted({ bookedAmount: yen(80_000), upToDate: true })?.state).toBe('done')
  })

  it('台帳から作ったのではない償却の仕訳は、同じ額なら済んだとみて、違えば二重にならないように知らせる', () => {
    const moved = (over: Partial<Depreciation>) =>
      step('depreciation', { depreciation: depreciation(over) })
    expect(moved({ outside: outside(234_667) })).toMatchObject({
      state: 'done',
      detail: 'もう入っている仕訳（234,667円）は、台帳の計算と同じ額です',
    })
    expect(
      moved({ count: 1, amount: yen(99_000), upToDate: false, outside: outside(0, 234_667) }),
    ).toMatchObject({
      state: 'warn',
      detail: expect.stringMatching(
        /^台帳から作ったのではない減価償却費の仕訳が、1件・234,667円あります。二重に/,
      ),
    })
    expect(moved({ outside: outside(0, 234_667) })).toMatchObject({
      state: 'warn',
      detail: expect.stringContaining('もとになった資産が台帳にありません'),
    })
  })

  it('台帳と残高が違えば知らせる。わけの分かっている分は、重ねて言わない', () => {
    const differing = ['車両運搬具']
    expect(step('depreciation', { depreciation: depreciation({ differing }) })).toMatchObject({
      state: 'warn',
      detail: expect.stringMatching(/^車両運搬具の残高が、台帳の合計と違います/),
    })
    expect(
      step('depreciation', { depreciation: depreciation({ differing, unregistered: 1 }) })?.detail,
    ).not.toContain('残高')
  })

  it('入れ済みでも、台帳に無い購入や計算できない資産があれば知らせる', () => {
    const booked = depreciation({ count: 2, amount: yen(80_000), bookedAmount: yen(80_000) })
    expect(step('depreciation', { depreciation: { ...booked, unregistered: 1 } })).toMatchObject({
      state: 'warn',
      detail: expect.stringContaining('購入が1件、台帳に入っていません'),
    })
    expect(
      step('depreciation', {
        depreciation: {
          ...booked,
          skipped: [{ assetId: 1, name: '古い機械', reason: '耐用年数がありません' }],
        },
      }),
    ).toMatchObject({ state: 'warn', detail: expect.stringContaining('古い機械は入れられません') })
  })

  it('家事按分は、割合を決めていなければ、無いと確かめるまで残す', () => {
    expect(step('proration', { checks: [] })?.state).toBe('todo')
    expect(step('proration', { checks: ['proration'] })?.state).toBe('done')
  })

  it('消費税の未払計上は、選べることとして出す。計算しない年は出さない', () => {
    const tax = { count: 1, amount: yen(300_000), bookedAmount: null, upToDate: false }
    expect(step('consumptionTax', {})).toBeUndefined()
    expect(step('consumptionTax', { consumptionTax: tax })?.state).toBe('option')
    expect(
      step('consumptionTax', { consumptionTax: { ...tax, bookedAmount: yen(200_000) } })?.state,
    ).toBe('warn')
  })

  it('締めた年度では、これからやることを出さず、済ませずに締めたと書く', () => {
    const left = {
      entries: { confirmed: 12, drafts: 3, unbookedRows: 0, suspense: null },
      checks: [],
      consumptionTax: { count: 1, amount: yen(300_000), bookedAmount: null, upToDate: false },
    }
    expect(steps(left, true).filter((s) => s.state === 'todo' || s.state === 'option')).toEqual([])
    expect(step('entries', left, true)).toMatchObject({
      state: 'skipped',
      detail: expect.stringMatching(/^済ませずに締めました。確認待ちの仕訳が3件/),
    })
    // 要らなかったものとは、見分けられる
    expect(step('stock', left, true)?.state).toBe('off')
  })

  it('まだ入れていない決算の仕訳を並べる。入れ直しだけのものは、もう額に入っている', () => {
    const waiting = { count: 1, amount: yen(1000), bookedAmount: null, upToDate: false }
    expect(unbookedEntries(status())).toBeNull()
    expect(
      unbookedEntries(status({ depreciation: depreciation({ ...waiting }), proration: waiting })),
    ).toBe('減価償却と家事按分の仕訳')
    expect(
      unbookedEntries(status({ proration: { ...waiting, bookedAmount: yen(900) } })),
    ).toBeNull()
  })

  it('先に納めた所得税は、源泉徴収も予定納税も書く', () => {
    expect(prepaidNote({ withholding: yen(198_072), estimatedPrepaid: yen(62_000) })).toBe(
      '源泉徴収と予定納税の260,072円を引いた後',
    )
    expect(prepaidNote({ withholding: yen(0), estimatedPrepaid: yen(62_000) })).toBe(
      '予定納税の62,000円を引いた後',
    )
    expect(prepaidNote({ withholding: yen(0), estimatedPrepaid: yen(0) })).toBeNull()
  })
})

describe('前の会計ソフトで申告した年度の引き継ぎ', () => {
  const handover = (over: Partial<ClosingStatus> = {}, closed = false) =>
    handoverSteps(status({ checks: ['elsewhere'], ...over }), closed)
  const states = (over?: Partial<ClosingStatus>) =>
    Object.fromEntries(handover(over).map((s) => [s.key, s.state]))

  it('決算はやり直さず、移した数字が合っているかだけを確かめる', () => {
    expect(states()).toEqual({ opening: 'done', compared: 'todo', assets: 'off' })
    expect(states({ checks: ['elsewhere', 'compared'] }).compared).toBe('done')
    expect(states({ opening: 'missing' }).opening).toBe('todo')
    expect(states({ opening: 'none' }).opening).toBe('off')
    // 開始残高は、あとの年度では前の年度から決まる
    expect(states({ opening: 'carried' })).not.toHaveProperty('opening')
  })

  it('残っていることがあるときだけ、帳簿の手順を足す', () => {
    const over = {
      entries: {
        confirmed: 12,
        drafts: 2,
        unbookedRows: 0,
        suspense: { accountId: 9, amount: yen(500) },
      },
      balances: {
        checked: 1,
        unbalanced: [{ label: 'A銀行', difference: yen(-500), gaps: 0 }],
        short: [],
      },
    }
    expect(handover(over).map((s) => s.key)).toEqual([
      'entries',
      'opening',
      'compared',
      'assets',
      'suspense',
      'balances',
    ])
  })

  it('固定資産は、移した償却の額と台帳の計算が合えば済む', () => {
    const assets = (over: Partial<Depreciation>) =>
      handover({ depreciation: depreciation(over) }).find((s) => s.key === 'assets')
    expect(assets({ outside: outside(234_667) })).toMatchObject({
      state: 'done',
      detail: '移した減価償却費（234,667円）は、台帳の計算と同じ額です',
    })
    expect(assets({ outside: outside(0, 234_667) })).toMatchObject({
      state: 'todo',
      detail: expect.stringContaining('前の会計ソフトの台帳から写します'),
    })
    expect(
      assets({ count: 1, amount: yen(99_000), upToDate: false, outside: outside(0, 234_667) }),
    ).toMatchObject({
      state: 'warn',
      detail: expect.stringContaining('移した減価償却費は234,667円、台帳の計算は99,000円'),
    })
    expect(assets({ differing: ['車両運搬具'] })).toMatchObject({
      state: 'todo',
      detail: expect.stringContaining('車両運搬具の残高が、台帳の合計と違います'),
    })
  })
})

describe('事業で使う割合の入力', () => {
  it.each([
    ['40', 40],
    ['４０％', 40],
    ['33.39', 33.3],
    ['16/40', 40],
    ['1/3', 33.3],
    ['57/100', 57],
    ['0', 0],
    ['100', 100],
  ])('%s → %s', (text, ratio) => expect(parseRatio(text)).toBe(ratio))

  it.each(['', 'abc', '101', '5/4', '1/0', '-5'])('「%s」は読まない', (text) =>
    expect(parseRatio(text)).toBeNull(),
  )
})
