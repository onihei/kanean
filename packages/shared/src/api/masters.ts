/**
 * マスタ系の wire 型（科目・税区分・取引先・補助科目・部門・品目・タグ・自動仕訳ルール・
 * 連携サービス・取込フォーマット）。server が実装の正、web/mcp は読者（issue #236）。
 *
 * DB の text 列に由来するフィールド（normalBalance / taxability 等）は string のまま公開する
 * （Drizzle 推論型が string であり、列挙へ絞ると server 側で組立てが型検査を通らないため。
 * 取りうる値はコメントに残す）。
 */

import type { ParseError, RawTransactionView } from './imports.js'

/** 勘定科目（GET /accounts。分類・貸借は join した分類マスタ由来）。 */
export interface Account {
  id: number
  name: string
  /** 読み（ひらがな。空白区切りで複数）。科目の検索に使う。 */
  searchKey: string | null
  /** debit / credit。 */
  normalBalance: string
  /** 分類（現金及び預金・経費・売上（収入）金額 等）。 */
  category: string
  /** 帳票の区分（流動資産・固定資産・経費 等）。 */
  section: string
  /** BS / PL。 */
  reportType: string
  /** 決算書のどの科目に集計するか。 */
  statementItemId: number
  statementItem: string
  defaultTaxCategoryId: number | null
  /** 標準の科目か（名前と集計先は変えられない）。 */
  isSystem: boolean
  isActive: boolean
  /** この帳簿の仕訳で使った回数（よく使う科目を先に出す）。 */
  usedCount: number
  /** この科目を使った締めた年度のうち、いちばん新しいもの（無ければ null）。決算書の科目は、もう変えられない。 */
  closedYear: number | null
}

/** 勘定科目の追加・編集（POST /accounts・PUT /accounts/:id）。 */
export interface AccountInput {
  name: string
  searchKey?: string | null
  /** 追加のとき null なら、決算書の経費の空欄の行に科目名のまま載せる。 */
  statementItemId?: number | null
  defaultTaxCategoryId?: number | null
}

/** 決算書の科目（GET /statement-items）。 */
export interface StatementItemView {
  id: number
  name: string
  category: string
  reportType: string
}

/** 税区分（GET /tax-categories）。 */
export interface TaxCategory {
  id: number
  code: string
  label: string
  /** taxable / zero_rated（輸出免税） / non_taxable / out_of_scope。 */
  taxability: string
  /** sale / purchase / none。 */
  direction: string
  rate: number | null
  /** none=通常 / return=返還・値引き / bad_debt=貸倒れ。 */
  adjustment: string
  /** 事業区分を指定する税区分だけ「第N種」。null は事業者設定の事業区分を使う。 */
  simplifiedCategory: string | null
  /** 仕訳に使ったことがある。 */
  used: boolean
}

/** 取引先（counterparties 行のうち一覧・選択が使う部分）。wire は行全体を返す。 */
export interface Counterparty {
  id: number
  name: string
  nameKana: string | null
  honorific: string | null
  customerCode: string | null
  invoiceRegNo: string | null
  phone: string | null
  email: string | null
  zip: string | null
  prefecture: string | null
  address1: string | null
  /** 建物名・部屋番号。 */
  address2: string | null
  /** 担当者（書類は「部署 名前 様」に宛てる）。 */
  contactName: string | null
  contactTitle: string | null
  /** 支払条件。請求日の何か月後（0=当月）の何日（31=月末）か。 */
  paymentTermMonth: string | null
  paymentTermDay: string | null
  memo: string | null
  isActive: boolean
}

export interface CounterpartyInput {
  name: string
  nameKana?: string | null
  honorific?: string | null
  customerCode?: string | null
  /** 適格請求書発行事業者 登録番号（T+13桁）。 */
  invoiceRegNo?: string | null
  peppolId?: string | null
  paymentTermMonth?: string | null
  paymentTermDay?: string | null
  holidayAdjustment?: string | null
  zip?: string | null
  prefecture?: string | null
  address1?: string | null
  address2?: string | null
  phone?: string | null
  email?: string | null
  ccEmail?: string | null
  contactName?: string | null
  contactTitle?: string | null
  memo?: string | null
}

