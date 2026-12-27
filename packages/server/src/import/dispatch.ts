import type { CsvLayout } from '@kanean/shared'
import { parseCsv } from '@kanean/shared'
import { readRows } from './layout.js'
import { decodeCsv } from './normalize.js'
import { parseBankShinsei, parseBankUfj } from './parsers/banks.js'
import { parseCardMufgVisa } from './parsers/cardMufgVisa.js'
import type { ParseResult, SourceType } from './types.js'

const PARSERS: Record<SourceType, (text: string) => ParseResult> = {
  bank_ufj: parseBankUfj,
  bank_shinsei: parseBankShinsei,
  card_mufg_visa: parseCardMufgVisa,
}

/**
 * CSV ファイルを取引にする（成功行＋失敗行）。組込の形式は専用の読み取りで、
 * 一覧に無い銀行・カードは、登録した読み方（呼び出し側が DB から引いて渡す）で読む。
 */
export function parseFile(how: SourceType | CsvLayout, buf: Buffer): ParseResult {
  const text = decodeCsv(buf)
  return typeof how === 'string' ? PARSERS[how](text) : readRows(how, parseCsv(text))
}
