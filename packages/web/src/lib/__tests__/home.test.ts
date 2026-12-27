import { describe, expect, it } from 'vitest'
import type { BookBackups } from '@kanean/shared'
import type { DueInvoice, HomeSummary, McpLinkStatus } from '../../api.js'
import { backupItem, mcpLinkItem, setupItems, todoItems } from '../home.js'

const same = { current: 0, prior: 0, delta: 0, deltaPct: null } as HomeSummary['result']['sales']
const home = (
  over: {
    today?: string
    todo?: Partial<HomeSummary['todo']>
    setup?: Partial<HomeSummary['setup']>
    receivables?: HomeSummary['receivables']
  } = {},
): HomeSummary => ({
  today: over.today ?? '2026-12-27',
  todo: {
    drafts: 0,
    unbookedRows: [],
    unbalanced: [],
    oddBalances: [],
    suspense: [],
    staleImports: [],
    filings: [],
    handovers: [],
    nextYear: null,
    ...over.todo,
  },
  setup: { business: true, opening: true, service: true, entries: true, ...over.setup },
  result: { comparedWith: null, sales: same, costOfSales: same, expenses: same, income: same },
  accounts: [],
  receivables: over.receivables ?? [],
})
const invoice = (documentId: number, dueDate: string | null, amount = 1000) =>
  ({
    documentId,
    docNo: `INV-${documentId}`,
    counterpartyName: documentId === 1 ? 'みちくさ' : null,
    dueDate,
    amount,
  }) as HomeSummary['receivables'][number]
const filing = (
  over: { incomeFiled?: boolean; consumption?: boolean | null; closed?: boolean } = {},
): HomeSummary['todo']['filings'][number] => ({
  year: 2026,
  closed: over.closed ?? false,
  incomeTax: { due: '2027-03-15', filed: over.incomeFiled ?? false, difference: null },
  consumption:
    over.consumption === null
      ? null
      : { due: '2027-03-31', filed: over.consumption ?? false, difference: null },
})