/** 補助科目（sub_accounts 行の公開部分）。 */
export interface SubAccount {
  id: number
  accountId: number
  name: string
  defaultTaxCategoryId: number | null
  counterpartyId: number | null
  /** 明細を取り込む口座の目印。口座・カードの登録でだけ付く。 */
  linkedAccountRef: string | null
  isActive: boolean
}

export interface SubAccountInput {
  accountId: number
  name: string
  defaultTaxCategoryId?: number | null
  counterpartyId?: number | null
}

export interface Department {
  id: number
  name: string
  isActive: boolean
}

export interface Item {
  id: number
  name: string
  itemCode: string | null
  unitPrice: number | null
  defaultQuantity: number | null
  unit: string | null
  detail: string | null
  taxRate: number | null
  withholding: boolean
  isActive: boolean
}

export interface ItemInput {
  name: string
  itemCode?: string | null
  unitPrice?: number | null
  defaultQuantity?: number | null
  unit?: string | null
  detail?: string | null
  /** 消費税率%（10 / 8。非課税は null）。 */
  taxRate?: number | null
  withholding?: boolean
}

export interface Tag {
  id: number
  name: string
}

// --- 自動仕訳ルール --------------------------------------------------------

/** 摘要の見比べ方。どれも大文字・小文字、全角・半角の違いを区別しない。 */
export type RuleTextMatch = 'contains' | 'equals' | 'regex'
export type RuleDirection = 'in' | 'out' | 'any'

/** 自動仕訳ルールの条件。書いたものすべてに合う明細に当てはめる。 */
export interface RuleCondition {
  matchOp: RuleTextMatch
  /** 摘要の条件。空なら摘要は問わない。 */
  matchValue: string
  direction: RuleDirection
  /** 金額の範囲（円。両端を含む）。null は限りなし。 */
  amountMin: number | null
  amountMax: number | null
  /** この取込口座の明細にだけ使う（linked_account_ref）。null はすべての口座。 */
  accountRef: string | null
}

/** 自動仕訳ルール。条件に合う明細の相手科目を決める。 */
export interface RuleInput extends RuleCondition {
  resultAccountId: number
  resultSubAccountId: number | null
  /** null は科目の既定の税区分。 */
  resultTaxCategoryId: number | null
  memo: string | null
}

export interface Rule extends RuleInput {
  id: number
  isActive: boolean
  /** これまでの取込明細のうち、このルールが科目を決める件数（先にあるルールに当たるものは数えない）。 */
  hits: number
}

/** 保存する前のルール（POST /rules/preview）。科目はまだ選んでいなくてよい。 */
export interface RulePreviewInput extends RuleCondition {
  /** 直しているルール。新しいルールは null。 */
  id: number | null
  resultAccountId: number | null
  resultSubAccountId: number | null
  resultTaxCategoryId: number | null
}

/** ルールを、これまでの取込明細に当てはめてみた結果。 */
export interface RulePreview {
  /** 条件に合う取込明細の数。 */
  count: number
  /** そのうち、先にある別のルールが科目を決める件数。 */
  takenByOthers: number
  /** 確認待ちのうち、このルールで科目が変わる件数。 */
  waiting: number
  /** 新しい順に数件。 */
  examples: RuleExample[]
}

/** 条件に合った取込明細。counterAccount はいまの仕訳の相手科目（仕訳が無ければ null）。 */
export type RuleExample = Pick<
  RawTransactionView,
  | 'id'
  | 'txnDate'
  | 'description'
  | 'amount'
  | 'direction'
  | 'accountLabel'
  | 'counterAccount'
  | 'counterSubAccount'
>

// --- 連携サービス（カタログ駆動の口座マスタ） ------------------------------

export type ServiceKind = 'bank' | 'card' | 'ec'

/** 追加可能なサービス（GET /services/catalog の静的定義）。 */
export interface ServiceCatalogEntry {
  /** サービスキー（= 補助科目に記憶する import_source_type。bank/card は組込 source_type と一致）。 */
  key: string
  /** 表示名（登録時の補助科目名の既定）。 */
  label: string
  kind: ServiceKind
  /** 自動作成する補助科目の親勘定科目名（`accounts.name` で解決）。 */
  parentAccountName: string
  /** CSV取込に対応するか（false=内部IF/スキル経由・将来対応）。 */
  csv: boolean
  /** このサービスへの支払いが、銀行やカードの明細に載るときの名義。 */
  payeeNames?: readonly string[]
}

