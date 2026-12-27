import { phoneNumber, postalCode, registrationNumber } from '@kanean/shared'
import { trimToNull } from '../db/crudHelpers.js'

/** 事業者と取引先に共通の、入力の揃え方。揃えられない値は、理由を添えて断る。 */
const normalized =
  (read: (text: string) => string | null, problem: string) =>
  (v: string | null | undefined): string | null => {
    const text = trimToNull(v)
    if (text === null) return null
    const value = read(text)
    if (value === null) throw new Error(problem)
    return value
  }

export const normalizePostalCode = normalized(postalCode, '郵便番号は7桁の数字で入れてください')
export const normalizeInvoiceRegNo = normalized(
  registrationNumber,
  '登録番号は「T」と13桁の数字で入れてください',
)
/** 申告書の欄が3つに分かれているので、区切りが分かる形で持つ。 */
export const normalizePhone = normalized(
  phoneNumber,
  '電話番号は、市外局番のあとにハイフンを入れてください（例 0422-12-3456）',
)
