import type { ColumnRole, CsvLayout, CsvReading, CsvReadingResult } from '@kanean/shared'
import { parseCsv } from '@kanean/shared'
import { cellOf, foldHeader, lackingRoles, locate, readRows, trimEnd } from './layout.js'
import { decodeCsv, parseAmount, parseDateIso, toHankaku } from './normalize.js'
import { linkBalances } from './reconcile.js'
import type { ParsedRow } from './types.js'

/**
 * はじめて見る銀行・カードの CSV から、列の読み方を推測する（csv-format §8.3）。
 *
 * 1. 見出しの行を探す。日付と、金額か摘要の言葉があり、すぐ下に取引が続く行。前置き（口座番号・照会期間など）は飛ばす。
 * 2. 見出しの言葉で列の役割を決める。言葉で決まらない列は、値の形で決める。
 * 3. 残高の列があれば、残高のつながりで入金と出金の向きを確かめ、逆なら入れ替える。
 *
 * 決めきれない列は役割なしで返し、画面で選んでもらう。
 */

/** 推測に使う行の数。 */
const ENOUGH = 300
/** 画面に出す、もとの表の行と、読み取った取引の数。 */
const SAMPLE = 6
const SHOWN = 8

type Cells = readonly string[]
type Roles = (ColumnRole | null)[]

/** 見出しの言葉。先に書いたものほど確か。 */
type Words = readonly { yes: RegExp; no?: RegExp }[]
const DATE: Words = [
  { yes: /取引日|利用日|年月日|^日付|操作日|入出金日|取扱日/, no: /処理|支払|締/ },
  { yes: /日付|日$|date/, no: /支払|締/ },
]
const BALANCE: Words = [{ yes: /残高|現在.*高|balance/, no: /繰越|支払|利用/ }]
const BOTH: Words = [{ yes: /入出金|受払/, no: /日|区分|内容|明細|番号|id/ }]
const NOT_MONEY = /海外|現地|通貨|区分|日|番号|内容|入出金|手数料|先|回数|方法/
const IN: Words = [{ yes: /入金|預け?入れ?|預か?り|受入|受取|deposit|credit/, no: NOT_MONEY }]
const OUT: Words = [
  {
    yes: /出金|引き?出し?|払い?出し?|支払い?金?額|支払い?$|withdraw|debit/,
    no: new RegExp(`${NOT_MONEY.source}|月|総額`),
  },
]
const USED: Words = [
  { yes: /利用(金)?額/, no: NOT_MONEY },
  { yes: /金額|amount|請求額|支払総額/, no: new RegExp(`${NOT_MONEY.source}|月`) },
]
const REFUND: Words = [{ yes: /払い?戻し?額|返金額/, no: NOT_MONEY }]
const DIRECTION: Words = [{ yes: /区分|種別|type/, no: /支払|利用/ }]
const TEXT: Words = [
  {
    yes: /摘要|内容|店名|店舗|利用先|取引先|支払先|場所|箇所|詳細|商品|相手|依頼人|名称|メモ|備考|description|merchant|payee|detail|memo|name/,
    no: /日|金額|番号|区分|id$|コード|方法|利用者|支店|銀行名|金融機関|口座/,
  },
]

/** カードの明細にしか無い見出し。 */
const CARD = /利用(日|年月日|額|金額)/

const fits = (words: Words, name: string): boolean =>
  words.some(({ yes, no }) => yes.test(name) && !no?.test(name))

const reads = (read: (text: string) => unknown, text: string | undefined): boolean => {
  try {
    read(text ?? '')
    return true
  } catch {
    return false
  }
}
/** 区切りのある日付か、8桁の数字。6桁の数字（260501）は金額とも読めるので、見出しで日付と分かる列でだけ日付とみなす。 */
const isDate = (text: string | undefined): boolean =>
  !/^\d{0,7}$/.test(toHankaku(text ?? '').trim()) && reads(parseDateIso, text)
const isAmount = (cols: Cells, i: number): boolean =>
  cellOf(cols, i) !== '' && !isDate(cols[i]) && reads(parseAmount, cols[i])