/** 登録済みの連携サービス（= 取込口座の補助科目）＋カタログメタ＋draft件数。 */
export interface LinkedService {
  /** = 補助科目 id（サービス毎の draft 絞り込みキー）。 */
  subAccountId: number
  /** import_source_type（カタログの key、または CSV の読み方を登録した `format:{id}`）。旧データ等で未記憶は ''。 */
  serviceKey: string
  /** 表示名（補助科目名）。 */
  name: string
  /** 取込時の口座解決キー（= linked_account_ref）。自動採番。 */
  accountRef: string
  /** 親勘定科目（普通預金・未払金 等）。 */
  accountId: number
  accountName: string
  /** 銀行・カードの名前。未記憶なら null。 */
  label: string | null
  kind: ServiceKind
  /** CSV取込に対応するか。 */
  csv: boolean
  /** 使っているか（使わない口座は includeInactive のときだけ返る）。 */
  isActive: boolean
  /** このサービスの確認待ち（draft）件数（open 年度）。 */
  draftCount: number
  /** 取り込んだ一番新しい取引の日付。まだ無ければ null。 */
  lastTxnDate: string | null
}

/** 口座・カードを追加した結果。 */
export interface RegisteredService {
  service: LinkedService
  /** 新しく作らずに、帳簿にもうあった補助科目の続きにした。 */
  continued: boolean
  /** 前に取り込んだ確認待ちの明細のうち、このカード・通販への支払いだと分かって科目を入れた件数。 */
  assigned: number
}

// --- 取込フォーマット定義（一覧に無い銀行・カードの CSV の読み方） ----------

/** CSV の1列を何として読むか。 */
export type ColumnRole =
  | 'date'
  /** 年・月・日が別々の列のとき。 */
  | 'year'
  | 'month'
  | 'day'
  /** 摘要。複数の列に付けると、空白でつなぐ。 */
  | 'text'
  | 'out'
  | 'in'
  /** 入金と出金が1つの列。マイナスが出金。 */
  | 'signed'
  /** 向きの付かない金額。入金か出金かは direction の列で決まる。 */
  | 'amount'
  | 'direction'
  | 'balance'

/** CSV の読み方（import_formats.config に JSON で保存）。 */
export interface CsvLayout {
  /** 見出しの行。取り込むときは、この見出しを探してその次の行から読む。null は見出しの無いファイル。 */
  header: string[] | null
  /** 列ごとの役割。null は読まない列。 */
  roles: (ColumnRole | null)[]
  /** direction の列の値のうち、出金を表すもの。 */
  outValues: string[]
}

/** 登録した CSV の読み方。取込口座からは `format:{id}` で参照する。 */
export interface ImportFormat {
  id: number
  /** 銀行・カードの名前。 */
  name: string
}

/** CSV を試しに読んだ結果（POST /import-formats/read）。 */
export interface CsvReading {
  /** 使った読み方。渡されなければ、中身から推測したもの。 */
  layout: CsvLayout
  /** 読み方を決めるときに見せる、もとの表。取引の行だけを先頭から数行。 */
  sample: string[][]
  /** direction の列に出てくる値。 */
  directions: string[]
  /** 銀行の口座か、カードか（中身からの推測）。 */
  kind: 'bank' | 'card'
  /** 取り込むのに足りない列（取引日・金額）。 */
  lacking: string[]
  /** 足りない列が無いときの、読み取った中身。 */
  result: CsvReadingResult | null
}

export interface CsvReadingResult {
  count: number
  from: string
  to: string
  totalIn: number
  totalOut: number
  /** 先頭の数件。 */
  rows: {
    txnDate: string
    description: string
    amount: number
    direction: 'in' | 'out'
    balance: number | null
  }[]
  /** 読み取れなかった行。 */
  errors: ParseError[]
  errorCount: number
  /** 前の行の残高に入出金を足し引きした値が、次の残高になっているか。残高の列が無ければ null。 */
  balanceLinked: boolean | null
}
