import { describe, expect, it } from 'vitest'
import type {
  BlueReturnSummary,
  FiledDifference,
  FilingIssue,
  FilingRecord,
  FilingSheetGroup,
  FilingSheetItem,
  McpLinkStatus,
} from '../../api.js'
import type { ClosingStep } from '../closing.js'
import {
  aiGuide,
  amendmentAdvice,
  checkRows,
  groupProgress,
  markEntered,
  needs65Hint,
  sheetBlocks,
  sheetParts,
  unmarkEntered,
} from '../filing.js'

/** 確定申告の画面の判定（web-app spec「確定申告画面」）。 */

describe('提出前に確かめるところ', () => {
  const issue = (code: string, over: Partial<FilingIssue> = {}): FilingIssue => ({
    level: 'warning',
    code,
    message: code,
    screen: null,
    ...over,
  })
  const pending = (key: ClosingStep['key'], title: string): ClosingStep => ({
    key,
    state: 'todo',
    title,
    detail: '',
  })

  it('数字が正しくならないものを先に出し、直すまでどうなるかを添える', () => {
    const rows = checkRows(
      [
        issue('loss_to_carry'),
        issue('bs_unbalanced', {
          level: 'blocking',
          message: '左右が一致していません。開始残高を確かめてください',
          screen: 'bs',
        }),
      ],
      [],
    )
    expect(rows.map((r) => [r.title, r.blocking])).toEqual([
      ['左右が一致していません', true],
      ['loss_to_carry', false],
    ])
    expect(rows[0]).toMatchObject({
      detail: '開始残高を確かめてください。直すまで、申告書の数字は正しくなりません',
      open: { route: { tab: 'bs' }, action: '貸借対照表を見る' },
    })
    expect(rows[1].open).toBeNull()
  })

  it('決算整理に残っているものは1行にまとめ、そこで片付く注意は重ねて出さない', () => {
    const issues = [
      issue('drafts_pending', { screen: 'services' }),
      issue('balance_unmatched', { screen: 'reconcile' }),
      issue('deduction_inputs_missing', { screen: 'incometax' }),
    ]
    const rows = checkRows(issues, [
      pending('entries', '仕訳を確定する'),
      pending('openItems', '年をまたぐ売上と支払いを入れる'),
    ])
    expect(rows.map((r) => r.title)).toEqual([
      '決算整理が、まだ2つ残っています',
      'balance_unmatched',
      'deduction_inputs_missing',
    ])
    expect(rows[0]).toMatchObject({
      detail: '仕訳を確定する・年をまたぐ売上と支払いを入れる',
      open: { route: { tab: 'closing' }, action: '決算を進める' },
    })
    expect(rows[1].open?.action).toBe('差を調べる')
  })

  it('残高の異常のように題の長いものは、短い名前で並べる', () => {
    const steps = [
      pending('oddBalance', '現金が3月1日にマイナスになっています（△500円）'),
      pending('oddBalance', '未払金がマイナスになっています（△100円）'),
      pending('invoiceGap', '㈱ミナトの売掛金が、入金待ちの請求書より88,000円少なくなっています'),
    ]
    expect(checkRows([], steps)[0].detail).toBe(
      'マイナスの残高を直す（2件）・売掛金と請求書を合わせる',
    )
  })

  it('入れるものが決まっている画面へは、そう書く。締めた年度では見るだけなので、画面の名前にする', () => {
    const issues = [
      issue('deduction_inputs_missing', { screen: 'incometax' }),
      issue('profile_incomplete', { screen: 'settings' }),
    ]
    expect(checkRows(issues, []).map((r) => r.open)).toEqual([
      { route: { tab: 'incometax' }, action: '控除を入力する' },
      { route: { tab: 'settings', settingsSection: 'business' }, action: '入力する' },
    ])
    expect(checkRows(issues, [], true).map((r) => r.open?.action)).toEqual([
      '所得税を見る',
      '設定を開く',
    ])
  })

  it('元帳で確かめるものは、その科目の元帳を開く', () => {
    const [row] = checkRows(
      [
        issue('suspense_remaining', {
          screen: 'trial',
          ledger: { accountId: 9, subAccountId: null },
        }),
      ],
      [],
    )
    expect(row.open).toMatchObject({
      action: '元帳を見る',
      route: { tab: 'filing', ledgerAccountId: 9 },
    })
  })
})

const status = (over: Partial<McpLinkStatus>): McpLinkStatus =>
  ({
    seen: false,
    lastVersion: null,
    lastSeenAt: null,
    bundledVersion: '0.3.0',
    matches: false,
    ...over,
  }) as McpLinkStatus