const isYear = (text: string | undefined): boolean =>
  /^(19|20)\d{2}$/.test(toHankaku(text ?? '').trim())
const isUpTo = (max: number, text: string | undefined): boolean =>
  /^\d{1,2}$/.test(toHankaku(text ?? '').trim()) &&
  Number(toHankaku(text!)) >= 1 &&
  Number(toHankaku(text!)) <= max

/** 区分の値。「1」「2」だけのものは、1 が入金・2 が出金（全銀協の並び）。 */
const isOutValue = (value: string): boolean =>
  value === '2' || (/出|払|引|debit|withdraw/i.test(value) && !/入|受|預/.test(value))
const isInValue = (value: string): boolean =>
  value === '1' || (/入|受|預|credit|deposit/i.test(value) && !/出|払|引/.test(value))

export function detectLayout(rows: readonly Cells[]): CsvLayout {
  const at = headerRow(rows)
  const header = at < 0 ? null : trimEnd(rows[at])
  const body = rows.slice(at + 1)
  const columns = [
    ...Array(body.reduce((n, r) => Math.max(n, r.length), header?.length ?? 0)).keys(),
  ]
  const names = columns.map((c) => foldHeader(header?.[c] ?? ''))
  const roles: Roles = columns.map(() => null)

  const days = dateColumns(body, columns, names)
  days.forEach(
    (c, i) => (roles[c] = days.length === 1 ? 'date' : (['year', 'month', 'day'] as const)[i]),
  )
  const dated = (r: Cells) =>
    days.length === 1 ? reads(parseDateIso, r[days[0]]) : isYear(r[days[0]])
  const trades =
    days.length === 0
      ? []
      : body
          .filter((r) => dated(r) && r.some((_, i) => !days.includes(i) && isAmount(r, i)))
          .slice(0, ENOUGH)

  const filled = (c: number) => trades.filter((r) => cellOf(r, c) !== '')
  const numeric = (c: number) =>
    filled(c).length > 0 && filled(c).filter((r) => isAmount(r, c)).length >= filled(c).length * 0.9
  const table: Table = { columns, names, trades, filled, numeric, roles }
  readNames(table)
  if (lackingRoles({ roles, outValues: ['出金'] }).includes('金額')) readShapes(table)
  if (!roles.includes('text')) {
    const kinds = (c: number) => new Set(filled(c).map((r) => r[c])).size
    const [widest] = columns
      .filter((c) => roles[c] === null && !numeric(c) && filled(c).length > 0)
      .sort((a, b) => kinds(b) - kinds(a))
    if (widest !== undefined) roles[widest] = 'text'
  }
  return faceBalance({ header, roles, outValues: outValuesIn(roles, trades) }, rows)
}

interface Table {
  columns: readonly number[]
  /** 見比べられる形にした見出し。 */
  names: readonly string[]
  trades: readonly Cells[]
  /** その列が空でない取引。 */
  filled: (c: number) => readonly Cells[]
  /** 金額として読める値だけが入った列か。 */
  numeric: (c: number) => boolean
  roles: Roles
}

/** 見出しの行。すぐ下に取引が続く行を選ぶ。取引の無いファイルでは、見出しらしい最初の行。 */
function headerRow(rows: readonly Cells[]): number {
  const isHeader = (r: Cells) => {
    const names = r.map(foldHeader)
    return (
      names.some((n) => fits(DATE, n)) &&
      names.some((n) => [IN, OUT, USED, BOTH, TEXT].some((w) => fits(w, n))) &&
      !r.some((_, i) => isAmount(r, i))
    )
  }
  const above = (i: number) => {
    const day = rows[i].findIndex((v) => fits(DATE, foldHeader(v)))
    return rows
      .slice(i + 1, i + 6)
      .some(
        (r) =>
          (reads(parseDateIso, r[day]) || isYear(r[day])) &&
          r.some((_, c) => c !== day && isAmount(r, c)),
      )
  }
  const known = rows.flatMap((r, i) => (isHeader(r) ? [i] : []))
  const chosen = known.find(above) ?? known[0]
  if (chosen !== undefined) return chosen
  // 知らない言葉の見出し。最初の取引のすぐ上にある、日付も金額も無い行。
  const first = rows.findIndex((r) => r.some(isDate) && r.some((_, i) => isAmount(r, i)))
  const line = rows[first - 1]
  return line &&
    line.length === rows[first].length &&
    line.filter((v) => v.trim() !== '').length >= 3 &&
    !line.some((v, i) => isDate(v) || isAmount(line, i))
    ? first - 1
    : -1
}

