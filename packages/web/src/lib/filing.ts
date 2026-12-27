import { FILING_PARTS } from '@kanean/shared'
import type {
  BlueReturnSummary,
  FiledDifference,
  FilingIssue,
  FilingPart,
  FilingRecord,
  FilingSheetGroup,
  FilingSheetItem,
  McpLinkStatus,
} from '../api.js'
import type { TabKey } from '../nav/nav.js'
import { ledgerRoute, type Route } from '../nav/route.js'
import type { ClosingStep, StepKey } from './closing.js'

/** 確定申告の画面の判定と並べ替え（文言はここだけで決める）。 */

// --- 提出前の確認 ---------------------------------------------------------------

/** 提出前の確認の1行。 */
export interface CheckRow {
  /** 並べる中で重ならない名前。 */
  key: string
  /** 直すまで、申告書の数字が正しくならない。 */
  blocking: boolean
  title: string
  detail: string
  /** 開く画面と、そのボタンの名前。 */
  open: { route: Route; action: string } | null
}

/** 決算整理の手順で片付けるもの。 */
const CLOSING_STEP_OF: Readonly<Record<string, StepKey>> = {
  drafts_pending: 'entries',
  rows_unbooked: 'entries',
  suspense_remaining: 'suspense',
  balance_unmatched: 'balances',
  balance_below_zero: 'oddBalance',
  stock_missing: 'stock',
  stock_outdated: 'stock',
  asset_unregistered: 'depreciation',
  depreciation_mismatch: 'depreciation',
  depreciation_outdated: 'depreciation',
  proration_outdated: 'proration',
  allowance_outdated: 'allowance',
  consumption_accrual_outdated: 'consumptionTax',
}

/** 見つかったことを題にしている手順を、並べて書くときの短い名前。 */
const TASK: Partial<Record<StepKey, string>> = {
  oddBalance: 'マイナスの残高を直す',
  invoiceGap: '売掛金と請求書を合わせる',
}

/** 残っている手順を並べる。同じ用事がいくつもあれば、1つにまとめて数を添える。 */
function taskList(steps: readonly ClosingStep[]): string {
  const counts = new Map<string, number>()
  for (const { key, title } of steps)
    counts.set(TASK[key] ?? title, (counts.get(TASK[key] ?? title) ?? 0) + 1)
  return [...counts].map(([name, n]) => (n > 1 ? `${name}（${n}件）` : name)).join('・')
}

/** 開いた先で入れるものが決まっているとき。 */
const FILL_IN: Readonly<Record<string, string>> = {
  deduction_inputs_missing: '控除を入力する',
  deduction_unclaimed: '控除を入力する',
  prepaid_uneven: '予定納税を直す',
  payer_missing: '取引先を入れる',
  withholding_unmarked: '源泉徴収を直す',
  base_period_sales_missing: '売上高を入力する',
  profile_incomplete: '入力する',
}

const OPEN: Partial<Record<TabKey, string>> = {
  services: '確認する',
  raw: '明細を見る',
  reconcile: '差を調べる',
  journal: '仕訳を見る',
  trial: '試算表を見る',
  bs: '貸借対照表を見る',
  assets: '台帳を見る',
  closing: '決算整理を見る',
  statement: '決算書を見る',
  incometax: '所得税を見る',
  tax: '消費税を見る',
  settings: '設定を開く',
}

/**
 * 提出前に確かめるところ。数字が正しくならないものを先に出す。
 * 決算整理の手順（pending＝まだ残っている手順）で片付くものは、1行にまとめて決算整理へ送る。同じ用事を、2つの画面で別々に数えない。
 */
export function checkRows(
  issues: readonly FilingIssue[],
  pending: readonly ClosingStep[],
  readOnly = false,
): CheckRow[] {
  const inClosing = new Set(pending.map((s) => s.key))
  const rest = issues.filter(
    ({ code }) => !(code in CLOSING_STEP_OF && inClosing.has(CLOSING_STEP_OF[code])),
  )
  const rows = rest.map((i) => issueRow(i, readOnly))
  const closing: CheckRow[] =
    pending.length > 0
      ? [
          {
            key: 'closing',
            blocking: false,
            title: `決算整理が、まだ${pending.length}つ残っています`,
            detail: taskList(pending),
            open: { route: { tab: 'closing' }, action: '決算を進める' },
          },
        ]
      : []
  return [...rows.filter((r) => r.blocking), ...closing, ...rows.filter((r) => !r.blocking)]
}

