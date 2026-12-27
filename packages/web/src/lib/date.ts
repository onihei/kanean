/** 日付の入力と表示。値は ISO（YYYY-MM-DD）で持ち、画面では「2026/12/25」と書く。 */

const pad = (n: number): string => String(n).padStart(2, '0')

export const todayIso = (now = new Date()): string =>
  `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`

/** 実在する日付なら ISO、しなければ null。 */
export function toIso(year: number, month: number, day: number): string | null {
  const d = new Date(Date.UTC(year, month - 1, day))
  if (d.getUTCFullYear() !== year || d.getUTCMonth() !== month - 1 || d.getUTCDate() !== day)
    return null
  return `${year}-${pad(month)}-${pad(day)}`
}

export { addDays, daysBetween } from '@kanean/shared'

export const slashDate = (iso: string): string => iso.replaceAll('-', '/')

/** 一覧の日付（「12/25」）。年は画面の年度で分かるので省く。 */
export const monthDay = (iso: string): string => iso.slice(5).replace('-', '/')

/** 「2026年1月5日」。 */
export const dateText = (iso: string): string =>
  `${Number(iso.slice(0, 4))}年${Number(iso.slice(5, 7))}月${Number(iso.slice(8))}日`

const WEEKDAYS = '日月火水木金土'
export const weekday = (iso: string): string => WEEKDAYS[new Date(`${iso}T00:00:00Z`).getUTCDay()]

/** 期限の日付。どの画面でも「2027年3月15日（月）」と書く。 */
export const deadlineText = (iso: string): string => `${dateText(iso)}（${weekday(iso)}）`

/** 元号の1年目の前の年（令和1年 = 2018 + 1）。 */
const ERAS: Record<string, number> = {
  R: 2018,
  令和: 2018,
  H: 1988,
  平成: 1988,
  S: 1925,
  昭和: 1925,
}

/** 先頭の和暦（R8・令和8年・平成元年）を西暦に直し、数字の並びに分ける。車検証や保証書は和暦で書いてある。 */
const splitDate = (text: string): string[] =>
  text
    .normalize('NFKC')
    .trim()
    .replace(/^(令和|平成|昭和|[RHS])\s*(元|\d{1,2})(?!\d)/i, (_, era: string, year: string) =>
      String(ERAS[era.toUpperCase()] + (year === '元' ? 1 : Number(year))),
    )
    .split(/[/\-.年月日\s]+/)
    .filter(Boolean)

/**
 * 打たれた文字を日付にする。伝票を続けて打つときの省略を受ける:
 * 「25」＝基準の月の25日、「1225」「12/25」＝基準の年の12月25日、「20261225」「2026/12/25」「R8/12/25」はそのまま。
 */
export function parseDateInput(text: string, base: string): string | null {
  const [baseYear, baseMonth] = base.split('-').map(Number)
  const parts = splitDate(text)
  if (parts.some((p) => !/^\d+$/.test(p))) return null
  const n = parts.map(Number)
  if (parts.length === 3) return toIso(n[0] < 100 ? 2000 + n[0] : n[0], n[1], n[2])
  if (parts.length === 2) return toIso(baseYear, n[0], n[1])
  if (parts.length !== 1) return null
  const s = parts[0]
  if (s.length <= 2) return toIso(baseYear, baseMonth, n[0])
  if (s.length <= 4) return toIso(baseYear, Number(s.slice(0, -2)), Number(s.slice(-2)))
  if (s.length === 6)
    return toIso(2000 + Number(s.slice(0, 2)), Number(s.slice(2, 4)), Number(s.slice(4)))
  if (s.length === 8) return toIso(Number(s.slice(0, 4)), Number(s.slice(4, 6)), Number(s.slice(6)))
  return null
}

/** 打たれた文字を年月（YYYY-MM）にする。「2020/4」「202004」「R2/4」「令和2年4月」。 */
export function parseMonthInput(text: string): string | null {
  const parts = splitDate(text)
  if (parts.some((p) => !/^\d+$/.test(p))) return null
  const [year, month] =
    parts.length === 1 && parts[0].length === 6
      ? [Number(parts[0].slice(0, 4)), Number(parts[0].slice(4))]
      : parts.map(Number)
  if (parts.length > 2 || month === undefined) return null
  return toIso(year < 100 ? 2000 + year : year, month, 1)?.slice(0, 7) ?? null
}