/** 取引日の列。年・月・日が分かれていれば3列。 */
function dateColumns(
  body: readonly Cells[],
  columns: readonly number[],
  names: readonly string[],
): number[] {
  const rows = body.filter((r) => r.some((_, i) => isAmount(r, i))).slice(0, ENOUGH)
  const half = (test: (r: Cells) => boolean) =>
    rows.length > 0 && rows.filter(test).length > rows.length / 2
  const year = columns.find((c) =>
    half((r) => isYear(r[c]) && isUpTo(12, r[c + 1]) && isUpTo(31, r[c + 2])),
  )
  if (year !== undefined) return [year, year + 1, year + 2]
  for (const words of DATE) {
    const named = columns.find(
      (c) =>
        fits([words], names[c]) && (rows.length === 0 || half((r) => reads(parseDateIso, r[c]))),
    )
    if (named !== undefined) return [named]
  }
  const shaped = columns.find((c) => half((r) => isDate(r[c])))
  return shaped === undefined ? [] : [shaped]
}

/** 見出しの言葉で役割を決める。 */
function readNames({ columns, names, filled, numeric, roles }: Table): void {
  /** 言葉に合い、中身も合う最初の列。ある期間に入金が1件も無いと列がまるごと空になるので、空の列も認める。 */
  const find = (words: Words, blankToo = false) => {
    for (const word of words) {
      const hit = columns.find(
        (c) =>
          roles[c] === null &&
          fits([word], names[c]) &&
          (numeric(c) || (blankToo && filled(c).length === 0)),
      )
      if (hit !== undefined) return hit
    }
    return undefined
  }
  const put = (role: ColumnRole, c: number | undefined) => {
    if (c !== undefined) roles[c] = role
  }

  put('balance', find(BALANCE, true))
  const received = find(IN, true)
  const paid = find(OUT, true)
  if (received !== undefined && paid !== undefined) {
    put('in', received)
    put('out', paid)
  } else {
    const used = find(USED)
    const both = find(BOTH) ?? used ?? received ?? paid
    const direction = columns.find(
      (c) =>
        roles[c] === null &&
        fits(DIRECTION, names[c]) &&
        filled(c).length > 0 &&
        filled(c).every((r) => isOutValue(cellOf(r, c)) || isInValue(cellOf(r, c))),
    )
    if (both !== undefined && direction !== undefined) {
      put('amount', both)
      put('direction', direction)
    } else if (both !== undefined) {
      // カードの利用額は、使った額がプラスで書かれる。口座の入出金は、出金がマイナスで書かれる。
      const card = names.some((n) => CARD.test(n))
      const plus = filled(both).filter((r) => parseAmount(cellOf(r, both)) > 0).length
      const spent =
        both === paid ||
        (both === used && !roles.includes('balance') && (card || plus > filled(both).length / 2))
      put(both === received ? 'in' : spent ? 'out' : 'signed', both)
      put('in', find(REFUND, true))
    }
  }
  for (const c of columns)
    if (roles[c] === null && fits(TEXT, names[c]) && filled(c).length > 0 && !numeric(c))
      roles[c] = 'text'
}

/** 値の形だけで、金額と残高の列を決める。 */
function readShapes({ columns, trades, filled, numeric, roles }: Table): void {
  const free = columns.filter((c) => roles[c] === null && numeric(c))
  const always = free.filter((c) => filled(c).length === trades.length)
  const [a, b] = free.filter((c) => !always.includes(c))
  if (
    a !== undefined &&
    b !== undefined &&
    trades.every((r) => (cellOf(r, a) === '') !== (cellOf(r, b) === ''))
  ) {
    roles[a] = 'out'
    roles[b] = 'in'
    if (always.length > 0 && !roles.includes('balance')) roles[always.at(-1)!] = 'balance'
    return
  }
  // 支払回数（1）のような列を金額と取り違えないよう、値の種類の多い列を選ぶ。
  const kinds = (c: number) => new Set(filled(c).map((r) => r[c])).size
  const [amount] = always.sort((x, y) => kinds(y) - kinds(x) || x - y)
  if (amount !== undefined)
    roles[amount] = trades.some((r) => parseAmount(cellOf(r, amount)) < 0) ? 'signed' : 'out'
}

