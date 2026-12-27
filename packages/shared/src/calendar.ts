/** 日付の計算。日付は YYYY-MM-DD の文字列で持つ。 */

const DAY = 86_400_000
const iso = (year: number, monthIndex: number, day: number): string =>
  new Date(Date.UTC(year, monthIndex, day)).toISOString().slice(0, 10)
const parts = (date: string): [number, number, number] => [
  Number(date.slice(0, 4)),
  Number(date.slice(5, 7)) - 1,
  Number(date.slice(8, 10)),
]

/** 実在する日付か（桁の形だけでなく、2月30日や13月も弾く）。 */
export function isDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  return iso(...parts(value)) === value
}

export const addDays = (date: string, days: number): string =>
  new Date(Date.parse(date) + days * DAY).toISOString().slice(0, 10)

/** from から to までの日数。 */
export const daysBetween = (from: string, to: string): number =>
  Math.round((Date.parse(to) - Date.parse(from)) / DAY)

/** 何か月後の月か（日は見ない）。 */
export function monthsBetween(from: string, to: string): number {
  const [y1, m1] = parts(from)
  const [y2, m2] = parts(to)
  return (y2 - y1) * 12 + m2 - m1
}

/** months か月後の月の、day 日。その月に無い日（31日など）は月末になる。 */
export function dayOfMonth(date: string, months: number, day: number): string {
  const [y, m] = parts(date)
  return iso(y, m + months, Math.min(day, Number(iso(y, m + months + 1, 0).slice(8))))
}

const isMonthEnd = (date: string): boolean => dayOfMonth(date, 0, 31) === date

/** months か月後の同じ日。月末は月末のまま動かす。 */
export const addMonths = (date: string, months: number): string =>
  dayOfMonth(date, months, isMonthEnd(date) ? 31 : parts(date)[2])

/** 支払いの約束。請求日の month か月後の day 日（31=月末）。 */
export interface PaymentTerm {
  month: number
  day: number
}

/** 請求日と支払期限が、どういう約束になっているか。 */
export const termBetween = (issued: string, due: string): PaymentTerm => ({
  month: monthsBetween(issued, due),
  day: isMonthEnd(due) ? 31 : parts(due)[2],
})

export const dueOn = (issued: string, { month, day }: PaymentTerm): string =>
  dayOfMonth(issued, month, day)

/** 月の前に書く年。「2026年」「令和8年」「R8.」「26年」。 */
const YEAR_BEFORE = String.raw`(?:令和|R)\s*(?:[\d０-９]{1,2}|元)\s*[年./]\s*|[\d０-９]{4}\s*[年./]\s*|[\d０-９]{2}\s*年\s*`
const MONTH = String.raw`[\d０-９]{1,2}`
/** 「分」「度」「号」の付く月の並び。「11月分」「9・10月号」「2026年12月〜2027年1月分」。 */
const MONTH_RUN = new RegExp(
  String.raw`(?:(?:${YEAR_BEFORE})?${MONTH}\s*月?\s*[・、,，〜～~\-－−]\s*)*(?:${YEAR_BEFORE})?${MONTH}\s*月(?=\s*[分度号])`,
  'g',
)
const ONE_MONTH = new RegExp(
  String.raw`(${YEAR_BEFORE})?(${MONTH})(?=\s*(?:月|[・、,，〜～~\-－−]|$))`,
  'g',
)

const numberOf = (digits: string): number =>
  digits === '元' ? 1 : Number(digits.normalize('NFKC'))
/** もとの書き方（全角・頭の0）に合わせて書く。 */
const likeThis = (written: string, n: number): string => {
  const digits = /^[0０]/.test(written) ? String(n).padStart(2, '0') : String(n)
  return /[０-９]/.test(written)
    ? digits.replace(/\d/g, (d) => String.fromCharCode(d.charCodeAt(0) + 0xfee0))
    : digits
}

/** 「11月分」「2026年11月分」「令和8年11月度」「9・10月号」の月を、months か月先に進める（マイナスなら前に戻す）。年が書いてあれば、年も動かす。 */
export function shiftMonthNames(text: string, months: number): string {
  return text.replace(MONTH_RUN, (run) => {
    const named = [...run.matchAll(ONE_MONTH)].map((m) => numberOf(m[2]))
    if (named.some((n) => n < 1 || n > 12)) return run
    return run.replace(ONE_MONTH, (_, year: string | undefined, month: string) => {
      const at = numberOf(month) - 1 + months
      const movedYear = year?.replace(/[\d０-９]+|元/, (y) =>
        likeThis(y, numberOf(y) + Math.floor(at / 12)),
      )
      return `${movedYear ?? ''}${likeThis(month, (((at % 12) + 12) % 12) + 1)}`
    })
  })
}
