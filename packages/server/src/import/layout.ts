import type { ColumnRole, CsvLayout } from '@kanean/shared'
import { parseAmount, parseBalanceLoose, parseDateIso, toHankaku } from './normalize.js'
import { withDedupHashes, type ParsedRowDraft, type ParseError, type ParseResult } from './types.js'

/**
 * 一覧に無い銀行・カードの CSV を、列ごとの役割（CsvLayout）に従って読む（csv-format §8）。
 *
 * 対象は「1行が1取引」のファイル。1つの明細がいくつもの種類の行に分かれるもの（三菱UFJ-VISA など）は、
 * parsers/ の専用の読み取りが受け持つ。
 *
 * - 見出しを登録してあれば、その行を探して次の行から読む。前置きの行数や列の並びが変わっても読め、
 *   違うファイルを渡されたら止まる。
 * - 金額の無い行、日付も金額も読めない行（見出し・注記）、合計の行は、取引でないので飛ばす。
 *   日付か金額の片方だけが読めない行は、取引の読み落としなので errors に残す（C-9）。
 */

/** 読み方が正しくない、またはファイルに合わない。 */
export class LayoutError extends Error {}

const ROLES: readonly ColumnRole[] = [
  'date',
  'year',
  'month',
  'day',
  'text',
  'out',
  'in',
  'signed',
  'amount',
  'direction',
  'balance',
]
const MAX = 256
const isTexts = (v: unknown): v is string[] =>
  Array.isArray(v) && v.length <= MAX && v.every((t) => typeof t === 'string')

/** 取引を読むのに足りない項目。 */
export function lackingRoles({
  roles,
  outValues,
}: Pick<CsvLayout, 'roles' | 'outValues'>): string[] {
  const has = (...all: ColumnRole[]) => all.every((r) => roles.includes(r))
  return [
    ...(has('date') || has('year', 'month', 'day') ? [] : ['取引日']),
    ...(has('out') ||
    has('in') ||
    has('signed') ||
    (has('amount', 'direction') && outValues.length > 0)
      ? []
      : ['金額']),
  ]
}

/** 外から渡された読み方の形を確かめる。 */
export function layoutFrom(raw: unknown): CsvLayout {
  const { header = null, roles, outValues = [] } = (raw ?? {}) as Partial<CsvLayout>
  const known =
    Array.isArray(roles) &&
    roles.length <= MAX &&
    roles.every((r) => r === null || ROLES.includes(r))
  if (!known || !(header === null || isTexts(header)) || !isTexts(outValues))
    throw new LayoutError('CSV の読み方の指定が正しくありません')
  return { header, roles, outValues }
}

/** 登録して使える読み方か。取引日と金額の列が決まっていなければ使えない。 */
export function checkLayout(raw: unknown): CsvLayout {
  const layout = layoutFrom(raw)
  const lacking = lackingRoles(layout)
  if (lacking.length > 0) throw new LayoutError(`${lacking.join('と')}の列を選んでください`)
  return layout
}

/** 見出しの文字を見比べられる形にする。 */
export const foldHeader = (text: string): string =>
  text.normalize('NFKC').replace(/\s/g, '').toLowerCase()

/** 行の終わりのカンマでできた、名前の無い列を落とす。 */
export const trimEnd = (header: readonly string[]): string[] =>
  header.slice(
    0,
    header.reduce((n, h, i) => (h.trim() === '' ? n : i + 1), 0),
  )

/** 見出しの行を探し、読み始める行と、その並びでの役割を返す。 */
export function locate(
  { header, roles }: CsvLayout,
  rows: readonly (readonly string[])[],
): { start: number; roles: CsvLayout['roles'] } {
  if (!header) return { start: 0, roles }
  const names = header.map(foldHeader)
  const used = roles.flatMap((role, i) => (role ? [i] : []))
  for (const [at, row] of rows.entries()) {
    const cells = row.map(foldHeader)
    if (used.every((i) => cells[i] === names[i])) return { start: at + 1, roles }
    // 列が増えたり入れ替わったりしたファイル。使う列の名前がそろっていれば、名前のほうに合わせる。
    const moved: CsvLayout['roles'] = cells.map(() => null)
    const found = used.every((i) => {
      const to = cells.findIndex((c, j) => c === names[i] && moved[j] === null)
      if (to >= 0) moved[to] = roles[i]
      return to >= 0
    })
    if (found) return { start: at + 1, roles: moved }
  }
  throw noHeader(used.map((i) => header[i]))
}

