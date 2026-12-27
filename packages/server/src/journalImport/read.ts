import { createHash } from 'node:crypto'
import type { JournalColumn, JournalItem, JournalLayout } from '@kanean/shared'
import { parseCsv } from '@kanean/shared'
import { foldHeader, LayoutError } from '../import/layout.js'
import { decodeCsv, parseAmount, parseDateIso } from '../import/normalize.js'
import type { ParseError } from '../import/types.js'
import { FLAGS } from './columns.js'

/**
 * 仕訳帳の CSV の行を、仕訳にまとめる（csv-format §9.2）。純関数。
 *
 * どこまでが1つの仕訳かは、行の番号（2110〜2101）→ 伝票番号 → 貸借がそろうまで、の順で決める。
 * 複合の仕訳は相手を「諸口」にして何行にも分けてあることが多いので、打ち消し合う諸口は外す。
 */

export type Side = 'debit' | 'credit'

export interface ReadLine {
  side: Side
  account: string
  sub: string
  partner: string
  department: string
  tax: string
  amount: number
}

export interface ReadEntry {
  /** ファイルの行番号（仕訳の最初の行）。 */
  rowNo: number
  date: string
  slip: string
  text: string
  memo: string
  lines: ReadLine[]
  /** 中身から作る印。同じ仕訳が2つ以上あれば、何個目かで変わる。伝票番号は、付け直されることがあるので入れない。 */
  hash: string
}

export interface ReadJournal {
  entries: ReadEntry[]
  errors: ParseError[]
}

/** 相手の科目がいくつもあることを表す、中身の無い科目。 */
const SUNDRY = /^(諸口|複合)$/
const TOTAL = /^(合計|小計|総計|計|月計|累計|前月繰越|次月繰越)$/

/** ファイルを行に分ける。タブ区切りの書き出しも読む。 */
export function journalRows(buf: Buffer): string[][] {
  const text = decodeCsv(buf)
  const [line = ''] = text.split(/\r?\n/, 1)
  if (!line.includes(',') && line.includes('\t'))
    return text.split(/\r?\n/).map((l) => l.split('\t').map((c) => c.replace(/^"(.*)"$/, '$1')))
  return parseCsv(text)
}

/** 読み始める行。見出しがあれば、その次の行。 */
export function bodyStart(
  { header, roles }: JournalLayout,
  rows: readonly (readonly string[])[],
): number {
  if (!header) return 0
  const used = header.flatMap((h, i) => (roles[i] ? [{ i, name: foldHeader(h) }] : []))
  const at = rows.findIndex((r) => used.every(({ i, name }) => foldHeader(r[i] ?? '') === name))
  if (at < 0) throw new LayoutError('選んだ見出しが、この CSV にはありません')
  return at + 1
}

interface Row {
  rowNo: number
  raw: string
  flag: string
  slip: string
  /** 空なら前の行の続き。 */
  date: string
  text: string
  memo: string
  lines: ReadLine[]
  error: string | null
}

const cell = (cols: readonly string[], i: number | undefined): string =>
  i === undefined ? '' : (cols[i] ?? '').replace(/\u3000/g, ' ').trim()

function rowReader(roles: JournalLayout['roles']) {
  const at = (role: JournalColumn): number | undefined => {
    const i = roles.indexOf(role)
    return i < 0 ? undefined : i
  }
  const columns = {
    flag: at('flag'),
    slip: at('slip'),
    date: at('date'),
    text: at('text'),
    memo: at('memo'),
    item: at('item'),
    side: at('side'),
  }
  const column = (side: Side, item: JournalItem): number | undefined =>
    at(`${side}.${item}`) ?? at(item)
  const both = at('debit.account') !== undefined || at('credit.account') !== undefined

  /** 1行に書いてある、借方か貸方の片側。書いていなければ null。 */
  const half = (cols: readonly string[], side: Side): ReadLine | null => {
    const read = (item: JournalItem) => cell(cols, column(side, item))
    const amount = parseAmount(read('amount'))
    const account = read('account')
    if (amount === 0) return null
    if (account === '') {
      // 金額が貸借共通の列なら、科目の無い側は、書いていないだけ。
      if (at('amount') !== undefined) return null
      throw new RangeError(
        `${side === 'debit' ? '借方' : '貸方'}に金額がありますが、科目がありません`,
      )
    }
    const line = {
      account,
      sub: read('sub'),
      partner: read('partner'),
      department: read('department'),
      tax: read('tax'),
    }
    // マイナスの金額は、反対側に立てた取消とみなす。
    return amount > 0
      ? { side, amount, ...line }
      : { side: side === 'debit' ? 'credit' : 'debit', amount: -amount, ...line }
  }
  const sidesOf = (cols: readonly string[]): readonly Side[] => {
    if (both || columns.side === undefined || at('amount') === undefined) return ['debit', 'credit']
    return /貸|credit/i.test(cell(cols, columns.side)) ? ['credit'] : ['debit']
  }

  return (cols: readonly string[], rowNo: number): Row => {
    const row: Row = {
      rowNo,
      raw: cols.join(','),
      flag: cell(cols, columns.flag),
      slip: cell(cols, columns.slip),
      date: '',
      text: cell(cols, columns.text),
      memo: cell(cols, columns.memo),
      lines: [],
      error: null,
    }
    try {
      const date = cell(cols, columns.date)
      if (date !== '') row.date = parseDateIso(date)
      row.lines = sidesOf(cols).flatMap((side) => half(cols, side) ?? [])
    } catch (e) {
      row.error = (e as Error).message
    }
    if (row.text === '')
      row.text = [...new Set([...row.lines.map((l) => l.partner), cell(cols, columns.item)])]
        .filter(Boolean)
        .join(' ')
    return row
  }
}

