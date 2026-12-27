/**
 * 仕訳 API の wire 型（issue #128）。server（組み立て）と web（表示）が同じ定義を使う。
 * 実装（一覧・編集・確定取消）は server/src/journal/entries.ts。
 */
import type { Side } from '../ledger.js'
import type { Yen } from '../money.js'

export interface EntryLineView {
  id: number
  lineNo: number
  side: Side
  accountId: number
  accountName: string
  subAccountId: number | null
  subAccountName: string | null
  counterpartyId: number | null
  counterpartyName: string | null
  departmentId: number | null
  departmentName: string | null
  taxCategoryId: number | null
  /** 税区分の名前。 */
  taxCategoryLabel: string | null
  taxAmount: number | null
  amount: number
  description: string | null
}

export interface EntryView {
  id: number
  fiscalYearId: number
  entryDate: string
  description: string | null
  memo: string | null
  slipNo: string | null
  source: string
  status: 'draft' | 'confirmed'
  createdAt: string
  updatedAt: string
  debitTotal: number
  creditTotal: number
  /** 添付している証憑の数。 */
  attachmentCount: number
  /** 請求書の入金の仕訳。直すのは請求書の画面から。 */
  payment: boolean
  lines: EntryLineView[]
}

/** ほかの画面の処理が作る仕訳（source）と、その画面。直すのもその画面で、仕訳帳からは変えられない。 */
export const MADE_ON: Readonly<
  Record<string, { screen: 'assets' | 'proration' | 'closing'; label: string }>
> = {
  depreciation: { screen: 'assets', label: '固定資産' },
  retirement: { screen: 'assets', label: '固定資産' },
  sale: { screen: 'assets', label: '固定資産' },
  proration: { screen: 'proration', label: '家事按分' },
  stock: { screen: 'closing', label: '決算整理' },
  allowance: { screen: 'closing', label: '決算整理' },
  consumption_tax: { screen: 'closing', label: '決算整理' },
}

/** 仕訳1件（GET /api/entries/:id）。 */
export interface EntryDetail extends EntryView {
  /** この仕訳で売上か入金を計上した請求書。 */
  documents: { id: number; docNo: string | null; use: 'sale' | 'payment' }[]
  /** この仕訳で買った・償却した・手放した固定資産。 */
  assets: { id: number; name: string }[]
}

/** 仕訳一覧の1ページ（GET /api/entries）。件数と金額は、ページではなく絞り込み全体の値。 */
export interface EntryListPage {
  entries: EntryView[]
  total: number
  /** 借方合計（＝貸方合計）。 */
  amountTotal: number
}

/** 仕訳一覧の絞り込み（GET /api/entries のクエリ）。 */
export interface ListEntriesFilter {
  /** 既定 'confirmed'。'all' は draft/confirmed 両方。 */
  status?: 'all' | 'draft' | 'confirmed'
  from?: string | null
  to?: string | null
  /** 摘要・メモ・科目・補助科目・取引先の部分一致。数字なら金額・伝票番号の一致も見る。 */
  q?: string | null
  /** 当該科目を含む明細を持つ仕訳に限定。 */
  accountId?: number | null
  subAccountId?: number | null
  /** 'none' は、どの明細にも取引先が無い仕訳。 */
  counterpartyId?: number | 'none' | null
  taxCategoryId?: number | null
  /** 明細の金額の範囲。 */
  amountMin?: number | null
  amountMax?: number | null
  /** 日付順。既定は 'asc'（古い順）。'recent' は登録の新しい順。 */
  order?: 'asc' | 'desc' | 'recent'
  /** 仕訳の出所（'manual'＝手入力 など）。 */
  source?: string | null
  offset?: number
  limit?: number
}

/** 消費税を抜いて記帳する帳簿（税抜経理）でだけ使う科目。 */
export const TAX_EXCLUSIVE_ACCOUNTS: readonly string[] = ['仮払消費税', '仮受消費税']