describe('aiGuide', () => {
  it('疎通が観測済みなら定型手順「確定申告の転記」へ誘導する', () => {
    const g = aiGuide(status({ seen: true, matches: true }))
    expect(g.kind).toBe('ready')
    expect(g.text).toContain('確定申告の転記')
    expect(g.text).toContain('あなた自身が行います')
  })

  it('未観測なら「まだ確認できていません」— 導入されていないとは断定しない', () => {
    const g = aiGuide(status({ seen: false }))
    expect(g.kind).toBe('setup')
    expect(g.text).toContain('まだ確認できていません')
    expect(g.text).not.toContain('導入されていません')
  })

  it('状態が取れない（ブラウザ開発時など）も断定せずセットアップ案内に倒す', () => {
    const g = aiGuide(null)
    expect(g.kind).toBe('setup')
    expect(g.text).toContain('まだ確認できていません')
  })

  it('版の不一致は過去の観測として入れ直しを案内する', () => {
    const g = aiGuide(status({ seen: true, matches: false, lastVersion: '0.1.0' }))
    expect(g.kind).toBe('setup')
    expect(g.text).toContain('入れ直す')
  })
})

const record = (over: Partial<FilingRecord>): FilingRecord => ({
  id: 1,
  fiscalYearId: 1,
  taxKind: 'income_tax',
  method: 'corner_etax',
  submittedOn: '2027-03-10',
  receiptNumber: null,
  memo: null,
  amount: null,
  createdAt: 'x',
  attachments: [],
  ...over,
})

const summary = (over: Partial<BlueReturnSummary>): BlueReturnSummary =>
  ({
    incomeBeforeDeduction: 0,
    deductionLimit: 550000,
    deduction: 0,
    income: 0,
    filingType: 'blue',
    eTax: false,
    basis: '',
    ...over,
  }) as BlueReturnSummary

describe('needs65Hint', () => {
  it('e-Tax 提出（corner_etax × 所得税）の記録があり 65 万未設定なら促す', () => {
    expect(needs65Hint([record({})], summary({}))).toBe(true)
  })
  it('既に 65 万の設定済みなら促さない', () => {
    expect(needs65Hint([record({})], summary({ eTax: true }))).toBe(false)
  })
  it('書面提出のみなら促さない', () => {
    expect(needs65Hint([record({ method: 'paper' })], summary({}))).toBe(false)
  })
  it('消費税の記録だけでは促さない（65万は所得税側の控除）', () => {
    expect(needs65Hint([record({ taxKind: 'consumption' })], summary({}))).toBe(false)
  })
  it('白色申告では促さない', () => {
    expect(needs65Hint([record({})], summary({ filingType: 'white' }))).toBe(false)
  })
})

const item = (over: Partial<FilingSheetItem> & { field: string }): FilingSheetItem => ({
  kind: 'input',
  cell: null,
  value: String(over.amount ?? 0),
  amount: 0 as FilingSheetItem['amount'],
  note: null,
  ...over,
})
const yenItem = (
  field: string,
  amount: number,
  cell: FilingSheetItem['cell'] = null,
  kind: FilingSheetItem['kind'] = 'input',
) => item({ field, amount: amount as FilingSheetItem['amount'], value: String(amount), cell, kind })

const sheetGroup = (over: Partial<FilingSheetGroup>): FilingSheetGroup => ({
  id: 'statement/pl',
  part: 'statement',
  screen: '決算書（一般用）の入力',
  subject: null,
  guide: null,
  items: [],
  ...over,
})

describe('sheetParts', () => {
  it('決算書・所得税・消費税に分け、続けて使う同じ画面を1つにまとめる', () => {
    const asset = (n: number) =>
      sheetGroup({ id: `statement/asset/${n}`, screen: '減価償却費の入力', subject: `資産${n}` })
    const parts = sheetParts([
      sheetGroup({ id: 'statement/sales', screen: '売上' }),
      asset(1),
      asset(2),
      sheetGroup({}),
      sheetGroup({ id: 'consumption/start', part: 'consumption', screen: '条件' }),
    ])
    expect(parts.map((p) => [p.part, p.screens.map((s) => [s.name, s.groups.length])])).toEqual([
      [
        'statement',
        [
          ['売上', 1],
          ['減価償却費の入力', 2],
          ['決算書（一般用）の入力', 1],
        ],
      ],
      ['consumption', [['条件', 1]]],
    ])
  })
})

