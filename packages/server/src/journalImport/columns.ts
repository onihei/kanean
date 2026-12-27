import type { JournalColumn, JournalItem, JournalLayout } from '@kanean/shared'
import { cellOf, foldHeader, LayoutError, trimEnd } from '../import/layout.js'
import { parseAmount, parseDateIso } from '../import/normalize.js'

/**
 * 仕訳帳の CSV の、どの列に何が入っているかを決める（csv-format §9.1）。
 *
 * 会計ソフトの書き出しは3つの形に分かれる。
 * - 1行に借方と貸方が並び、見出しがある形
 * - 1行に片側だけを書き、見出しがある形（このアプリの仕訳帳の CSV もこの形）
 * - 見出しが無く、先頭の列の番号（2000・2110 など）で行の役目を表す形。列の並びは決まっている
 */

type Cells = readonly string[]
type Roles = JournalLayout['roles']

const ITEMS: readonly JournalItem[] = ['account', 'sub', 'partner', 'department', 'tax', 'amount']
export const JOURNAL_COLUMNS: readonly JournalColumn[] = [
  ...(['date', 'slip', 'text', 'memo', 'item', 'flag', 'side'] as const),
  ...ITEMS,
  ...ITEMS.flatMap((i) => [`debit.${i}`, `credit.${i}`] as const),
]

/** 行の役目を表す番号。1行で完結するもの、複数行の最初・途中・最後。 */
export const FLAGS = {
  single: ['2000', '2111'],
  first: ['2110'],
  middle: ['2100'],
  last: ['2101'],
} as const
const isFlag = (text: string | undefined): boolean =>
  Object.values(FLAGS).some((codes) => (codes as readonly string[]).includes((text ?? '').trim()))
/** 番号で始まる形の列の並び。 */
const FLAGGED: Roles = [
  ...(['flag', 'slip', null, 'date'] as const),
  ...([
    'debit.account',
    'debit.sub',
    'debit.department',
    'debit.tax',
    'debit.amount',
    null,
  ] as const),
  ...([
    'credit.account',
    'credit.sub',
    'credit.department',
    'credit.tax',
    'credit.amount',
    null,
  ] as const),
  ...(['text', null, null, null, null, 'memo'] as const),
]

/** 見出しの言葉。no に当たるものは、似ているが別の列。 */
const WORDS: readonly {
  role: 'date' | 'slip' | 'text' | 'memo' | 'side' | 'item'
  yes: RegExp
  no?: RegExp
}[] = [
  {
    role: 'date',
    yes: /取引日|仕訳日|伝票日付|計上日|発生日|年月日|^日付$|^date$/,
    no: /作成|更新|登録|期日|決済/,
  },
  { role: 'slip', yes: /(取引|伝票|仕訳|証憑|整理|管理)(no\.?|番号|id)|^no\.?$|^番号$/, no: /行/ },
  { role: 'side', yes: /^(借.?貸|貸.?借)(区分)?$/ },
  { role: 'memo', yes: /メモ$|^memo$/, no: /タグ/ },
  { role: 'text', yes: /摘要|適用|内容|備考|^description$/ },
  { role: 'item', yes: /品目/, no: /コード/ },
]
const ITEM_WORDS: readonly { item: JournalItem; yes: RegExp; no?: RegExp }[] = [
  { item: 'sub', yes: /補助|枝番/, no: /コード|番号/ },
  { item: 'account', yes: /科目/, no: /コード|番号|区分/ },
  { item: 'department', yes: /部門/, no: /コード|番号/ },
  { item: 'partner', yes: /取引先|相手先|得意先|仕入先/, no: /コード|番号/ },
  { item: 'tax', yes: /税区分|課税区分|消費税区分/, no: /コード/ },
  { item: 'amount', yes: /金額/, no: /税額|税金額|外貨|外税/ },
]
const DEBIT = /^\(?借方?\)?/
const CREDIT = /^\(?貸方?\)?/

const reads = (read: (text: string) => unknown, text: string | undefined): boolean => {
  try {
    read(text ?? '')
    return true
  } catch {
    return false
  }
}
const isDate = (text: string | undefined) => reads(parseDateIso, text)