/** 残高を相手ごとに見る科目。登録するとき、取引先を付けた行の補助科目が空なら、その取引先の補助科目に入れる。 */
export const PARTNER_ACCOUNTS: readonly string[] = ['売掛金', '買掛金', '未払金']

/** 手入力・編集の明細（POST/PUT /api/entries。補助科目・取引先・部門・税は任意付与）。 */
export interface ManualEntryLineInput {
  side: Side
  accountId: number
  subAccountId?: number | null
  counterpartyId?: number | null
  departmentId?: number | null
  taxCategoryId?: number | null
  taxAmount?: number | null
  amount: number
  description?: string | null
}

// --- まとめて直す ------------------------------------------------------------

/** 1回にまとめて直せる仕訳の数。 */
export const BULK_EDIT_LIMIT = 2_000

/** 科目と補助科目の組。補助科目が null なら、補助科目の付いていない行。 */
export interface AccountPick {
  accountId: number
  subAccountId: number | null
}

/** POST /api/entries/bulk-edit。選んだ仕訳の、科目・税区分・取引先・部門をまとめて変える。 */
export interface BulkEditInput {
  ids: number[]
  /** from の行を to の科目にする。 */
  account?: { from: AccountPick; to: AccountPick }
  /** from の税区分の行を to にする。null は税区分の無い行。 */
  tax?: { from: number | null; to: number }
  /** 仕訳のすべての行に付ける取引先。null なら外す。 */
  counterpartyId?: number | null
  /** 仕訳のすべての行に付ける部門。null なら外す。 */
  departmentId?: number | null
  /** 直した理由（変更の記録に残る）。 */
  note?: string | null
}

export interface BulkEditResult {
  /** 直した仕訳の、変更の記録の id。POST /api/entries/bulk-revert に渡すと元に戻る。 */
  logIds: number[]
  /** 直せなかった仕訳と、その理由。 */
  skipped: { entryId: number; reason: string }[]
}

// --- draft（確認待ち仕訳）のレビュー（issue #236 で shared 集約） -------------

export type DraftOriginSource = 'ec_skill' | 'bank_skill' | 'csv' | 'manual' | 'transfer' | 'other'

/** draft 仕訳の由来（AI/ルールのサジェスト根拠）。 */
export interface DraftOrigin {
  source: DraftOriginSource
  /** その科目にした理由。不明は null。 */
  reason: string | null
  /** 科目の確かさ。high＝そのまま確定してよい水準（自分で決めた科目・決まった形）。手入力と、科目を推測できなかった明細は null。 */
  confidence: 'high' | 'medium' | 'low' | null
  /** 生証跡への参照（電帳法/監査。EC=evidenceRef 必須・銀行=任意）。 */
  evidence: string | null
}

export interface DraftLineView {
  id: number
  lineNo: number
  side: Side
  accountId: number
  accountName: string
  subAccountId: number | null
  subAccountName: string | null
  taxCategoryId: number | null
  taxAmount: number | null
  amount: number
}

/** 科目を分けて入れるときの、口座の行を除いた1行。 */
export type SplitLine = Pick<
  EntryLineView,
  | 'side'
  | 'accountId'
  | 'accountName'
  | 'subAccountId'
  | 'subAccountName'
  | 'counterpartyId'
  | 'counterpartyName'
  | 'departmentId'
  | 'taxCategoryId'
  | 'amount'
>

/** ある取引先の、入金を待っている売掛金（発行した請求書の分を除く）。 */
export interface ReceivableCollection {
  left: Yen
  /** 入金がその分だとしたときの、口座でない側の行。残りより多い入金なら null。 */
  lines: SplitLine[] | null
}