describe('sheetBlocks', () => {
  const month = (m: number, column: string, amount: number) =>
    yenItem(`${m}月 ${column}`, amount, { table: '月別', row: `${m}月`, column })

  it('同じ表の欄は、離れていても1つの表に組み、0円しかない列は外す', () => {
    const blocks = sheetBlocks([
      month(1, '売上', 500),
      month(2, '売上', 0),
      yenItem('雑収入', 30),
      month(1, '仕入', 0),
      month(2, '仕入', 0),
      yenItem('期首', 0),
    ])
    expect(
      blocks.map((b) =>
        b.kind === 'table'
          ? [b.name, b.columns, b.rows.map((r) => [r.name, r.cells.map((c) => c?.amount)])]
          : b.items.map((i) => i.field),
      ),
    ).toEqual([
      [
        '月別',
        ['売上'],
        [
          ['1月', [500]],
          ['2月', [0]],
        ],
      ],
      ['雑収入'],
    ])
  })

  it('行によって欄が無いところは空ける', () => {
    const asset = (row: string, column: string) =>
      item({
        field: `${row}${column}`,
        value: 'x',
        amount: null,
        cell: { table: '資産', row, column },
      })
    const [table] = sheetBlocks([asset('A', '名称'), asset('A', '耐用年数'), asset('B', '名称')])
    expect(table).toMatchObject({
      columns: ['名称', '耐用年数'],
      rows: [{ name: 'A' }, { name: 'B', cells: [{ value: 'x' }, null] }],
    })
  })
})

describe('コーナーへの入力の進み具合', () => {
  const group = (items: FilingSheetItem[]) => sheetGroup({ items })
  const before = group([
    yenItem('⑩ 水道光熱費', 60201),
    yenItem('⑫ 通信費', 8000),
    yenItem('㉜ 経費計', 68201, null, 'verify'),
  ])

  it('写した欄を数え、この画面を入れ終えたら済みになる', () => {
    expect(groupProgress({}, before)).toEqual({ done: false, copied: 0, total: 2, changed: [] })
    expect(groupProgress({ 'statement/pl/⑩ 水道光熱費': '60201' }, before)).toMatchObject({
      done: false,
      copied: 1,
    })
    expect(groupProgress(markEntered({}, before), before)).toEqual({
      done: true,
      copied: 2,
      total: 2,
      changed: [],
    })
  })

  it('入れた後に帳簿が変わったら、変わった欄と、空欄に戻す欄を出す', () => {
    const entered = markEntered({ 'income_tax/start/収入金額': '100' }, before)
    const after = group([
      yenItem('⑩ 水道光熱費', 61000),
      yenItem('⑫ 通信費', 0),
      yenItem('㉜ 経費計', 61000, null, 'verify'),
    ])
    expect(groupProgress(entered, after)).toMatchObject({
      done: false,
      changed: [
        { field: '⑩ 水道光熱費', before: '60201', now: '61000' },
        { field: '⑫ 通信費', before: '8000', now: null },
        { field: '㉜ 経費計', before: '68201', now: '61000' },
      ],
    })
    const again = markEntered(entered, after)
    expect(groupProgress(again, after)).toMatchObject({ done: true, changed: [] })
    expect(unmarkEntered(again, after)).toEqual({ 'income_tax/start/収入金額': '100' })
  })
})

describe('入れる欄の無い画面', () => {
  it('0円の欄だけの画面も、済みの印を付けられる', () => {
    const interim = sheetGroup({
      id: 'consumption/interim',
      part: 'consumption',
      screen: '中間納付税額等の入力',
      items: [yenItem('中間納付税額', 0)],
    })
    expect(groupProgress({}, interim).done).toBe(false)
    expect(groupProgress(markEntered({}, interim), interim)).toEqual({
      done: true,
      copied: 0,
      total: 0,
      changed: [],
    })
  })
})

describe('amendmentAdvice', () => {
  const change = (filed: number, now: number) => ({ filed, now }) as FiledDifference
  it('期限までは出し直し、過ぎたら増える・減るで手続が分かれる', () => {
    expect(amendmentAdvice(change(100, 200), '2027-03-15', '2027-03-15')).toContain('出し直せば')
    expect(amendmentAdvice(change(100, 200), '2027-03-15', '2027-03-16')).toContain('修正申告')
    expect(amendmentAdvice(change(100, 50), '2027-03-15', '2027-03-16')).toContain('更正の請求')
  })
})
