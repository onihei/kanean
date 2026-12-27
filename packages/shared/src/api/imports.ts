/**
 * CSV 取込・取込明細・名寄せ（振替）・残高突合の wire 型。
 * server が実装の正、web/mcp は読者（issue #236）。
 */

/** done=全件成功 / partial=一部失敗だが取込あり / failed=失敗ありで取込0。 */
export type ImportStatus = 'done' | 'partial' | 'failed'

/** 重複としてスキップした取込明細（黙って落とさず内訳を表示する）。 */
export interface SkippedDuplicate {
  txnDate: string
  amount: number
  direction: 'in' | 'out'
  description: string
}

/** パース/取込に失敗した行（部分取込・行単位エラー表示）。 */
export interface ParseError {
  /** parseCsv 出力上の行番号（1始まり。ヘッダ・空行込みの物理行に対応）。 */
  rowNo: number
  /** 失敗行の生データ（列の JSON）。原因究明用。 */
  raw: string
  message: string
}

export interface ImportSummary {
  batchId: number
  inserted: number
  /** dedup_hash 衝突でスキップした総件数（duplicates が上限で丸められても総数はこれが正）。 */
  skippedDup: number
  skippedOutOfPeriod: number
  /** 開いている年度に入らず、取り込まなかった明細の年。 */
  outsideYears: number[]
  /** スキップ明細のサンプル（先頭 SAMPLE_LIMIT 件まで。年度まるごと再取込で全件返さない）。 */
  duplicates: SkippedDuplicate[]
  /** パース/挿入で失敗した総件数（部分取込）。 */
  errorCount: number
  /** 失敗行の内訳サンプル（先頭 SAMPLE_LIMIT 件）。 */
  errors: ParseError[]
  status: ImportStatus
  periodStart: string
  periodEnd: string
}

export interface JournalizeSummary {
  drafted: number
  /** 会計期間ゲートで仕訳化しなかった件数（取込の skippedOutOfPeriod と同じ意味・黙って落とさない）。 */
  skippedOutOfPeriod: number
}

/** CSV 取込の結果（POST /import?sourceType=…。帳簿 zip 取り込みの ImportBookResult とは別物）。 */
export interface CsvImportResult {
  import: ImportSummary
  journalized: JournalizeSummary
}

/** 取り込もうとしている明細の残高が、取込済みの明細とつながらないところ。別の口座の明細か、間の明細が抜けている。 */
export interface BalanceBreak {
  /** 前の明細の日付と、その日の終わりの残高。 */
  date: string
  balance: number
  /** 次の明細の日付と、その取引の前の残高。 */
  nextDate: string
  nextBalance: number
}

/** 口座の、1回の取り込み。 */
export interface ImportRun {
  id: number
  importedAt: string
  fileName: string | null
  /** 取り込んだ明細の件数と期間。 */
  count: number
  from: string
  to: string
  /** そのうち、もう確定した仕訳になっている件数。 */
  confirmed: number
}

// --- 取込明細の状態（pending/journalized/ignored） --------------------------

/** 取込明細の状態の実値（`?status=` の検証にも使う）。 */
export const RAW_STATUSES = ['pending', 'journalized', 'ignored'] as const
export type RawStatus = (typeof RAW_STATUSES)[number]
/**
 * 一覧の年スコープ。`open`（既定）＝開いている会計年度に属する明細だけ。`all`＝年で絞らない。
 * 「過年度」ではなく open/all の語なのは、除外される行が必ず過去とは限らないため
 * （繰越を取り消す＝reopen すると、翌期に取り込み済みの行が open 年度より未来に来る）。
 */
export type RawYearScope = 'open' | 'all'

/**
 * 一覧で絞り込む状態。journalized を、仕訳がまだ確認待ち（draft）か確定済み（confirmed）かで分けて指定できる。
 */
export const RAW_STATES = ['draft', 'confirmed', 'ignored', 'pending'] as const
export type RawState = (typeof RAW_STATES)[number]

export interface RawTransactionView {
  id: number
  txnDate: string
  amount: number
  direction: 'in' | 'out'
  description: string | null
  /** その取引のあとの口座の残高。残高の載っていない明細（カード等）は null。 */
  balance: number | null
  /** pending / journalized / ignored。 */
  status: string
  sourceType: string
  accountRef: string | null
  /** 取り込んだ口座の補助科目の名前。連携を外した口座は null。 */
  accountLabel: string | null
  journalEntryId: number | null
  /** 紐づく仕訳の状態（draft / confirmed）。未仕訳・除外は null。 */
  entryStatus: string | null
  /** 仕訳の相手科目（複数なら「諸口」）。仕訳が無ければ null。 */
  counterAccount: string | null
  counterSubAccount: string | null
  /** 口座間の振替として、もう1件の明細と1つの仕訳にまとめてある。 */
  transfer: boolean
}

/** GET /api/raw-transactions の絞り込み。 */
export interface RawListFilter {
  status?: RawStatus | RawState
  years?: RawYearScope
  accountRef?: string
  /** 摘要の部分一致。数字だけなら金額の一致も見る。 */
  q?: string
  /** 取引日の下限/上限（両端を含む）。 */
  from?: string
  to?: string
  limit?: number
  offset?: number
}