/** 科目を選ぶ代わりに、1回の操作で片づけられる候補。 */
export type DraftSuggestion =
  /** 同じ口座・同じ額の取引が、この明細とは別に記帳してある（手入力・相手口座からの振替）。載せると二重になる。 */
  | { kind: 'recorded'; entryId: number; label: string; confidence: 'high' | 'medium' }
  /** 発行済みの請求書の入金。請求額との差は、源泉徴収税額 withholding と振込手数料 fee とみる。 */
  | {
      kind: 'invoice'
      documentIds: number[]
      label: string
      receivable: number
      withholding: number
      fee: number
      confidence: 'high' | 'medium'
    }
  /** 自分の口座どうしの移動。label は相手の口座。 */
  | {
      kind: 'transfer'
      outRawId: number
      inRawId: number
      label: string
      confidence: 'high' | 'medium'
    }
  /**
   * 1つの科目では足りない入出金。withheld は源泉徴収された売上、again は前回も科目を分けた明細、
   * receivable はもう入れた売上（売掛金）の入金で、差し引かれた源泉所得税や手数料があればその行も含む。
   * lines は口座の行を除いた分け方。ready ならそのまま確定でき、そうでなければ額や支払者を足してもらう。
   * uncovered は、前回は売掛金を減らしたのに、今回は減らす売掛金が残っていない（売上をまだ入れていないかもしれない）。
   */
  | {
      kind: 'split'
      reason: 'withheld' | 'receivable' | 'again'
      lines: SplitLine[]
      ready: boolean
      uncovered?: true
      confidence: 'high' | 'medium'
    }

export interface DraftView {
  id: number
  entryDate: string
  description: string | null
  source: string
  origin: DraftOrigin
  /** 元になった取込明細（除外するときに使う）。手入力の下書きは null。 */
  rawId: number | null
  /** 取り込んだときの科目から選び直してある。 */
  edited: boolean
  suggestion: DraftSuggestion | null
  /** 明細をまだ取り込んでいないカードの引き落としとみられるときの、カードの名前。 */
  card: string | null
  lines: DraftLineView[]
}

/** GET /api/drafts の絞り込み（例外ベースレビュー: 低確信度だけ精査する等）。 */
/** 確認待ちの仕訳の件数。開いている年度の合計と、年度ごとの内訳。 */
export interface DraftCount {
  count: number
  /** typed は、そのうち取込明細から来ていないもの（手で入力した仕訳など）。 */
  years: { year: number; count: number; typed: number }[]
}

export interface ListDraftsOpts {
  subAccountId?: number
  /** entry_date の下限/上限（YYYY-MM-DD・両端含む）。 */
  from?: string
  to?: string
  /** 摘要の部分一致（LIKE メタ文字はエスケープ＝素の substring 検索）。 */
  q?: string
  /** origin.confidence の一致（AI仕訳候補の確信度。抽出できない draft は除外される）。 */
  confidence?: 'high' | 'medium' | 'low'
  /** 返す最大件数（confidence フィルタ後の先頭 N 件。並びは従来どおり＝挿入順）。 */
  limit?: number
}

export interface BatchConfirmResult {
  id: number
  ok: boolean
  error?: string
}

/** 監査ログ（仕訳の訂正・確定取消・削除の履歴）。 */
export type AuditAction = 'update' | 'unconfirm' | 'delete'

/** 変更の前後に残した、仕訳の内容（読むのに使う項目だけ）。 */
export interface EntrySnapshot {
  entry: { entryDate: string; description: string | null; slipNo: string | null }
  lines: {
    side: Side
    accountId: number
    subAccountId: number | null
    amount: number
    counterpartyId: number | null
    taxCategoryId: number | null
  }[]
}

/** 仕訳の訂正・確定の取り消し・削除の記録。 */
export interface AuditLogView {
  id: number
  /** 仕訳の id（削除した仕訳でも残る）。 */
  targetId: number
  action: AuditAction
  note: string | null
  at: string
  before: EntrySnapshot | null
  /** 削除なら null。 */
  after: EntrySnapshot | null
}

/** 変更の記録の1ページ分（GET /api/audit-logs）。 */
export interface AuditLogPage {
  logs: AuditLogView[]
  total: number
}