/** direction の列に出てくる値。 */
const directionsIn = (roles: Roles, rows: readonly Cells[]): string[] => {
  const c = roles.indexOf('direction')
  return c < 0
    ? []
    : [...new Set(rows.map((r) => cellOf(r, c)).filter(Boolean))].slice(0, 12).sort()
}
const outValuesIn = (roles: Roles, rows: readonly Cells[]): string[] =>
  directionsIn(roles, rows).filter(isOutValue)

/** 残高が前の取引とつながらない行の数。口座の最初の1行は、つながる相手が無くてよい。 */
const gaps = (rows: readonly ParsedRow[]): number =>
  linkBalances(
    rows.filter((r) => r.balance != null).sort((a, b) => a.txnDate.localeCompare(b.txnDate)),
  ).unrooted.length

/** 入金と出金を入れ替えたほうが残高がつながるなら、入れ替える。 */
function faceBalance(layout: CsvLayout, rows: readonly Cells[]): CsvLayout {
  if (lackingRoles(layout).length > 0 || !layout.roles.includes('balance')) return layout
  const flipped = {
    ...layout,
    roles: layout.roles.map((r) => (r === 'in' ? 'out' : r === 'out' ? 'in' : r)),
  }
  const now = gaps(readRows(layout, rows).rows)
  return now > 1 && gaps(readRows(flipped, rows).rows) < now ? flipped : layout
}

/** CSV を試しに読む。読み方を渡さなければ推測する。 */
export function readCsv(buf: Buffer, given: CsvLayout | null): CsvReading {
  const rows = parseCsv(decodeCsv(buf))
  const guessed = given ?? detectLayout(rows)
  const body = rows.slice(locate(guessed, rows).start).filter((r) => r.some((v) => v.trim() !== ''))
  // 入出金の区分を選んだばかりなら、出金を表す値を推測して埋める。
  const layout =
    guessed.outValues.length > 0
      ? guessed
      : { ...guessed, outValues: outValuesIn(guessed.roles, body) }
  const lacking = lackingRoles(layout)
  const trades = body.filter(
    (r) => (r.some(isDate) || r.some(isYear)) && r.some((_, i) => isAmount(r, i)),
  )
  const spendsOnly =
    layout.roles.includes('out') &&
    !['in', 'signed', 'balance'].some((r) => layout.roles.includes(r as ColumnRole))
  return {
    layout,
    sample: (trades.length > 0 ? trades : body).slice(0, SAMPLE),
    directions: directionsIn(layout.roles, body),
    kind: spendsOnly || layout.header?.some((h) => CARD.test(foldHeader(h))) ? 'card' : 'bank',
    lacking,
    result: lacking.length > 0 ? null : resultOf(readRows(layout, rows)),
  }
}

function resultOf({
  rows,
  errors,
}: {
  rows: readonly ParsedRow[]
  errors: CsvReadingResult['errors']
}): CsvReadingResult {
  const dates = rows.map((r) => r.txnDate).sort()
  const total = (direction: 'in' | 'out') =>
    rows.reduce((sum, r) => (r.direction === direction ? sum + r.amount : sum), 0)
  return {
    count: rows.length,
    from: dates[0] ?? '',
    to: dates.at(-1) ?? '',
    totalIn: total('in'),
    totalOut: total('out'),
    rows: rows.slice(0, SHOWN).map(({ txnDate, description, amount, direction, balance }) => ({
      txnDate,
      description,
      amount,
      direction,
      balance: balance ?? null,
    })),
    errors: errors.slice(0, SHOWN),
    errorCount: errors.length,
    balanceLinked: rows.some((r) => r.balance != null) ? gaps(rows) <= 1 : null,
  }
}