describe('やること', () => {
  it('何も無ければ空', () => {
    expect(todoItems(home())).toEqual([])
  })

  it('年明けは、年度を始めることを先頭に出す（画面は開かず、その場で始める）', () => {
    const [first, second] = todoItems(
      home({ today: '2027-01-04', todo: { nextYear: 2027, drafts: 3 } }),
    )
    expect(first).toMatchObject({ key: 'nextYear', urgent: true, action: '2027年度を始める' })
    expect(first.route).toBeUndefined()
    expect(second).toMatchObject({
      title: '確認待ちの仕訳が3件あります',
      route: { tab: 'services' },
    })
  })

  it('支払期限を過ぎた請求書だけを数える（今日が期限のものと、期限の無いものは入れない）', () => {
    const receivables = [
      invoice(1, '2026-11-30', 294381),
      invoice(2, '2026-12-26'),
      invoice(3, '2026-12-27'),
      invoice(4, null),
    ]
    expect(todoItems(home({ receivables }))).toEqual([
      expect.objectContaining({
        title: '支払期限を過ぎた請求書が2件あります',
        detail: 'みちくさ 294,381円（期限 11/30） ほか1件',
        urgent: true,
      }),
    ])
  })

  it('いつもの請求書で、まだ作っていないものを知らせる', () => {
    const due = (counterpartyName: string, subject: string | null) =>
      ({
        fromId: 1,
        counterpartyName,
        subject,
        issueDate: '2026-12-25',
        amount: 110_000,
      }) as DueInvoice
    expect(todoItems(home(), [due('ソラノワ', '技術顧問 12月分'), due('ルポ', null)])).toEqual([
      expect.objectContaining({
        title: 'いつもの請求書のうち、2件をまだ作っていません',
        detail: 'ソラノワ「技術顧問 12月分」 ほか1件',
        route: { tab: 'invoices' },
      }),
    ])
  })

  it('前の会計ソフトで申告した年度は、引き継ぎを終えるように1行だけ出す', () => {
    expect(todoItems(home({ todo: { handovers: [2024, 2025] } }))).toEqual([
      expect.objectContaining({
        title: '2024年度と2025年度の引き継ぎを終える',
        action: '引き継ぎを進める',
        route: { tab: 'closing', year: 2024 },
      }),
    ])
  })

  it('残高が合わない口座は、開始残高を入れてから知らせる', () => {
    const todo = {
      unbalanced: [
        { year: 2026, label: '事業用', difference: -88000, gaps: 0 },
        { year: 2026, label: '貯蓄', difference: 0, gaps: 2 },
      ] as HomeSummary['todo']['unbalanced'],
    }
    expect(todoItems(home({ todo }), [], 2026).map((t) => [t.title, t.detail])).toEqual([
      ['事業用の残高が帳簿と合っていません', '差は88,000円です'],
      ['貯蓄の明細に抜けがあるようです', '残高がつながらないところが2か所あります'],
    ])
    expect(todoItems(home({ todo, setup: { opening: false } }))).toEqual([])
  })

  it('マイナスの残高は、その口座の元帳を開く', () => {
    const todo = {
      oddBalances: [
        {
          year: 2026,
          accountId: 40,
          subAccountId: 7,
          balance: -42000,
          title: 'カードの未払金がマイナスになっています（△42,000円）',
          detail: '…',
        },
      ] as HomeSummary['todo']['oddBalances'],
    }
    expect(todoItems(home({ todo }), [], 2026)).toEqual([
      expect.objectContaining({
        urgent: true,
        action: '元帳を見る',
        route: { tab: 'home', ledgerAccountId: 40, ledgerSubId: 7 },
      }),
    ])
    expect(todoItems(home({ todo, setup: { opening: false } }))).toEqual([])
  })

  it('選んでいる年度と違う年度のことは、年度を書いて、その年度の画面を開く', () => {
    const todo = {
      unbookedRows: [{ year: 2025, count: 2 }],
      suspense: [{ year: 2025, accountId: 9, amount: 1200 }],
      oddBalances: [
        {
          year: 2025,
          accountId: 1,
          subAccountId: null,
          balance: -5,
          title: '普通預金がマイナスになっています（△5円）',
          detail: '…',
        },
      ],
    } as unknown as Partial<HomeSummary['todo']>
    const titles = (shown: number) => todoItems(home({ todo }), [], shown).map((t) => t.title)
    expect(titles(2026)).toEqual([
      '仕訳になっていない2025年度の取込明細が2件あります',
      '2025年度の未確定勘定に1,200円残っています',
      '2025年度の普通預金がマイナスになっています（△5円）',
    ])
    expect(todoItems(home({ todo }), [], 2026).map((t) => t.route?.year)).toEqual([
      2025, 2025, 2025,
    ])
    expect(titles(2025)).toEqual([
      '仕訳になっていない取込明細が2件あります',
      '未確定勘定に1,200円残っています',
      '普通預金がマイナスになっています（△5円）',
    ])
    expect(todoItems(home({ todo }), [], 2025).every((t) => t.route?.year === undefined)).toBe(true)
  })

  it('申告は、残っている税目と期限を書く', () => {
    const only = (f: ReturnType<typeof filing>, today = '2026-12-27') =>
      todoItems(home({ today, todo: { filings: [f] } }))[0]
    expect(only(filing())).toMatchObject({
      title: '2026年分の決算と確定申告',
      detail: '所得税は2027年3月15日（月）まで・消費税は2027年3月31日（水）まで',
      urgent: false,
      route: { tab: 'closing', year: 2026 },
    })
    expect(only(filing({ consumption: null })).detail).toBe('所得税は2027年3月15日（月）まで')
    expect(only(filing({ incomeFiled: true }))).toMatchObject({
      title: '2026年分の消費税の申告',
      detail: '消費税は2027年3月31日（水）まで',
      route: { tab: 'filing' },
    })
    expect(only(filing(), '2027-03-16')).toMatchObject({
      urgent: true,
      route: { tab: 'filing', year: 2026 },
    })
  })

  it('もう締めた年度の申告は、決まった額も書いて、申告の画面へ進める', () => {
    const f = filing({ closed: true })
    f.incomeTax.amount = 764_400 as never
    f.consumption!.amount = -5_000 as never
    expect(todoItems(home({ today: '2027-01-10', todo: { filings: [f] } }))[0]).toMatchObject({
      title: '2026年分の確定申告',
      detail:
        '所得税 764,400円は2027年3月15日（月）まで・消費税 5,000円（戻る額）は2027年3月31日（水）まで',
      route: { tab: 'filing', year: 2026 },
    })
  })
})

