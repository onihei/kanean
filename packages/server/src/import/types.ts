import type { ParseError } from '@kanean/shared'
export type { ParseError }
import crypto from 'node:crypto'

/** 正規化後の1取引（→ raw_transactions）。 */
export interface ParsedRow {
  txnDate: string // ISO YYYY-MM-DD
  amount: number // 円
  direction: 'in' | 'out'
  description: string
  /** CSV残高（差引残高/残高。残高同期・突合用。銀行のみ。カード等・取得不能は null）。 */
  balance?: number | null
  rawPayload: string // 元行(JSON)。監査用
  dedupHash: string
}

/** dedup_hash を除いた解析行。dedup_hash は withDedupHashes が出現インデックス込みで一括付与する。 */
export type ParsedRowDraft = Omit<ParsedRow, 'dedupHash'>

/** パース結果。成功行と失敗行（取引行と判定できたが解釈できなかった行）を分離して返す。 */
export interface ParseResult {
  rows: ParsedRow[]
  errors: ParseError[]
}

/** 対応する取込形式（口座マスタ・dispatch・検証で共有する単一の真実源）。 */
export const SOURCE_TYPES = ['bank_ufj', 'bank_shinsei', 'card_mufg_visa'] as const
export type SourceType = (typeof SOURCE_TYPES)[number]

/**
 * ユーザー定義フォーマット（汎用列マッピング・Phase3）の source_type 表記規約。
 * 組込3形式（SOURCE_TYPES）と同じ source_type 文字列空間に `format:{id}` として共存させる
 * （import_batches.source_type / sub_accounts.import_source_type はいずれも自由テキストで保存できる）。
 * id は import_formats.id。これにより組込/ユーザー定義を1つの選択軸（口座マスタ・dispatch）で扱える。
 */
export const CUSTOM_SOURCE_PREFIX = 'format:'

/** source_type がユーザー定義フォーマット（`format:{id}`）か。 */
export function isCustomSourceType(sourceType: string): boolean {
  return sourceType.startsWith(CUSTOM_SOURCE_PREFIX)
}

/**
 * `format:{id}` から import_formats.id を取り出す。組込形式・不正表記は null。
 * id は正の十進整数のみ（先頭ゼロ・指数/16進/8進・符号・空白・小数を弾く。`Number` の緩い解釈で
 * `format:7e3`→7000 のように別 id へ無言で紐づくのを防ぐ）。
 */
export function customFormatId(sourceType: string): number | null {
  if (!isCustomSourceType(sourceType)) return null
  const raw = sourceType.slice(CUSTOM_SOURCE_PREFIX.length)
  if (!/^[1-9][0-9]*$/.test(raw)) return null
  return Number(raw)
}

/** import_formats.id を source_type 文字列（`format:{id}`）へ。 */
export function customSourceType(id: number): string {
  return `${CUSTOM_SOURCE_PREFIX}${id}`
}

/** 連結境界の曖昧さ（例: 摘要'自販機'+出現1 と '自販機1'+出現0）を避ける区切り子。データに現れない制御文字（US, 0x1F）。 */
const SEP = String.fromCharCode(31)

/** 冪等キーの低レベル合成（csv-format C-6）。要素を区切り子で連結して sha256。 */
export function dedupHash(parts: Array<string | number>): string {
  return crypto.createHash('sha256').update(parts.join(SEP)).digest('hex')
}

/**
 * 解析した行に、同じ明細を見分ける値（dedup_hash）を付ける（csv-format C-6）。
 *
 *   sha256(取引日, 金額, 向き, 摘要, 同じ内容の何件目か)
 *
 * 同じ日・額・摘要の取引が1つのファイルにいくつあっても取りこぼさず、同じファイルを入れ直しても増えない。
 * 残高や支払回数は使わない（空や同じ値になることがあり、別の取引を同じとみなしてしまう）。
 *
 * 作り方を変えると、保存済みの明細と一致しなくなり二重に取り込む。変えるなら、保存済みの行を
 * 計算し直すマイグレーションも足すこと（0028 がその例）。
 */
export function withDedupHashes(rows: ParsedRowDraft[]): ParsedRow[] {
  const seen = new Map<string, number>()
  return rows.map((r) => {
    const content = [r.txnDate, r.amount, r.direction, r.description]
    const key = content.join(SEP)
    const n = seen.get(key) ?? 0
    seen.set(key, n + 1)
    return { ...r, dedupHash: dedupHash([...content, n]) }
  })
}