function issueRow(
  { level, code, message, screen, ledger }: FilingIssue,
  readOnly: boolean,
): CheckRow {
  const blocking = level === 'blocking'
  const [title, ...detail] = [
    ...message.split('。'),
    ...(blocking ? ['直すまで、申告書の数字は正しくなりません'] : []),
  ]
  const open = (): CheckRow['open'] => {
    if (ledger) return { route: ledgerRoute('filing', ledger), action: '元帳を見る' }
    if (!screen) return null
    // 事業者の情報は、設定の中のその欄まで開く。
    const route: Route =
      screen === 'settings' ? { tab: 'settings', settingsSection: 'business' } : { tab: screen }
    return { route, action: (!readOnly && FILL_IN[code]) || (OPEN[screen] ?? '開く') }
  }
  return { key: message, blocking, title, detail: detail.join('。'), open: open() }
}

/**
 * AI 転記の案内（web-app spec「AI 転記の案内を疎通状態に合わせる」）。
 * 導入の有無は断定しない — 書けるのは観測できた到達と版の一致だけ（ホームの案内と同じ規約）。
 */
export function aiGuide(status: McpLinkStatus | null): { kind: 'ready' | 'setup'; text: string } {
  if (status?.seen && status.matches) {
    return {
      kind: 'ready',
      text: 'Claude Desktop で定型手順「確定申告の転記」を始めると、下の値の入力を任せられます。マイナンバーカードでのログインと送信は、あなた自身が行います。',
    }
  }
  if (status?.seen && status.matches === false) {
    return {
      kind: 'setup',
      text: 'Claude Desktop で、このアプリに同梱しているものと一致しない連携ファイルが使われた記録があります。設定から書き出して入れ直すと、入力を任せられます。',
    }
  }
  return {
    kind: 'setup',
    text: 'Claude Desktop とつなぐと、下の値の入力を任せられます。連携はまだ確認できていません。',
  }
}

/** e-Tax 提出（作成コーナー）の所得税記録があり、65万円の電子要件が未設定なら設定確認を促す。 */
export function needs65Hint(records: FilingRecord[], summary: BlueReturnSummary | null): boolean {
  if (!summary || summary.eTax || summary.filingType !== 'blue') return false
  return records.some((r) => r.method === 'corner_etax' && r.taxKind === 'income_tax')
}

/** 提出した後に税額が変わったときの、直しかた。 */
export function amendmentAdvice(
  { filed, now }: FiledDifference,
  due: string,
  today: string,
): string {
  if (today <= due) return '期限までは、出し直せば最後に出したものが申告になります'
  return now > filed
    ? '納める額が増えるときは「修正申告」を出します'
    : '納める額が減るときは、期限から5年以内なら「更正の請求」ができます'
}

// --- 作成コーナーへの入力 -------------------------------------------------------

export interface SheetPart {
  part: FilingPart
  groups: FilingSheetGroup[]
  /** 続けて何度も使う同じ画面（資産ごとの減価償却費など）は、1つにまとめる。 */
  screens: { name: string; groups: FilingSheetGroup[] }[]
}

/** 指示書を、決算書・所得税・消費税に分ける。 */
export function sheetParts(groups: readonly FilingSheetGroup[]): SheetPart[] {
  return FILING_PARTS.flatMap((part) => {
    const mine = groups.filter((g) => g.part === part)
    const screens: SheetPart['screens'] = []
    for (const g of mine) {
      const last = screens.at(-1)
      if (last?.name === g.screen) last.groups.push(g)
      else screens.push({ name: g.screen, groups: [g] })
    }
    return mine.length > 0 ? [{ part, groups: mine, screens }] : []
  })
}

/** 0円の入力欄。コーナーでは空欄のままでよいので、画面に出さない。 */
export const isBlank = (item: FilingSheetItem): boolean =>
  item.kind === 'input' && item.amount === 0

export type SheetBlock =
  | { kind: 'fields'; items: FilingSheetItem[] }
  | {
      kind: 'table'
      name: string
      columns: string[]
      rows: { name: string; cells: (FilingSheetItem | null)[] }[]
    }

