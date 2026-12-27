import { parseCsv, type CsvLayout } from '@kanean/shared'
import { readRows } from '../layout.js'
import type { ParseResult } from '../types.js'

/** 三菱UFJ銀行 普通預金（bank_ufj・csv-format §1）。 */
const UFJ: CsvLayout = {
  header: ['日付', '摘要', '摘要内容', '支払い金額', '預かり金額', '差引残高'],
  roles: ['date', 'text', 'text', 'out', 'in', 'balance'],
  outValues: [],
}

/** SBI新生銀行 普通預金（bank_shinsei・csv-format §3）。 */
const SHINSEI: CsvLayout = {
  header: ['取引日', '摘要', '出金金額', '入金金額', '残高', 'メモ'],
  roles: ['date', 'text', 'out', 'in', 'balance', 'text'],
  outValues: [],
}

export const parseBankUfj = (text: string): ParseResult => readRows(UFJ, parseCsv(text))
export const parseBankShinsei = (text: string): ParseResult => readRows(SHINSEI, parseCsv(text))
