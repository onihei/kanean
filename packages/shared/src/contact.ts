/** 連絡先の書き方の揃え方。事業者と取引先に共通。 */
import { foldText } from './text.js'

const plain = (text: string): string =>
  text
    .normalize('NFKC')
    .replace(/[‐‑‒–—―−ー]/g, '-')
    .trim()

/** 適格請求書発行事業者の登録番号を「T＋13桁」に揃える。T を付け忘れた13桁も受ける。形が違えば null。 */
export function registrationNumber(text: string): string | null {
  const m = /^T?(\d{13})$/.exec(plain(text).toUpperCase().replace(/[\s-]/g, ''))
  return m && `T${m[1]}`
}

/** 郵便番号を「123-4567」に揃える。7桁でなければ null。 */
export function postalCode(text: string): string | null {
  const digits = plain(text).replace(/\D/g, '')
  return digits.length === 7 ? `${digits.slice(0, 3)}-${digits.slice(3)}` : null
}

/** 番号の頭で決まる区切り方（上から当てはめる）。市外局番の長さは地域によって違うので、ほかは決められない。 */
const PHONE_SHAPES: readonly RegExp[] = [
  /^(0800)(\d{3})(\d{4})$/,
  /^(0[5-9]0)(\d{4})(\d{4})$/,
  /^(0120|0570)(\d{3})(\d{3})$/,
  /^(0[36])(\d{4})(\d{4})$/,
]

/** 電話番号を、ハイフンで3つに分ける（申告書の欄が3つに分かれている）。どこで分けるか決められなければ null。 */
export function phoneNumber(text: string): string | null {
  const parts = plain(text)
    .split(/[-()\s]+/)
    .filter(Boolean)
  const digits = parts.join('')
  if (!/^0\d{9,10}$/.test(digits)) return null
  if (parts.length === 3) return parts.join('-')
  if (parts.length === 2 && parts[0].length < digits.length - 4)
    return [parts[0], digits.slice(parts[0].length, -4), digits.slice(-4)].join('-')
  return (
    PHONE_SHAPES.map((shape) => shape.exec(digits))
      .find((m) => m !== null)
      ?.slice(1)
      .join('-') ?? null
  )
}

const FORMS: Record<string, string> = {
  '(株)': '株式会社',
  '(有)': '有限会社',
  '(同)': '合同会社',
  '(一社)': '一般社団法人',
  '(一財)': '一般財団法人',
}

/**
 * 取引先の名前が同じかを比べるための形。全角と半角、空白、㈱ と 株式会社 の違いをそろえる。
 * 法人格そのものは外さない（株式会社ミナトと有限会社ミナトは、別の会社）。
 */
export const partnerKey = (name: string): string =>
  foldText(name)
    .replace(/\((?:株|有|同|一社|一財)\)/g, (form) => FORMS[form])
    .replace(/[\s・.,]/g, '')