/** 1画面ぶんの項目を、続けて並べる欄と、表に組む欄に分ける。0円の欄と、0円しかない列は外す。 */
export function sheetBlocks(items: readonly FilingSheetItem[]): SheetBlock[] {
  const blocks: SheetBlock[] = []
  const tables = new Map<string, FilingSheetItem[]>()
  for (const item of items) {
    if (item.cell) {
      const { table } = item.cell
      if (!tables.has(table)) {
        tables.set(table, [])
        blocks.push({ kind: 'table', name: table, columns: [], rows: [] })
      }
      tables.get(table)!.push(item)
    } else if (!isBlank(item)) {
      const last = blocks.at(-1)
      if (last?.kind === 'fields') last.items.push(item)
      else blocks.push({ kind: 'fields', items: [item] })
    }
  }
  return blocks
    .map((b) => (b.kind === 'table' ? { ...b, ...tableOf(tables.get(b.name)!) } : b))
    .filter((b) => b.kind === 'fields' || b.columns.length > 0)
}

/** 全角と半角の違いを除いて同じ文字か。コーナーの欄に合わせて全角にした名前を、元の名前と比べる。 */
export const sameText = (a: string, b: string): boolean =>
  a.normalize('NFKC') === b.normalize('NFKC')

function tableOf(items: readonly FilingSheetItem[]) {
  const at = (row: string, column: string) =>
    items.find((i) => i.cell!.row === row && i.cell!.column === column) ?? null
  const unique = (values: string[]) => [...new Set(values)]
  const names = unique(items.map((i) => i.cell!.row))
  // 合計まで0円の列（仕入の無い人の「仕入金額」）は、見比べるものも無い。
  const columns = unique(items.map((i) => i.cell!.column)).filter((column) =>
    items.some((i) => i.cell!.column === column && i.amount !== 0),
  )
  return {
    columns,
    rows: names.map((name) => ({ name, cells: columns.map((column) => at(name, column)) })),
  }
}

/** コーナーに入れた値（`画面/欄` → 入れたときの値）。入れた後に帳簿が変わったかを、これで見分ける。 */
export type Entered = Readonly<Record<string, string>>

export const entryKey = (group: FilingSheetGroup, item: FilingSheetItem): string =>
  `${group.id}/${item.field}`
/** 画面そのものの済みの印。入れる欄が1つも無い画面にも付けられる。 */
const doneKey = (group: FilingSheetGroup): string => `${group.id}/`

/** この画面を入れ終えたことにする。前に入れて、今は無い欄は忘れる。 */
export function markEntered(entered: Entered, group: FilingSheetGroup): Entered {
  const others = Object.entries(entered).filter(([key]) => !key.startsWith(`${group.id}/`))
  return Object.fromEntries([
    ...others,
    [doneKey(group), ''],
    ...group.items.filter((i) => !isBlank(i)).map((i) => [entryKey(group, i), i.value]),
  ])
}

/** この画面を、まだ入れていないことに戻す。 */
export const unmarkEntered = (entered: Entered, group: FilingSheetGroup): Entered =>
  Object.fromEntries(Object.entries(entered).filter(([key]) => !key.startsWith(`${group.id}/`)))

export interface GroupProgress {
  /** 済みの印があり、どの欄もそのときの値のまま。 */
  done: boolean
  /** 写して入れた欄と、写して入れる欄の数。 */
  copied: number
  total: number
  /** 入れた後に帳簿が変わり、入れ直しが要る欄。now が null なら空欄に戻す。 */
  changed: { field: string; before: string; now: string | null }[]
}

export function groupProgress(entered: Entered, group: FilingSheetGroup): GroupProgress {
  const items = group.items.filter((i) => !isBlank(i))
  const now = new Map(items.map((i) => [entryKey(group, i), i.value]))
  const inputs = items.filter((i) => i.kind === 'input')
  const before = Object.entries(entered).filter(
    ([key]) => key.startsWith(`${group.id}/`) && key !== doneKey(group),
  )
  return {
    done: doneKey(group) in entered && items.every((i) => entered[entryKey(group, i)] === i.value),
    copied: inputs.filter((i) => entered[entryKey(group, i)] === i.value).length,
    total: inputs.length,
    changed: before.flatMap(([key, value]) =>
      now.get(key) === value
        ? []
        : [{ field: key.slice(group.id.length + 1), before: value, now: now.get(key) ?? null }],
    ),
  }
}