const total = (lines: readonly ReadLine[], side: Side): number =>
  lines.reduce((s, l) => (l.side === side ? s + l.amount : s), 0)
const isBalanced = (lines: readonly ReadLine[]): boolean =>
  total(lines, 'debit') === total(lines, 'credit')
const sundryOf = (rows: readonly Row[]): ReadLine[] =>
  rows.flatMap((r) => r.lines).filter((l) => SUNDRY.test(l.account))

/** この行は、いままとめている仕訳の続きか。 */
function continues(group: readonly Row[], row: Row): boolean {
  const [first] = group
  if (!first) return false
  if (row.flag !== '') return [...FLAGS.middle, ...FLAGS.last].some((code) => code === row.flag)
  if (row.date !== '' && row.date !== first.date) return false
  if (row.slip !== '' && first.slip !== '') return row.slip === first.slip
  if (row.date === '') return true
  // 番号が無ければ、貸借がそろい、諸口が打ち消し合うまでを1つの仕訳とみなす。
  return !isBalanced(group.flatMap((r) => r.lines)) || !isBalanced(sundryOf(group))
}

const yenText = (amount: number): string => `${amount.toLocaleString('ja-JP')}円`

function toEntry(group: readonly Row[]): Omit<ReadEntry, 'hash'> | { error: string } | null {
  const bad = group.find((r) => r.error !== null)
  if (bad) return { error: bad.error! }
  const [first] = group
  let lines = group.flatMap((r) => r.lines)
  if (lines.length === 0) return null
  if (first.date === '') return { error: '取引日がありません' }
  const sundry = sundryOf(group)
  if (sundry.length > 0 && isBalanced(sundry)) lines = lines.filter((l) => !sundry.includes(l))
  const [debit, credit] = [total(lines, 'debit'), total(lines, 'credit')]
  if (debit !== credit)
    return {
      error: `借方と貸方の合計が合いません（借方 ${yenText(debit)}・貸方 ${yenText(credit)}）`,
    }
  const texts = [...new Set(group.map((r) => r.text).filter(Boolean))]
  const memos = [...new Set(group.map((r) => r.memo).filter(Boolean))]
  return {
    rowNo: first.rowNo,
    date: first.date,
    slip: first.slip,
    text: texts.slice(0, 3).join('／') + (texts.length > 3 ? ' ほか' : ''),
    memo: memos.join('／'),
    lines,
  }
}

/** 読み方に従って、行を仕訳にまとめる。 */
export function readJournal(
  layout: JournalLayout,
  rows: readonly (readonly string[])[],
): ReadJournal {
  const read = rowReader(layout.roles)
  const entries: ReadEntry[] = []
  const errors: ParseError[] = []
  const seen = new Map<string, number>()
  let group: Row[] = []

  const finish = () => {
    if (group.length === 0) return
    const entry = toEntry(group)
    if (entry && 'error' in entry)
      errors.push({
        rowNo: (group.find((r) => r.error) ?? group[0]).rowNo,
        raw: group[0].raw,
        message: entry.error,
      })
    else if (entry) {
      const content = [
        entry.date,
        entry.text,
        ...entry.lines.flatMap((l) => [l.side, l.account, l.sub, l.amount]),
      ].join('\u001f')
      const nth = (seen.get(content) ?? 0) + 1
      seen.set(content, nth)
      entries.push({
        ...entry,
        hash: createHash('sha256').update(`${content}\u001f${nth}`).digest('hex').slice(0, 32),
      })
    }
    group = []
  }

  const start = bodyStart(layout, rows)
  const header = layout.header?.map(foldHeader)
  for (const [i, cols] of rows.entries()) {
    if (i < start || cols.every((c) => c.trim() === '')) continue
    // いくつかのファイルをつないだものでは、途中にも見出しがある。
    if (header && cols.length >= header.length && header.every((h, c) => foldHeader(cols[c]) === h))
      continue
    const row = read(cols, i + 1)
    if (row.date === '' && row.error === null && cols.some((c) => TOTAL.test(c.replace(/\s/g, ''))))
      continue
    if (!continues(group, row)) finish()
    group.push(row)
    if (row.flag !== '' && ![...FLAGS.first, ...FLAGS.middle].some((code) => code === row.flag))
      finish()
  }
  finish()
  return { entries, errors }
}
