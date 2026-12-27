/**
 * アプリ基盤の wire 型（帳簿・アプリモード・事業者設定・会計年度・AI連携疎通・エクスポート取込）。
 * server が実装の正、web/mcp は読者（issue #236。#128 の帳票・仕訳・取込に続く集約）。
 */

export const APP_MODES = ['personal', 'office'] as const
/** アプリモード（app-mode spec）。personal=じぶんの帳簿 / office=事務所。 */
export type AppMode = (typeof APP_MODES)[number]

/** 帳簿（control plane books 行の公開形）。 */
export interface BookInfo {
  id: string
  name: string
  createdAt: string
  /** ISO8601。null=アクティブ。アーカイブしても data plane のファイルは残る（削除は提供しない）。 */
  archivedAt: string | null
}

/**
 * AI 連携の疎通状態（web-app spec「AI 連携の疎通案内」）。
 * `seen === false` は「**まだ観測していない**」であって「導入されていない」ではない。
 */
export interface McpLinkStatus {
  /** 一度でも到達を観測したか。false は「未導入」ではなく「観測していない」。 */
  seen: boolean
  /** 最後に観測した版。名乗らなかった到達は `unknown`。未観測は null。 */
  lastVersion: string | null
  /** 最後に観測した時刻（ISO8601）。未観測は null。 */
  lastSeenAt: string | null
  /** 配布物に同梱された版。開発時など分からなければ null（＝検査しない。design D7）。 */
  bundledVersion: string | null
  /** 最後に観測した版が同梱版と一致するか。判断できなければ null。 */
  matches: boolean | null
}

/** エクスポート zip の取り込み結果（data-ops spec「エクスポートの取り込み」）。 */
export interface ImportBookResult {
  /** 取り込み後の帳簿ID。`new` で取り込んだ場合のみ zip 側と異なる。 */
  bookId: string
  bookName: string
  /** zip に記録されていた元の帳簿ID。 */
  sourceBookId: string
  /** `same-id`=そのまま登録 / `new-id`=別IDで新規 / `replaced`=既存を置換。 */
  outcome: 'same-id' | 'new-id' | 'replaced'
  attachmentCount: number
  /** `replaced` のとき、置換前のデータを退避したディレクトリ。 */
  preImportDir: string | null
}

/** 取り込もうとした帳簿IDが既にある状態（409 book_id_conflict）。黙って置換も採番もせず、利用者が選ぶ。 */
export interface ImportConflict {
  bookId: string
  /** 取り込む側の帳簿名。 */
  incomingName: string
  /** 既にこの環境にある帳簿の名前。 */
  existingName: string
  /** 書き出した（控えた）日時（ISO8601）。記録が無ければ null。 */
  exportedAt: string | null
  /** 入っている仕訳の件数。古い版で書き出した zip には記録が無く、null。 */
  incomingEntries: number | null
  existingEntries: number | null
}

/** 帳簿の控え1つ（data-ops spec「自動の控え」）。 */
export interface BookCopy {
  /** 控えのファイル名。どの控えかを指すときに使う。 */
  file: string
  /** 控えた日時（ISO8601）。 */
  madeAt: string
  /** 入っている仕訳の件数。 */
  entryCount: number
  /** 帳簿の大きさ。証憑は、すべての控えで1つずつを使い回すので含まない。 */
  byteSize: number
}

/** 控えの置き場所。 */
export interface BackupFolder {
  path: string
  /** 人に見せる場所の名前（「iCloud Drive › Kanean の控え」）。 */
  label: string
  /** 自分で選んだ場所か。選んでいなければ、データのフォルダの中に置く（Mac が壊れると、帳簿と一緒に無くなる）。 */
  chosen: boolean
}

/** 帳簿1冊の控えの状態。 */
export interface BookBackups {
  folder: BackupFolder
  /** 最後に控えた日時（ISO8601）。まだ無ければ null。 */
  lastAt: string | null
  /** その後の控えに失敗していれば、その理由。 */
  failure: string | null
  /** 新しい順。置き場所につながらないときは null。 */
  copies: BookCopy[] | null
}

/** 選んだフォルダの中に見つかった、帳簿1冊分の控え。 */
export interface FoundBackup {
  /** その帳簿の控えが入っているフォルダ。 */
  dir: string
  bookId: string
  bookName: string
  /** 新しい順（1つ以上）。 */
  copies: BookCopy[]
}

/** 控えの時点に戻した結果。 */
export interface RestoreResult {
  /** 戻した控えの日時（ISO8601）。 */
  madeAt: string
  /** 戻す直前の内容の控え。もう一度戻すと、元の内容になる。控えられなかったときは null。 */
  before: string | null
}

/** 取り込みの扱い。auto（既定）＝衝突したら中止して選ばせる / new＝別IDで新規 / replace＝置換。 */
export type ImportMode = 'auto' | 'new' | 'replace'

/** 事業者設定（business_settings 単一行・各種設定）。 */
export interface BusinessSettingsView {
  /** 事業者の項目を、どれか1つでも入れてあるか。屋号は任意なので、はじめの設定が済んだかはこの値で見る。 */
  configured: boolean
  businessName: string | null
  ownerName: string | null
  ownerNameKana: string | null
  phone: string | null
  postalCode: string | null
  address: string | null
  email: string | null
  /** 提出先の税務署名（「税務署」を除く）。 */
  taxOffice: string | null
  /** 適格請求書発行事業者の登録番号（T＋13桁）。 */
  invoiceRegNo: string | null
  /** 請求書に載せる振込先（自由記入・改行可）。 */
  bankAccount: string | null
  entityType: string
  filingForm: string | null
  industry: string | null
  prefecture: string | null
  /** 開業した日（YYYY-MM-DD）。帳簿より前から続けている事業なら null のままでよい。 */
  openedOn: string | null
  ebookStorage: boolean
  /** 連携サービス取込時に証憑を保存するか（電帳法・電子取引データ保存）。既定 false。 */
  evidenceCapture: boolean
  accountingMethod: string
  roundingSales: string
  roundingPurchase: string
  depreciationRecordMethod: string
}

export interface BusinessSettingsPatch {
  businessName?: string | null
  ownerName?: string | null
  ownerNameKana?: string | null
  phone?: string | null
  postalCode?: string | null
  address?: string | null
  email?: string | null
  taxOffice?: string | null
  invoiceRegNo?: string | null
  bankAccount?: string | null
  filingForm?: string | null
  industry?: string | null
  prefecture?: string | null
  openedOn?: string | null
  ebookStorage?: boolean
  evidenceCapture?: boolean
  accountingMethod?: string
}

/** 会計年度（GET /fiscal-years の1件）。 */
export interface FiscalYearView {
  id: number
  /** 年分（西暦）。年度を指定するとき（X-Fiscal-Year ヘッダ）はこの値を使う。 */
  year: number
  startDate: string
  endDate: string
  /** open / closed */
  status: string
  /** 年度を指定しなかったときに対象になる年度か。 */
  isDefault: boolean
  /** 開始残高が暫定値か（前年度をまだ締めていない）。 */
  isProvisional: boolean
  /** この年分の決算と申告を、前の会計ソフトで済ませてある。 */
  filedElsewhere: boolean
  /** まだ何も入れていない最初の年度で、始める年度を選び直せる。 */
  canRestart: boolean
}