/** 見出し1つの意味。「借方」「貸方」だけの見出しは、中身を見て科目か金額かを決めるので、向きだけを返す。 */
function meaning(name: string): JournalColumn | 'debit' | 'credit' | null {
  const word = WORDS.find((w) => w.yes.test(name) && !w.no?.test(name))
  if (word) return word.role
  const side = DEBIT.test(name) ? 'debit' : CREDIT.test(name) ? 'credit' : null
  const rest = side ? name.replace(side === 'debit' ? DEBIT : CREDIT, '') : name
  if (side && rest === '') return side
  const item = ITEM_WORDS.find((w) => w.yes.test(rest) && !w.no?.test(rest))?.item
  return item ? (side ? `${side}.${item}` : item) : null
}

/** 仕訳を読むのに足りない列。 */
export function lackingColumns(roles: Roles): string[] {
  const has = (role: JournalColumn) => roles.includes(role)
  const bothAccounts = has('debit.account') && has('credit.account')
  const bothAmounts = has('debit.amount') && has('credit.amount')
  return [
    ...(has('date') ? [] : ['取引日']),
    ...(bothAccounts || has('account')
      ? []
      : has('debit.account')
        ? ['貸方の科目']
        : has('credit.account')
          ? ['借方の科目']
          : ['借方の科目', '貸方の科目']),
    ...(bothAmounts || (has('amount') && (bothAccounts || has('side'))) ? [] : ['金額']),
  ]
}

/** 外から渡された読み方の形を確かめる。 */
export function journalLayoutFrom(raw: unknown): JournalLayout {
  const { header = null, roles } = (raw ?? {}) as Partial<JournalLayout>
  const texts =
    header === null || (Array.isArray(header) && header.every((h) => typeof h === 'string'))
  if (
    !texts ||
    !Array.isArray(roles) ||
    roles.length > 256 ||
    !roles.every((r) => r === null || JOURNAL_COLUMNS.includes(r))
  )
    throw new LayoutError('列の読み方の指定が正しくありません')
  return { header, roles }
}

/** 仕訳帳の CSV の読み方を決める。見出しが見つからなければ、列の意味は選んでもらう。 */
export function detectJournalLayout(rows: readonly Cells[]): JournalLayout {
  const flagged = rows.filter((r) => isFlag(r[0]) && r.length >= 17 && isDate(r[3]))
  if (flagged.length > 0) return { header: null, roles: [...FLAGGED] }
  const found = rows.slice(0, 50).flatMap((row) => {
    const header = trimEnd(row)
    const roles = rolesOf(header, rows)
    return lackingColumns(roles).length === 0 ? [{ header, roles }] : []
  })[0]
  if (found) return found
  // 知らない見出し。日付がいちばん多く並ぶ列を探し、その最初の行のすぐ上を見出しとみなして、分かった列だけ付けて返す。
  const width = Math.max(0, ...rows.slice(0, 50).map((r) => r.length))
  const [dates] = [...Array(width).keys()]
    .map((at) => ({ at, rows: rows.flatMap((r, i) => (isDate(r[at]) ? [i] : [])) }))
    .sort((a, b) => b.rows.length - a.rows.length || a.at - b.at)
  const first = dates?.rows[0] ?? 0
  const above = first > 0 ? trimEnd(rows[first - 1]) : []
  const header = above.length >= 3 ? above : null
  const roles = header ? rolesOf(header, rows) : (rows[first] ?? []).map(() => null)
  if (dates && dates.rows.length > 0 && !roles.includes('date')) roles[dates.at] = 'date'
  return { header, roles }
}

/** 見出しから、列ごとの意味を決める。同じ意味の列が2つあれば、先のものを使う。 */
function rolesOf(header: Cells, rows: readonly Cells[]): Roles {
  const roles: Roles = header.map(() => null)
  const take = (at: number, role: JournalColumn) => {
    if (!roles.includes(role)) roles[at] = role
  }
  const names = header.map((h) => foldHeader(h).replace(/[「」【】[\]]/g, ''))
  const sides: { at: number; side: 'debit' | 'credit' }[] = []
  for (const [at, name] of names.entries()) {
    const found = meaning(name)
    if (found === 'debit' || found === 'credit') sides.push({ at, side: found })
    else if (found) take(at, found)
  }
  for (const { at, side } of sides) {
    const values = rows
      .filter((r) => foldHeader(r[at] ?? '') !== names[at] && cellOf(r, at) !== '')
      .slice(0, 50)
    const numeric = values.length > 0 && values.every((r) => reads(parseAmount, r[at]))
    take(at, numeric ? `${side}.amount` : `${side}.account`)
  }
  return roles
}