describe('何年分もまとめて移した帳簿', () => {
  const passed = (year: number, consumption: boolean | null = false) => ({
    ...filing({ consumption }),
    year,
    incomeTax: { due: `${year + 1}-03-15`, filed: false, difference: null },
  })

  it('期限を過ぎた申告が続くときは、1行にまとめて、古い年度を締めるよう案内する', () => {
    const items = todoItems(
      home({ todo: { filings: [passed(2023), passed(2024, null), passed(2025), filing()] } }),
      [],
      2026,
    )
    expect(items.map((t) => [t.title, t.action, t.route])).toEqual([
      [
        '2023年分から2025年分までの決算と確定申告',
        '2023年度を締める',
        { tab: 'closing', year: 2023 },
      ],
      ['2026年分の決算と確定申告', '決算を進める', { tab: 'closing', year: 2026 }],
    ])
    expect(
      todoItems(home({ todo: { filings: [passed(2025), filing()] } }), [], 2026)[0].title,
    ).toBe('2025年分の決算と確定申告')
  })
})

describe('提出した後の変更', () => {
  it('税額が変わったら、提出したときの額と並べて知らせる', () => {
    const difference = {
      filed: 120000,
      now: 98000,
    } as HomeSummary['todo']['filings'][number]['incomeTax']['difference']
    const done = { ...filing({ incomeFiled: true, consumption: null }) }
    done.incomeTax.difference = difference
    expect(todoItems(home({ todo: { filings: [done] } }))).toEqual([
      expect.objectContaining({
        urgent: true,
        title: '提出した後に、2026年分の所得税が変わっています',
        detail: '提出したとき 120,000円 → いまの帳簿 98,000円',
        route: { tab: 'filing', year: 2026 },
      }),
    ])
  })
})