/** GET /api/raw-transactions の応答。一覧はページに分かれるが、件数と金額は絞り込み全体の値を返す。 */
export interface RawTransactionListResponse {
  rawTransactions: RawTransactionView[]
  total: number
  /** 入金・出金それぞれの合計。 */
  totalIn: number
  totalOut: number
  /** 状態のほかの条件に合う明細の、状態ごとの件数。 */
  counts: Record<RawState, number>
  /** このページより後にまだ明細がある。 */
  truncated: boolean
  /**
   * 年スコープの外にある件数（年のほかは同じ条件）。`years:'all'` および開いている会計年度が
   * 無いときは 0。既定で当年度に閉じたことで見えなくなった行を、黙って隠さないための告知。
   */
  outOfYearTotal: number
}

// --- 決済リンク／名寄せ（口座間振替） ---------------------------------------

export interface TransferSide {
  id: number
  accountRef: string | null
  /** 親勘定/補助名（表示用）。 */
  label: string
  txnDate: string
  description: string | null
}

export interface TransferCandidateView {
  amount: number
  dateDiffDays: number
  /** strong=いずれかの摘要に振替系の語あり / weak=同額・逆方向・近接のみ（偶然一致の可能性）。 */
  confidence: 'strong' | 'weak'
  out: TransferSide
  in: TransferSide
}

export interface LinkedTransferView {
  amount: number
  out: TransferSide
  in: TransferSide
  entryId: number | null
  /** 振替仕訳の状態（draft/confirmed）。confirmed は解除に確定取消が必要。 */
  entryStatus: string | null
}

// --- 残高同期・突合 ---------------------------------------------------------

export interface ReconcileGap {
  /** 取りこぼしの疑いがある行（この行の直前に未取込の取引がある）。 */
  date: string
  description: string | null
  /** この行の取引前残高（= 残高 − 符号付き金額）。この残高で終わる直前取引が取込内に見つからない。 */
  expectedPrevBalance: number
  /** この行の残高（取引後）。 */
  balance: number
  /** この行の符号付き金額（入金:+ / 出金:−）。 */
  delta: number
}

/** 明細の残高と帳簿の残高が離れたところ。 */
export interface BalanceDifference {
  /** 離れた日。null は最初の明細より前から（期首残高か、それより前の仕訳）。 */
  date: string | null
  /** 明細の残高 − 帳簿の残高。正なら、帳簿に入金が足りないか出金が多い。 */
  amount: number
  /**
   * 原因らしいもの。見当がつくときだけ。entry・raw・unsplit は、差とちょうど同じ額のもの。
   * entry=この口座の明細に無い仕訳（id は仕訳） / raw=仕訳になっていない明細（id は取込明細） /
   * unsplit=同じ取引の仕訳が、口座（補助科目）を付けずに入れてある（id は仕訳） / opening=開始残高
   */
  cause:
    | { kind: 'entry' | 'raw' | 'unsplit'; id: number; description: string | null }
    | OpeningCause
    | null
}

/** 最初の明細より前から残高が違う。 */
export interface OpeningCause {
  kind: 'opening'
  /** 最初の明細の日付。 */
  firstDate: string
  /** 帳簿の開始残高と、明細からさかのぼって求めた開始残高（最初の明細より前に、帳簿に無い取引が無いとしたとき）。 */
  books: number
  statement: number
  /**
   * 直し方。unsplit=同じ科目の、補助科目に分けていない開始残高を、この口座へ移す（口座をあとから足した） /
   * set=明細に合わせ、元入金も同じだけ動かす。最初の明細より前の取引が抜けていそうなときや、前の年度から引き継いだ残高では null。
   */
  fix: 'unsplit' | 'set' | null
}

export interface AccountReconcile {
  accountRef: string
  /** 記帳先の科目と補助科目。連携を外した口座の明細は null。 */
  accountId: number | null
  subAccountId: number | null
  /** 「普通預金/事業用」。 */
  label: string
  /** 残高を持つ突合対象の行数。 */
  rowCount: number
  /** 年度の中で最後の明細の日付と、その日の終わりの残高。 */
  lastDate: string
  lastBalance: number
  /** 同じ日の帳簿の残高（確定した仕訳だけ）。 */
  bookBalance: number | null
  /** 確認待ちの仕訳をすべて確定したときに、帳簿の残高が動く額。うち earlierDrafts は、締めていない前の年度の分。 */
  draftAmount: number
  earlierDrafts: number
  /** 確認待ちのうち、同じ取引がもう帳簿にありそうなもの。確定すると二重になる。 */
  duplicateDrafts: number
  /** 帳簿に載せない明細のうち、同じ取引の仕訳が口座（補助科目）を付けずに入れてあるもの。その仕訳をこの口座に移せば合う。 */
  unsplitEntries: number
  /** 確認待ちを確定しても残る差と、それが生まれた日。日付のずれで後から打ち消し合う差は含めない。 */
  differences: BalanceDifference[]
  gaps: ReconcileGap[]
  /** gaps が無ければ true（残高チェーンが連続＝取りこぼしなし）。 */
  balanced: boolean
}

export interface ReconcileReport {
  accounts: AccountReconcile[]
}