/** 見出しが見つからない。違う銀行・カードのファイルを渡されたときに起きる。 */
export const noHeader = (names: readonly string[]): LayoutError =>
  new LayoutError(
    `この口座の明細にあるはずの見出し（${names.join('・')}）が、この CSV にはありません。別の銀行・カードのファイルでないか確かめてください`,
  )

/** セルの文字。「-」だけのセルは空とみなす。 */
export const cellOf = (cols: readonly string[], i: number): string => {
  const text = toHankaku(cols[i] ?? '').trim()
  return /^[-−ー―*]+$/.test(text) ? '' : text
}

/** 役割に従って1行を読む関数の組。読み取れない値は RangeError。 */
export function rowReader({ roles, outValues }: Pick<CsvLayout, 'roles' | 'outValues'>) {
  const at = (role: ColumnRole) => roles.flatMap((r, i) => (r === role ? [i] : []))
  const [date] = at('date')
  const parts = [at('year')[0], at('month')[0], at('day')[0]]
  const [balance] = at('balance')
  const [direction] = at('direction')
  const texts = at('text')
  const paid = at('out')
  const received = [...at('in'), ...at('signed')]
  const plain = at('amount')
  const outs = new Set(outValues.map((v) => toHankaku(v).trim()))
  const sum = (cols: readonly string[], columns: readonly number[]) =>
    columns.reduce((total, i) => total + parseAmount(cellOf(cols, i)), 0)

  const dateText = (cols: readonly string[]) =>
    date === undefined ? parts.map((i) => cellOf(cols, i)).join('/') : cellOf(cols, date)
  return {
    hasDate: (cols: readonly string[]) => /\d/.test(dateText(cols)),
    date: (cols: readonly string[]) => parseDateIso(dateText(cols)),
    /** 口座のお金の増減。入金はプラス、出金はマイナス。金額の欄がどれも空なら 0。 */
    amount: (cols: readonly string[]) => {
      if (plain.length > 0)
        return Math.abs(sum(cols, plain)) * (outs.has(cellOf(cols, direction)) ? -1 : 1)
      return sum(cols, received) - sum(cols, paid)
    },
    text: (cols: readonly string[]) =>
      texts
        .map((i) => cellOf(cols, i))
        .filter(Boolean)
        .join(' '),
    balance: (cols: readonly string[]) =>
      balance === undefined ? null : parseBalanceLoose(cols[balance]),
  }
}

const TOTAL = /^(合計|小計|総計|計$)|(合計|小計|総計)$/

/** 値、または読み取れなかった理由。 */
function attempt<T>(
  read: () => T,
): { value: T; error?: undefined } | { value?: undefined; error: string } {
  try {
    return { value: read() }
  } catch (e) {
    return { error: (e as Error).message }
  }
}

/** 読み方に従って、CSV の行を取引にする。 */
export function readRows(layout: CsvLayout, rows: readonly (readonly string[])[]): ParseResult {
  const { start, roles } = locate(layout, rows)
  const read = rowReader({ roles, outValues: layout.outValues })
  const out: ParsedRowDraft[] = []
  const errors: ParseError[] = []
  for (const [i, cols] of rows.entries()) {
    if (i < start) continue
    const amount = attempt(() => read.amount(cols))
    if (amount.value === 0) continue
    const date = attempt(() => read.date(cols))
    const description = read.text(cols)
    if (
      date.value === undefined &&
      (amount.value === undefined ||
        (!read.hasDate(cols) && (description === '' || TOTAL.test(description))))
    )
      continue
    if (date.value === undefined || amount.value === undefined) {
      errors.push({ rowNo: i + 1, raw: cols.join(','), message: (date.error ?? amount.error)! })
      continue
    }
    out.push({
      txnDate: date.value,
      amount: Math.abs(amount.value),
      direction: amount.value > 0 ? 'in' : 'out',
      description,
      balance: read.balance(cols),
      rawPayload: JSON.stringify(cols),
    })
  }
  return { rows: withDedupHashes(out), errors }
}