describe('はじめの設定', () => {
  const status = (over: Partial<McpLinkStatus>): McpLinkStatus => ({
    seen: false,
    lastVersion: null,
    lastSeenAt: null,
    bundledVersion: '0.2.0',
    matches: null,
    ...over,
  })
  const old = status({
    seen: true,
    lastVersion: '0.1.0',
    lastSeenAt: '2026-08-13T09:30:00.000Z',
    matches: false,
  })
  const text = (s: McpLinkStatus | null) => {
    const item = mcpLinkItem(s)
    return item && item.title + item.detail
  }

  it('AI 連携の案内は、帳簿に要る設定の後ろに置く', () => {
    expect(
      setupItems(home({ setup: { opening: false } }), status({}), 2026).map((s) => [s.key, s.done]),
    ).toEqual([
      ['business', true],
      ['service', true],
      ['opening', false],
      ['ai', false],
    ])
  })

  it('仕訳がまだ無い帳簿にだけ、前の会計ソフトの仕訳帳を取り込む案内を出す', () => {
    const keys = (entries: boolean) =>
      setupItems(home({ setup: { entries } }), null, 2026).map((s) => s.key)
    expect(keys(false)).toEqual(['business', 'journal', 'service', 'opening'])
    expect(keys(true)).toEqual(['business', 'service', 'opening'])
  })

  it('開始残高は、いちばん古い年度のものを入れてもらう', () => {
    expect(
      setupItems(home({ setup: { opening: false } }), null, 2023).find((s) => s.key === 'opening')
        ?.route,
    ).toEqual({ tab: 'settings', settingsSection: 'opening', year: 2023 })
  })

  it('到達を観測していなければ確認を促す。入っていないとは書かない', () => {
    expect(text(status({}))).toContain('まだ確認できていません')
    expect(text(status({}))).not.toMatch(/入っていません|未導入/)
    expect(mcpLinkItem(status({}))?.route).toEqual({ tab: 'settings', settingsSection: 'ai' })
  })

  it('一致しない版は、過去の観測として版と時点を書く（いま入っているとは書かない）', () => {
    expect(text(old)).toContain('2026/08/13 に拡張 0.1.0 が使われました（同梱は 0.2.0）')
    expect(text(old)).not.toContain('入っています')
    expect(text(status({ ...old, lastVersion: 'unknown' }))).toContain('版を名乗らない拡張')
  })

  it('案内を消しても、同梱の版が変われば入れ直しをまた知らせる', () => {
    expect(mcpLinkItem(old)?.key).not.toBe(mcpLinkItem({ ...old, bundledVersion: '0.3.0' })?.key)
  })

  it('一致しているとき・比べる版が無いとき・状態が取れないときは何も出さない', () => {
    expect(mcpLinkItem(status({ seen: true, lastVersion: '0.2.0', matches: true }))).toBeNull()
    expect(mcpLinkItem(status({ bundledVersion: null }))).toBeNull()
    expect(
      mcpLinkItem(status({ seen: true, lastVersion: '0.1.0', bundledVersion: null })),
    ).toBeNull()
    expect(mcpLinkItem(null)).toBeNull()
  })
})

describe('控え', () => {
  const backups = (over: Partial<BookBackups> = {}): BookBackups => ({
    folder: {
      path: '/Volumes/BACKUP/Kanean の控え',
      label: 'BACKUP › Kanean の控え',
      chosen: true,
    },
    lastAt: '2026-12-20T10:00:00+09:00',
    failure: null,
    copies: [],
    ...over,
  })

  it('取れているうちは、何も言わない', () => {
    expect(backupItem(backups(), '2026-12-28')).toBeNull()
    expect(backupItem(backups({ copies: null }), '2026-12-28')).toBeNull()
  })

  it('壊れている・空きが無いなどは、すぐに知らせる', () => {
    expect(
      backupItem(backups({ failure: '控えの置き場所に、空きがありません' }), '2026-12-21'),
    ).toMatchObject({
      title: '12/20 のあと、控えを取れていません',
      detail: '控えの置き場所に、空きがありません',
      route: { settingsSection: 'data' },
    })
    expect(
      backupItem(backups({ failure: '控えを作れませんでした', lastAt: null }), '2026-12-21'),
    ).toMatchObject({ title: '控えを取れていません' })
  })

  it('ディスクを外しているだけなら、1週間は待つ', () => {
    const away = backups({ failure: '控えの置き場所につながりません', copies: null })
    expect(backupItem(away, '2026-12-26')).toBeNull()
    expect(backupItem(away, '2026-12-27')).toMatchObject({
      detail: '置き場所の「BACKUP › Kanean の控え」につながりません',
    })
    expect(todoItems(home(), [], 2026, away)).toHaveLength(1)
  })

  it('置き場所を選ぶまで、はじめの設定に出す（選べるのはデスクトップ版だけ）', () => {
    const of = (b?: BookBackups) =>
      setupItems(home(), null, 2026, b).filter((s) => s.key === 'backup')
    expect(of()).toEqual([])
    expect(of(backups())).toMatchObject([{ done: true }])
    expect(of(backups({ folder: { path: '/x', label: 'この Mac', chosen: false } }))).toMatchObject(
      [{ done: false, skip: 'このままにする' }],
    )
  })
})
