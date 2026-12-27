import iconv from 'iconv-lite'
import { YEN_MAX } from '@kanean/shared'

/** 取込の共通正規化（csv-format §0）。 */

/** 全角英数記号→半角、全角スペース→半角スペースに正規化。 */
export function toHankaku(input: string): string {
  return input
    .replace(/[！-～]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .replace(/\u3000/g, ' ')
}

/**
 * CSV を文字列へ（C-1）。UTF-8 として正しく読めれば UTF-8（BOM は除く）、読めなければ Shift_JIS。
 * 日本語の入った Shift_JIS が、たまたま正しい UTF-8 になることはない。
 */
export function decodeCsv(buf: Buffer): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf)
  } catch {
    return iconv.decode(buf, 'Shift_JIS')
  }
}

/** 金額の文字列を整数（円）へ。カンマ・全角・通貨の記号を除き、△・▲・括弧書きはマイナスとみなす。空は 0。 */
export function parseAmount(input: string | undefined | null): number {
  const text = toHankaku(input ?? '').replace(/[,\s円¥￥\\]/g, '')
  if (text === '') return 0
  const minus = /^[△▲−]|^\(.+\)$/.test(text)
  const digits = text.replace(/^[△▲−(]|\)$/g, '')
  if (!/^[-+]?\d+(\.\d+)?$/.test(digits))
    throw new RangeError(`金額として読み取れません: 「${input}」`)
  const amount = Math.trunc(minus ? -Number(digits) : Number(digits))
  if (Math.abs(amount) > YEN_MAX) throw new RangeError(`金額の桁が多すぎます: 「${input}」`)
  return amount
}

/**
 * 残高列を整数（円）化。空・解釈不能は null を返す（突合の補助情報なので、
 * 残高が壊れていても取引行そのものは失敗させない＝部分取込 C-9 と整合）。
 */
export function parseBalanceLoose(input: string | undefined | null): number | null {
  if (!input?.trim()) return null
  try {
    return parseAmount(input)
  } catch {
    return null
  }
}

/**
 * 日付を ISO8601(YYYY-MM-DD)へ（C-3）。区切りは / - . 年月日、または区切りなし（20260501）。
 * 年は西暦の4桁・2桁と令和。後ろに時刻や曜日が付いていてもよい。
 */
export function parseDateIso(input: string): string {
  const text = toHankaku(input).trim()
  const m =
    text.match(
      /^(\d{4}|\d{2}|(?:R|令和)\.?(?:\d{1,2}|元))[/.\-年](\d{1,2})[/.\-月](\d{1,2})日?(?!\d)/i,
    ) ?? text.match(/^(\d{4}|\d{2})(\d{2})(\d{2})$/)
  if (m) {
    const iso = `${fullYear(m[1])}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`
    // 2月30日のような日は、Date が翌月に直してしまうので見分けられる。
    const date = new Date(`${iso}T00:00:00Z`)
    if (!Number.isNaN(date.getTime()) && date.toISOString().startsWith(iso)) return iso
  }
  throw new RangeError(`日付として読み取れません: 「${input}」`)
}

/** 2桁の年は、20より小さければ令和とみなす（いまの帳簿に 2010年代の明細は入らない）。 */
function fullYear(text: string): number {
  const n = text.endsWith('元') ? 1 : Number(text.replace(/\D/g, ''))
  if (text.length === 4 && /^\d+$/.test(text)) return n
  return /^\d/.test(text) && n >= 20 ? 2000 + n : 2018 + n
}
