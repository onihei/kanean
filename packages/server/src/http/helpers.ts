import iconv from 'iconv-lite'
import { eq } from 'drizzle-orm'
import { FISCAL_YEAR_HEADER } from '@kanean/shared'
import { syncCarryForward } from '../closing/carryForward.js'
import { syncOutsideDepreciation } from '../fixedAssets/outside.js'
import type { DbRouter, DataDb } from '../db/router.js'
import { fiscalYears } from '../db/data/schema.js'
import {
  closedYearMessage,
  getOpenFiscalYear,
  requireOpenFiscalYear,
  type FiscalYearRow,
} from '../db/lookups.js'
import { priorFiscalYearId } from '../reports/reports.js'
import type { ListEntriesFilter } from '../journal/entries.js'
import { DomainError } from './errors.js'

/**
 * /api ルーター群の共有ヘルパ。ここに置くのは「どのドメインでも同じでなければならない規約」だけ:
 * id ガード・CSV/PDF レスポンスの形・会計年度の解決。
 */

/**
 * ルートパラメータを整数 id として解釈する（:id / :lineId / :accountId / :subAccountId 共通ガード）。
 * 非整数（NaN・小数・指数表記等）は null。better-sqlite3 は NaN を bind しても changes:0 で
 * 「正常実行」するため、HTTP 境界で遮断しないと {ok:true} のサイレント偽成功になる。
 */
export function intParam(
  c: { req: { param: (name: string) => string | undefined } },
  name = 'id',
): number | null {
  const n = Number(c.req.param(name))
  return Number.isInteger(n) ? n : null
}

/** クエリ（status/from/to/q/accountId/limit）→ 仕訳一覧フィルタ。/entries と /reports/journal.csv で共有。 */
export function parseEntriesFilter(q: (key: string) => string | undefined): ListEntriesFilter {
  const status = q('status')
  const order = q('order')
  const int = (key: string): number | undefined => {
    const raw = q(key)
    return raw && /^\d+$/.test(raw) ? Number(raw) : undefined
  }
  return {
    status: status === 'all' || status === 'draft' ? status : 'confirmed',
    from: q('from'),
    to: q('to'),
    q: q('q'),
    accountId: int('accountId'),
    subAccountId: int('subAccountId'),
    counterpartyId: q('counterpartyId') === 'none' ? 'none' : int('counterpartyId'),
    taxCategoryId: int('taxCategoryId'),
    amountMin: int('amountMin'),
    amountMax: int('amountMax'),
    order: order === 'desc' || order === 'recent' ? order : 'asc',
    source: q('source'),
    offset: int('offset'),
    limit: int('limit'),
  }
}

/** Shift_JIS に変換できない文字（'?' へ落ちる文字）を重複なく抽出（先頭30種で打切）。 */
export function lossyShiftJisChars(text: string): string[] {
  const lost = new Set<string>()
  for (const ch of new Set(text)) {
    if (ch === '?') continue // '?' 自体は正当にマップされる
    if (iconv.decode(iconv.encode(ch, 'Shift_JIS'), 'Shift_JIS') !== ch) {
      lost.add(ch)
      if (lost.size >= 30) break
    }
  }
  return [...lost]
}

