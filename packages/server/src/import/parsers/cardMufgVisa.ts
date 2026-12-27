import { parseCsv } from '@kanean/shared'
import { foldHeader, noHeader } from '../layout.js'
import { parseAmount, parseDateIso, toHankaku } from '../normalize.js'
import {
  type ParsedRowDraft,
  type ParseResult,
  type ParseError,
  withDedupHashes,
} from '../types.js'

/** 使う列の見出し。「ご利用金額（円）」のように後ろに添え書きが付くので、頭の文字で探す。 */
const HEADER = { status: '確定情報', shop: 'ご利用店名', date: 'ご利用日', amount: 'ご利用金額' }

export interface CardParseOptions {
  /** 未確定の行も取り込む（既定は確定だけ。§2.4）。 */
  includeUnconfirmed?: boolean
}

/**
 * 三菱UFJ-VISA カード利用明細（card_mufg_visa・csv-format §2）。
 * 取引・名義・注記・登録番号の行が混ざるので、一覧に無いカードの読み取り（layout.ts）とは別に持つ。
 * 取引日は利用日（発生主義）。返品はマイナスで書かれているので、向きを逆にする。
 */
export function parseCardMufgVisa(text: string, options: CardParseOptions = {}): ParseResult {
  const rows = parseCsv(text)
  const names = Object.values(HEADER)
  const column = (cols: readonly string[], name: string) =>
    cols.findIndex((c) => foldHeader(c).startsWith(name))
  const start = rows.findIndex((cols) => names.every((name) => column(cols, name) >= 0))
  if (start < 0) throw noHeader(names)
  const at = {
    status: column(rows[start], HEADER.status),
    shop: column(rows[start], HEADER.shop),
    date: column(rows[start], HEADER.date),
    amount: column(rows[start], HEADER.amount),
  }

  const out: ParsedRowDraft[] = []
  const errors: ParseError[] = []
  for (const [i, cols] of rows.entries()) {
    // 取引の行は、確定情報と利用日の両方が入っている。日付が読めるかどうかでは決めない（読み落としに気づけなくなる）。
    const status = cols[at.status]?.trim()
    const date = cols[at.date]?.trim()
    if (
      i <= start ||
      !date ||
      !(status === '確定' || (status === '未確定' && options.includeUnconfirmed))
    )
      continue
    try {
      const amount = parseAmount(cols[at.amount])
      if (amount === 0) continue
      out.push({
        txnDate: parseDateIso(date),
        amount: Math.abs(amount),
        direction: amount < 0 ? 'in' : 'out',
        description: toHankaku(cols[at.shop] ?? '').trim(),
        rawPayload: JSON.stringify(cols),
      })
    } catch (err) {
      errors.push({ rowNo: i + 1, raw: cols.join(','), message: (err as Error).message })
    }
  }
  return { rows: withDedupHashes(out), errors }
}