/** RFC5987 ext-value: encodeURIComponent が残す ' ( ) * ! も pct-encode する。 */
export function rfc5987(filename: string): string {
  return encodeURIComponent(filename).replace(
    /['()*!]/g,
    (ch) => '%' + ch.charCodeAt(0).toString(16).toUpperCase(),
  )
}

/** CSV レスポンス（UTF-8 BOM 付き＝Excel の文字化け回避、Content-Disposition 添付）。 */
export function csvResponse(
  c: { header: (k: string, v: string) => void; body: (b: string | ArrayBuffer) => Response },
  filename: string,
  body: string,
  encoding: 'utf8' | 'shift_jis' = 'utf8',
): Response {
  c.header('Content-Disposition', `attachment; filename*=UTF-8''${rfc5987(filename)}`)
  // Shift_JIS: UTF-8 を受け付けない外部ツールへの受け渡し用。BOM は付けない。
  if (encoding === 'shift_jis') {
    c.header('Content-Type', 'text/csv; charset=Shift_JIS')
    // Shift_JIS に無い文字（絵文字・em-dash・異体字等）は '?' へ落ちるため、欠落を検知して
    // ヘッダで通知する（黙って文字化けさせない。クライアントが警告表示する）。
    const lossy = lossyShiftJisChars(body)
    if (lossy.length > 0) c.header('X-Export-Lossy-Chars', encodeURIComponent(lossy.join('')))
    const buf = iconv.encode(body, 'Shift_JIS')
    return c.body(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer)
  }
  // UTF-8 BOM 付き（Excel の文字化け回避）。
  c.header('Content-Type', 'text/csv; charset=utf-8')
  return c.body(String.fromCharCode(0xfeff) + body)
}

/** PDF レスポンス（inline 表示・Content-Disposition。attachments/download と同じバイナリ流儀）。 */
export function pdfResponse(
  c: { header: (k: string, v: string) => void; body: (b: ArrayBuffer) => Response },
  filename: string,
  bytes: Uint8Array,
): Response {
  c.header('Content-Type', 'application/pdf')
  c.header('Content-Disposition', `inline; filename*=UTF-8''${rfc5987(filename)}`)
  return c.body(
    bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
  )
}

/** 帳簿を特定するのに使うコンテキストの最小形。 */
export type BookContext = { get: (k: 'bookId') => string }
/** 会計年度を特定するのに使うコンテキストの最小形。 */
export type YearContext = BookContext & {
  req: { header: (name: string) => string | undefined; query: (name: string) => string | undefined }
}

/**
 * リクエストが対象にする会計年度。`X-Fiscal-Year` ヘッダ →`?fiscalYear=`（どちらも西暦4桁）→ 既定の年度の順。
 * 帳簿に無い年度を指定されたら、別の年度の数字を黙って返さずに 400 にする。
 */
function selectedYear(db: DataDb, c: YearContext): FiscalYearRow | undefined {
  const raw = c.req.header(FISCAL_YEAR_HEADER) || c.req.query('fiscalYear')
  if (!raw) return getOpenFiscalYear(db)
  const fy = /^\d{4}$/.test(raw)
    ? db
        .select()
        .from(fiscalYears)
        .where(eq(fiscalYears.startDate, `${raw}-01-01`))
        .all()[0]
    : undefined
  if (!fy) throw new DomainError(`${raw}年度はこの帳簿にありません`)
  return fy
}

/**
 * 前期比較の比較対象。`?compareTo=`（年度の id）が実在すればそれ、無指定なら前期を自動で選ぶ。
 * 実在しない id は「前期なし」として扱う。
 */
export function compareToYear(db: DataDb, fiscalYearId: number, compareTo?: string): number | null {
  if (!compareTo) return priorFiscalYearId(db, fiscalYearId)
  const id = Number(compareTo)
  if (!Number.isInteger(id)) return null
  return (
    db.select({ id: fiscalYears.id }).from(fiscalYears).where(eq(fiscalYears.id, id)).all()[0]
      ?.id ?? null
  )
}

/**
 * ルーターに束ねた帳簿・年度のヘルパ。各ドメインルーターが冒頭で1回作る。
 *
 * 年度の扱いは3つだけ:
 * - withYearOrNull … JSON の参照。締めた年度も見られる。年度が1つも無ければ 200＋null
 *   （オンボーディング前の正常な状態なので、エラーにしない）
 * - requireYear … ファイル出力（CSV・PDF）。締めた年度も出せる。年度が無ければ 400
 * - requireOpenYear … 更新。締めた年度は 400
 *
 * どれも読む前に、帳簿から決まるもの（前年度を締めていない年度の開始残高、台帳の外から入れた償却の仕訳の結び付け）を合わせる
 * （closing/carryForward・fixedAssets/outside）。
 */
export function bookHelpers(router: DbRouter): {
  dbOf: (c: BookContext) => DataDb
  /** 対象の会計年度の行（年度が1つも無ければ undefined）。 */
  yearOf: (c: YearContext) => FiscalYearRow | undefined
  withYearOrNull: <T>(c: YearContext, fn: (db: DataDb, fyId: number) => T) => T | null
  requireYear: (c: YearContext) => { db: DataDb; fyId: number }
  requireOpenYear: (c: YearContext) => { db: DataDb; fyId: number }
} {
  const dbOf = (c: BookContext): DataDb => router.bookDb(c.get('bookId'))
  const resolve = (c: YearContext): { db: DataDb; fy: FiscalYearRow | undefined } => {
    const db = dbOf(c)
    const fy = selectedYear(db, c)
    syncOutsideDepreciation(db)
    syncCarryForward(db)
    return { db, fy }
  }
  const required = (c: YearContext): { db: DataDb; fy: FiscalYearRow } => {
    const { db, fy } = resolve(c)
    return { db, fy: fy ?? requireOpenFiscalYear(db) }
  }
  return {
    dbOf,
    yearOf: (c) => resolve(c).fy,
    withYearOrNull: (c, fn) => {
      const { db, fy } = resolve(c)
      return fy ? fn(db, fy.id) : null
    },
    requireYear: (c) => {
      const { db, fy } = required(c)
      return { db, fyId: fy.id }
    },
    requireOpenYear: (c) => {
      const { db, fy } = required(c)
      if (fy.status !== 'open') throw new DomainError(closedYearMessage(fy.startDate))
      return { db, fyId: fy.id }
    },
  }
}
