/**
 * server API クライアント。認証は無い（サーバは 127.0.0.1 限定バインド）。
 * すべてのリクエストは req() を通し、対象の帳簿（X-Book-Id）と会計年度（X-Fiscal-Year）を送る。
 * 年度は URL が持つ（nav/route）。既定の年度を見ているときは送らない。
 */
import { NO_SUB_ID } from '@kanean/shared'
import { once } from './lib/once.js'
import { notifyChanged } from './lib/query.js'
import { trackWrite } from './lib/unsaved.js'
import type { PeriodRange } from './lib/period.js'
import { hashYear } from './nav/route.js'

/** 現在対象の帳簿。App が起動時に設定する（localStorage から復元）。 */
let currentBookId: string | null = null

export function setCurrentBookId(id: string | null): void {
  currentBookId = id
}
export function getCurrentBookId(): string | null {
  return currentBookId
}

/**
 * クエリ文字列を組む（issue #158。10箇所の URLSearchParams 定型を一本化）。
 * undefined / null / 空文字 / false は落とす。true は '1'。空なら ''、あれば先頭 ? 付き。
 * CSV パス等を組む画面側からも使う（issue #247 で export。手組みの URLSearchParams は作らない）。
 */
export function qsOf(params: Record<string, string | number | boolean | null | undefined>): string {
  const p = new URLSearchParams()
  for (const [k, v] of Object.entries(params)) {
    if (v == null || v === '' || v === false) continue
    p.set(k, v === true ? '1' : String(v))
  }
  const s = p.toString()
  return s ? `?${s}` : ''
}

/**
 * fetch のラッパ。生 fetch を直接使わないこと（帳簿ヘッダが漏れると、1冊の間は動いてしまい
 * 2冊目で初めて壊れる）。ブラウザネイティブの GET（<a href> / <img src>）は
 * ヘッダを載せられないため bookQuery() で `?bookId=` を付ける。
 */
async function req(url: string, init?: RequestInit, readOnly = false): Promise<Response> {
  const headers = new Headers(init?.headers)
  if (currentBookId && !headers.has(BOOK_HEADER)) headers.set(BOOK_HEADER, currentBookId)
  const year = hashYear()
  if (year && !headers.has(FISCAL_YEAR_HEADER)) headers.set(FISCAL_YEAR_HEADER, String(year))
  const send = () =>
    fetch(url, { ...init, headers }).catch(() => {
      throw new Error('アプリの処理につながりません。アプリを開き直してください')
    })
  if (readOnly || (init?.method ?? 'GET') === 'GET') return send()
  // 中身を比べられないファイルは、いつも送る。
  const res = await trackWrite(
    typeof init?.body === 'object'
      ? send()
      : once(JSON.stringify([currentBookId, year, init?.method, url, init?.body]), send),
  )
  // 書き込みが通ったら、開いている画面の値を読み直させる。
  if (res.ok) notifyChanged()
  return res
}

/** 本文を送って答えをもらうだけの POST（書き込まないので、画面は読み直さない）。 */
const readPost = (url: string, body: unknown): Promise<Response> =>
  req(
    url,
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) },
    true,
  )

/**
 * Response をそのまま扱いたい特殊経路（様式PDFの ArrayBuffer 取得、デスクトップ限定ルートの
 * 存在確認など）向けの fetch。req() と同じく帳簿ヘッダを必ず付ける。JSON API は api.* を使うこと。
 */
export function apiFetch(path: string, init?: RequestInit): Promise<Response> {
  return req(path, init)
}

/** ヘッダを付けられない GET（<a href> / <img src>）に付ける、帳簿と年度の指定。 */
export function bookQuery(sep: '?' | '&' = '?'): string {
  const query = qsOf({ bookId: currentBookId, fiscalYear: hashYear() }).slice(1)
  return query && sep + query
}

/**
 * API エラー。サーバは2形式を返す: `{error: "文字列"}`（業務API）と
 * `{error: {code, message}}`（帳簿・モード・帳簿解決）。後者は code と付随情報（books）を
 * 呼び出し側が分岐に使うため、Error に載せて運ぶ。
 */
export class ApiError extends Error {
  /** 理由の種類（books_not_single など）。 */
  readonly code?: string
  /** 帳簿の取り込み（409 book_id_conflict）で、扱いを選ぶための材料。 */
  readonly conflict?: ImportConflict
  /** 明細の取り込み（409）で、残高が取込済みの明細とつながらないところ。 */
  readonly broken?: BalanceBreak
  constructor(
    message: string,
    { code, conflict, broken }: Pick<ApiError, 'code' | 'conflict' | 'broken'> = {},
  ) {
    super(message)
    this.name = 'ApiError'
    this.code = code
    this.conflict = conflict
    this.broken = broken
  }
}

/** 失敗した応答なら、サーバの書いた理由を投げる。 */
async function assertOk(res: Response): Promise<Response> {
  if (!res.ok) {
    const { error, ...rest } = (await res.json().catch(() => ({}))) as {
      error?: string | { code?: string; message?: string }
      conflict?: ImportConflict
      broken?: BalanceBreak
    }
    const { code, message } = typeof error === 'object' ? error : { message: error }
    throw new ApiError(message ?? `HTTP ${res.status}`, { ...rest, code })
  }
  return res
}

const json = async <T>(res: Response): Promise<T> => (await assertOk(res)).json() as Promise<T>

/** 仕訳の登録・編集で送る内容。 */
export interface EntryInput {
  entryDate: string
  slipNo?: string | null
  description?: string | null
  memo?: string | null
  lines: ManualEntryLineInput[]
}

// ---- wire 型は shared が正（issue #128 / #236）。ここは import + 再輸出のみ ----
import { BOOK_HEADER, FISCAL_YEAR_HEADER } from '@kanean/shared'
import type {
  Side,
  TrialBalance,
  ProfitAndLoss,
  BalanceSheet,
  LedgerRow,
  GeneralLedger,
  SubLedger,
  MonthlyTrend,
  TaxSalesSummary,
  TaxExcludedProfitAndLoss,
  DepartmentColumn,
  DepartmentTrialBalance,
  DepartmentProfitAndLoss,
  CompareCell,
  ComparativeTrialBalance,
  ComparativeProfitAndLoss,
  ComparativeBalanceSheet,
  EntryLineView,
  EntryView,
  EntryDetail,
  EntryListPage,
  ListEntriesFilter,
  AcquisitionJob,
  AcquisitionTarget,
  AcquisitionTargets,
  ClassificationPolicy,
  BookInfo,
  AppMode,
  McpLinkStatus,
  ImportBookResult,
  ImportConflict,
  ImportMode,
  BookBackups,
  FoundBackup,
  RestoreResult,
  BusinessSettingsView,
  BusinessSettingsPatch,
  TaxProfile,
  TaxProfilePatch,
  FiscalYearView,
  HomeSummary,
  HomeAccount,
  HomeFiling,
  FilingDue,
  FiledDifference,
  HomeReceivable,
  Account,
  AccountInput,
  StatementItemView,
  TaxCategory,
  Counterparty,
  CounterpartyInput,
  SubAccount,
  SubAccountInput,
  Department,
  Item,
  ItemInput,
  Rule,
  RuleCondition,
  RuleInput,
  RulePreview,
  RulePreviewInput,
  ServiceCatalogEntry,
  LinkedService,
  RegisteredService,
  ColumnRole,
  CsvLayout,
  CsvReading,
  CsvReadingResult,
  ImportFormat,
  ManualEntryLineInput,
  DraftCount,
  DraftLineView,
  DraftSuggestion,
  DraftView,
  ReceivableCollection,
  SplitLine,
  ListDraftsOpts,
  BatchConfirmResult,
  AuditLogPage,
  BulkEditInput,
  BulkEditResult,
  CsvImportResult,
  BalanceBreak,
  ImportRun,
  JournalImportPlan,
  JournalImportPreview,
  JournalImportResult,
  JournalImportView,
  RawListFilter,
  RawTransactionView,
  RawTransactionListResponse,
  BalanceDifference,
  AccountReconcile,
  ReconcileReport,
  TaxForecast,
  ConsumptionTaxReturn,
  ConsumptionInputsPatch,
  DeductionWorksheet,
  BlueReturnSummary,
  BlueStatementReport,
  BusinessCategory,
  ConsumptionMethod,
  ConsumptionCreditOption,
  ByTaxRate,
  DeductionBox,
  DeductionKey,
  ManualDeductionKey,
  BookedInputKey,
  TaxReturnInputsPatch,
  PersonalPayment,
  WithholdingSaleInput,
  WithholdingSaleResult,
  IncomeTaxReturn,
  DepreciationMethod,
  AssetYearView,
  FixedAssetView,
  FixedAssetInput,
  AssetPurchase,
  AssetPreview,
  AssetPreviewInput,
  AssetPreviewResult,
  AssetSchedule,
  AssetKind,
  AssetRegister,
  AssetCandidate,
  AssetAccountCheck,
  AssetPostingState,
  OutsideChoice,
  DepreciationPostingResult,
  DisposalKind,
  DisposalInput,
  DisposalPreview,
  PlannedEntry,
  ProrationSettingView,
  ProrationSetup,
  ProrationPostingResult,
  SetPayeeRatio,
  UpsertProrationSetting,
  ClosingStatus,
  ClosingCheck,
  ClosingEntriesState,
  OddBalance,
  StockState,
  StockItem,
  OpeningBalanceView,
  BsAccountView,
  OpeningBalancesResponse,
  OpeningShift,
  CapitalTransferPreview,
  RolloverResult,
  RolloverPrecheck,
  AttachmentMeta,
  DocumentType,
  DocumentView,
  DocumentDetail,
  DocumentInput,
  DocumentPrefill,
  OpenedDocument,
  DocumentLineSuggestion,
  DocumentCheck,
  DocumentPayment,
  PaymentDefaults,
  PaymentResult,
  DueInvoice,
  FilingIssue,
  FilingPart,
  FilingPrecheck,
  FilingSheetItem,
  FilingSheetGroup,
  FilingInstructionSheet,
  FilingTaxKind,
  FilingMethod,
  FilingRecord,
} from '@kanean/shared'

export type {
  Side,
  TrialBalance,
  ProfitAndLoss,
  BalanceSheet,
  LedgerRow,
  GeneralLedger,
  SubLedger,
  MonthlyTrend,
  TaxSalesSummary,
  TaxExcludedProfitAndLoss,
  DepartmentColumn,
  DepartmentTrialBalance,
  DepartmentProfitAndLoss,
  CompareCell,
  ComparativeTrialBalance,
  ComparativeProfitAndLoss,
  ComparativeBalanceSheet,
  EntryLineView,
  EntryView,
  EntryDetail,
  ListEntriesFilter,
  AcquisitionJob,
  AcquisitionTarget,
  ClassificationPolicy,
  BookInfo,
  AppMode,
  McpLinkStatus,
  ImportConflict,
  ImportMode,
  BusinessSettingsView,
  BusinessSettingsPatch,
  TaxProfile,
  TaxProfilePatch,
  FiscalYearView,
  HomeSummary,
  HomeAccount,
  HomeFiling,
  FilingDue,
  FiledDifference,
  HomeReceivable,
  Account,
  StatementItemView,
  TaxCategory,
  Counterparty,
  CounterpartyInput,
  SubAccount,
  Department,
  Item,
  ItemInput,
  Rule,
  RuleCondition,
  RuleInput,
  RulePreview,
  ServiceCatalogEntry,
  LinkedService,
  ColumnRole,
  CsvLayout,
  CsvReading,
  CsvReadingResult,
  ManualEntryLineInput,
  DraftCount,
  DraftLineView,
  DraftSuggestion,
  DraftView,
  SplitLine,
  CsvImportResult,
  JournalImportView,
  RawListFilter,
  RawTransactionView,
  BalanceDifference,
  AccountReconcile,
  TaxForecast,
  ConsumptionTaxReturn,
  DeductionWorksheet,
  BlueReturnSummary,
  BusinessCategory,
  ConsumptionMethod,
  ConsumptionCreditOption,
  ByTaxRate,
  DeductionBox,
  DeductionKey,
  ManualDeductionKey,
  BookedInputKey,
  TaxReturnInputsPatch,
  PersonalPayment,
  WithholdingSaleInput,
  IncomeTaxReturn,
  DepreciationMethod,
  AssetYearView,
  FixedAssetView,
  AssetPreview,
  AssetPreviewInput,
  AssetPreviewResult,
  AssetSchedule,
  AssetKind,
  AssetRegister,
  AssetCandidate,
  AssetAccountCheck,
  AssetPostingState,
  DisposalKind,
  DisposalInput,
  DisposalPreview,
  PlannedEntry,
  ProrationSettingView,
  ProrationSetup,
  ClosingStatus,
  ClosingEntriesState,
  OddBalance,
  StockItem,
  OpeningBalanceView,
  BsAccountView,
  OpeningBalancesResponse,
  AttachmentMeta,
  DocumentType,
  DocumentView,
  DocumentDetail,
  DocumentInput,
  DocumentPrefill,
  OpenedDocument,
  DocumentCheck,
  DocumentPayment,
  DueInvoice,
  FilingIssue,
  FilingPart,
  FilingPrecheck,
  FilingSheetItem,
  FilingSheetGroup,
  FilingInstructionSheet,
  FilingTaxKind,
  FilingMethod,
  FilingRecord,
}

/** 仕訳帳の CSV を、取り込み方と一緒に送る。 */
function sendJournal(
  path: string,
  file: File,
  plan: JournalImportPlan,
  readOnly: boolean,
): Promise<Response> {
  const body = new FormData()
  body.set('file', file)
  body.set('plan', JSON.stringify(plan))
  return req(path, { method: 'POST', body }, readOnly)
}

/** 帳票。会計年度が1つも無い帳簿では null。 */
const getReport = <T>(
  name: string,
  { from, to, tax }: PeriodRange & { tax?: 'excluded' } = {},
): Promise<T | null> =>
  getJson<{ report: T | null }>(`/api/reports/${name}${qsOf({ from, to, tax })}`).then(
    (d) => d.report,
  )

/** 元帳の場所。subId を渡すと補助元帳で、{@link NO_SUB_ID} なら補助科目を付けずに入れた分。 */
export const ledgerUrl = (
  accountId: number,
  subId?: number,
  { file = '', from, to }: PeriodRange & { file?: '' | '/csv' } = {},
): string =>
  (subId ? `/api/reports/sub-ledger/${subId}` : `/api/reports/ledger/${accountId}`) +
  file +
  qsOf({ sub: subId === NO_SUB_ID && 'none', from, to })

export const api = {
  // 既定はアクティブのみ。アーカイブ済みを見せる画面（設定の帳簿パネル）だけ includeArchived を渡す。
  books: (includeArchived = false) =>
    getJson<{ books: BookInfo[] }>(`/api/books${qsOf({ includeArchived })}`).then((d) => d.books),
  createBook: (name: string) =>
    postJson<{ book: BookInfo }>('/api/books', { name }).then((d) => d.book),
  renameBook: (id: string, name: string) => patchJson<{ ok: true }>(`/api/books/${id}`, { name }),
  archiveBook: (id: string) => postJson<{ ok: true }>(`/api/books/${id}/archive`, {}),
  unarchiveBook: (id: string) => postJson<{ ok: true }>(`/api/books/${id}/unarchive`, {}),
  /**
   * エクスポート zip を取り込む（エクスポートの対。data-ops spec）。
   * ボディは zip の生バイト列（multipart にしない＝ブラウザが File をそのままストリームするので、
   * 証憑を含む大きなエクスポートでもメモリに載せずに送れる）。
   * `mode` 未指定で帳簿IDが衝突すると ApiError（code=`book_id_conflict`・`conflict` 付き）。
   */
  importBook: (file: File, mode?: ImportMode) =>
    req(`/api/books/import${mode ? `?mode=${mode}` : ''}`, { method: 'POST', body: file }).then(
      (r) => json<ImportBookResult>(r),
    ),
  /** 帳簿の控えの一覧と、置き場所。 */
  backups: (bookId: string) =>
    getJson<{ backups: BookBackups }>(`/api/books/${bookId}/backups`).then((d) => d.backups),
  backupNow: (bookId: string) =>
    postJson<{ backups: BookBackups }>(`/api/books/${bookId}/backups`, {}).then((d) => d.backups),
  restoreBackup: (bookId: string, file: string) =>
    postJson<RestoreResult>(`/api/books/${bookId}/backups/restore`, { file }),
  /** 控えの置き場所を変え、そこに控える。 */
  setBackupFolder: (path: string) => putJson<{ ok: true }>('/api/backup-folder', { path }),
  /** 選んだフォルダの中にある控え。 */
  findBackups: (path: string) =>
    postJson<{ found: FoundBackup[] }>('/api/backup-folder/find', { path }).then((d) => d.found),
  /** 見つけた控えから、帳簿を取り込む。同じ帳簿がもうあるときの扱いは {@link api.importBook} と同じ。 */
  importBackup: (from: { dir: string; file: string }, mode?: ImportMode) =>
    postJson<ImportBookResult>('/api/backup-folder/import', { ...from, mode }),
  /** Mac のダイアログで、フォルダを選んでもらう（デスクトップ版だけ）。やめたら null。 */
  chooseFolder: (purpose: 'keep' | 'find') =>
    postJson<{ path: string | null }>('/api/desktop/choose-folder', { purpose }),
  showBackupFolder: () => postJson<{ ok: true }>('/api/desktop/backup-folder/show', {}),
  // AI 連携の疎通状態（web-app spec「AI 連携の疎通案内」）。返るのは**観測できた事実**だけで、
  // 「クライアントが導入されているか」は含まない（アプリからは判別できない）。
  mcpLink: () => getJson<McpLinkStatus>('/api/mcp-link'),
  // アプリモード（未設定は null）。起動シーケンスの最初に呼ぶ。
  appMode: () => getJson<{ mode: AppMode | null }>('/api/app-mode').then((d) => d.mode),
  setAppMode: (mode: AppMode) =>
    putJson<{ mode: AppMode }>('/api/app-mode', { mode }).then((d) => d.mode),
  accounts: (includeInactive = false) =>
    getJson<{ accounts: Account[] }>(`/api/accounts${qsOf({ includeInactive })}`).then(
      (d) => d.accounts,
    ),
  createAccount: (input: AccountInput) => postJson<{ id: number }>('/api/accounts', input),
  updateAccount: (id: number, input: AccountInput) =>
    putJson<{ ok: true }>(`/api/accounts/${id}`, input),
  setAccountActive: (id: number, isActive: boolean) =>
    postJson<{ ok: true }>(`/api/accounts/${id}/active`, { isActive }),
  statementItems: () =>
    getJson<{ statementItems: StatementItemView[] }>('/api/statement-items').then(
      (d) => d.statementItems,
    ),
  businessSettings: () =>
    getJson<{ settings: BusinessSettingsView }>('/api/business-settings').then((d) => d.settings),
  updateBusinessSettings: (patch: BusinessSettingsPatch) =>
    putJson<{ settings: BusinessSettingsView }>('/api/business-settings', patch).then(
      (d) => d.settings,
    ),
  /** 見ている年度の申告のしかた（青色・白色、消費税の計算方法など）。 */
  taxProfile: () =>
    getJson<{ profile: TaxProfile | null }>('/api/tax-profile').then((d) => d.profile),
  updateTaxProfile: (patch: TaxProfilePatch) =>
    putJson<{ profile: TaxProfile }>('/api/tax-profile', patch).then((d) => d.profile),
  draftCount: (bookId?: string) =>
    req(
      '/api/drafts/count',
      bookId === undefined ? undefined : { headers: { [BOOK_HEADER]: bookId } },
    ).then((r) => json<DraftCount>(r)),
  drafts: (filter?: number | ListDraftsOpts) => {
    // 後方互換: 数値1個は従来の subAccountId 指定。
    const f: ListDraftsOpts = typeof filter === 'number' ? { subAccountId: filter } : (filter ?? {})
    return getJson<{ drafts: DraftView[] }>(
      `/api/drafts${qsOf({ subAccountId: f.subAccountId, from: f.from, to: f.to, q: f.q, confidence: f.confidence })}`,
    ).then((d) => d.drafts)
  },
  /** まとめて確定する。1回に送れるのは500件までなので、分けて送る。 */
  confirmBatch: async (ids: readonly number[]): Promise<BatchConfirmResult[]> => {
    const results: BatchConfirmResult[] = []
    for (let i = 0; i < ids.length; i += 500) {
      results.push(
        ...(
          await postJson<{ results: BatchConfirmResult[] }>('/api/entries/confirm-batch', {
            ids: ids.slice(i, i + 500),
          })
        ).results,
      )
    }
    return results
  },
  /** ホームに出す「やること」・口座の残高・入金の予定。 */
  home: () => getJson<{ home: HomeSummary | null }>('/api/home').then((d) => d.home),
  taxForecast: (params?: { extraExpense?: number; extraDeduction?: number }) => {
    return getJson<{ forecast: TaxForecast | null }>(
      `/api/tax-forecast${qsOf({ extraExpense: params?.extraExpense, extraDeduction: params?.extraDeduction })}`,
    ).then((d) => d.forecast)
  },
  acquisitionTargets: () => getJson<AcquisitionTargets>('/api/acquisition/targets'),
  acquisitionJobs: () =>
    getJson<{ jobs: AcquisitionJob[] }>('/api/acquisition/jobs').then((d) => d.jobs),
  startAcquisition: (source: string) =>
    postJson<AcquisitionJob>('/api/acquisition/jobs', { source }),
  abortAcquisition: (jobId: string) =>
    postJson<AcquisitionJob>(`/api/acquisition/jobs/${encodeURIComponent(jobId)}/abort`, {}),
  forgetAcquisitionLogins: () =>
    postJson<{ ok: true }>('/api/desktop/acquisition/forget-logins', {}),
  printPreview: () => postJson<{ ok: true }>('/api/desktop/print', {}).then(() => undefined),
  classificationPolicy: () => getJson<ClassificationPolicy>('/api/acquisition/policy'),
  saveClassificationPolicy: (text: string) =>
    putJson<ClassificationPolicy>('/api/acquisition/policy', { text }),
  resetClassificationPolicy: () =>
    delJson<ClassificationPolicy & { hadOverride: boolean }>('/api/acquisition/policy'),
  serviceCatalog: () =>
    getJson<{ catalog: ServiceCatalogEntry[] }>('/api/services/catalog').then((d) => d.catalog),
  services: (includeInactive = false) =>
    getJson<{ services: LinkedService[] }>(`/api/services${qsOf({ includeInactive })}`).then(
      (d) => d.services,
    ),
  registerService: (input: {
    serviceKey: string
    name?: string | null
    subAccountId?: number | null
  }) => postJson<RegisteredService>('/api/services', input),
  /** 読み方を組み込んでいない銀行・カードを、CSV の読み方と一緒に登録する。 */
  registerCsvService: (input: {
    name: string
    kind: 'bank' | 'card'
    layout: CsvLayout
    institution?: string
    subAccountId?: number | null
  }) => postJson<RegisteredService>('/api/services/csv', input),
  /** CSV を試しに読む。読み方を渡さなければ、中身から推測する。 */
  readCsv: (file: File, layout?: CsvLayout) =>
    req(
      `/api/import-formats/read${qsOf({ layout: layout && JSON.stringify(layout) })}`,
      { method: 'POST', body: file },
      true,
    ).then((r) => json<CsvReading>(r)),
  /**
   * 明細の CSV を取り込む。layout を渡すと、組込の読み取りの代わりにその読み方で読む。
   * 残高が取込済みの明細とつながらなければ、取り込まずに投げる（ApiError の broken）。anyway なら、そのまま取り込む。
   */
  importCsv: (
    { serviceKey, accountRef }: LinkedService,
    file: File,
    { layout, anyway }: { layout?: CsvLayout; anyway?: boolean } = {},
  ): Promise<CsvImportResult> =>
    req(
      `/api/import${qsOf({ sourceType: serviceKey, accountRef, fileName: file.name, layout: layout && JSON.stringify(layout), anyway })}`,
      { method: 'POST', body: file },
    ).then((r) => json<CsvImportResult>(r)),
  /** 口座の、これまでの取り込み。 */
  importRuns: (accountRef: string) =>
    getJson<{ runs: ImportRun[] }>(`/api/imports${qsOf({ accountRef })}`).then((d) => d.runs),
  undoImport: (id: number) => delJson<{ ok: true }>(`/api/imports/${id}`),
  /** ほかの会計ソフトの仕訳帳を、試しに読む。 */
  previewJournal: (file: File, plan: JournalImportPlan) =>
    sendJournal('/api/journal-imports/preview', file, plan, true).then((r) =>
      json<JournalImportPreview>(r),
    ),
  importJournal: (file: File, plan: JournalImportPlan) =>
    sendJournal('/api/journal-imports', file, plan, false).then((r) =>
      json<JournalImportResult>(r),
    ),
  journalImports: () =>
    getJson<{ imports: JournalImportView[] }>('/api/journal-imports').then((d) => d.imports),
  undoJournalImport: (id: number) =>
    delJson<{ removed: number; kept: number }>(`/api/journal-imports/${id}`),
  setLine: (
    lineId: number,
    patch: { accountId?: number; subAccountId?: number | null; taxCategoryId?: number | null },
  ) => patchJson<{ ok: true }>(`/api/lines/${lineId}`, patch),
  taxCategories: () =>
    getJson<{ taxCategories: TaxCategory[] }>('/api/tax-categories').then((d) => d.taxCategories),
  /** 選んだ仕訳の科目・取引先をまとめて変える。 */
  bulkEdit: (input: BulkEditInput) => postJson<BulkEditResult>('/api/entries/bulk-edit', input),
  /** まとめて直した仕訳を、元の内容に戻す。 */
  bulkRevert: (logIds: number[]) =>
    postJson<BulkEditResult>('/api/entries/bulk-revert', { logIds }),
  confirm: (entryId: number) => postJson<{ ok: true }>(`/api/entries/${entryId}/confirm`, {}),
  createEntry: (input: EntryInput & { status?: 'draft' | 'confirmed' }) =>
    postJson<{ id: number }>('/api/entries', input),
  trialBalance: (period?: PeriodRange) => getReport<TrialBalance>('trial-balance', period),
  pl: (period?: PeriodRange) => getReport<ProfitAndLoss>('pl', period),
  taxExcludedPl: (period?: PeriodRange) =>
    getReport<TaxExcludedProfitAndLoss>('tax-excluded-pl', period),
  /** to の日の残高（省略時は期末）。 */
  bs: (to?: string) => getReport<BalanceSheet>('bs', { to }),
  monthlyTrend: () => getReport<MonthlyTrend>('monthly-trend'),
  taxSales: () =>
    getJson<{ report: TaxSalesSummary | null }>('/api/reports/tax-sales').then((d) => d.report),
  consumptionTaxReturn: () =>
    getJson<{ report: ConsumptionTaxReturn | null }>('/api/tax-return/consumption').then(
      (d) => d.report,
    ),
  blueDeduction: () =>
    getJson<{ report: BlueReturnSummary | null }>('/api/tax-return/blue-deduction').then(
      (d) => d.report,
    ),
  blueStatement: () =>
    getJson<{ report: BlueStatementReport | null }>('/api/tax-return/blue-statement').then(
      (d) => d.report,
    ),
  setConsumptionInputs: (input: ConsumptionInputsPatch) =>
    postJson<{ ok: true }>('/api/tax-return/consumption/inputs', input),
  incomeTaxReturn: () =>
    getJson<{ report: IncomeTaxReturn | null }>('/api/tax-return/income-tax').then((d) => d.report),
  setTaxReturnInputs: (input: TaxReturnInputsPatch) =>
    postJson<{ ok: true }>('/api/tax-return/income-tax/inputs', input),
  /** 帳簿の事業主貸にある、所得控除・予定納税に当たる支払い。 */
  /** 入金を待っている売上の仕訳に、引かれるはずの源泉徴収を入れる。 */
  markExpectedWithholding: () =>
    postJson<{ logIds: number[] }>('/api/tax-return/expected-withholding', {}),
  postWithholdingSale: (input: WithholdingSaleInput) =>
    postJson<{ result: WithholdingSaleResult }>('/api/tax-return/withholding-sale', input).then(
      (d) => d.result,
    ),
  // 申告の提出支援（filing spec）。precheck・指示書は参照系（年度なしは null）。
  filingPrecheck: () =>
    getJson<{ precheck: FilingPrecheck | null }>('/api/filing/precheck').then((d) => d.precheck),
  filingSheet: () =>
    getJson<{ sheet: FilingInstructionSheet | null }>('/api/filing/instruction-sheet').then(
      (d) => d.sheet,
    ),
  filingRecords: (year?: number) =>
    getJson<{ records: FilingRecord[] }>(`/api/filing/records${qsOf({ year })}`).then(
      (d) => d.records,
    ),
  createFilingRecord: (input: {
    taxKind: FilingTaxKind
    method: FilingMethod
    submittedOn: string
    receiptNumber?: string | null
    memo?: string | null
  }) => postJson<{ record: FilingRecord }>('/api/filing/records', input).then((d) => d.record),
  deleteFilingRecord: (id: number) => delJson<{ ok: true }>(`/api/filing/records/${id}`),
  uploadFilingAttachment: (recordId: number, file: File) =>
    req(`/api/filing/records/${recordId}/attachments${qsOf({ fileName: file.name })}`, {
      method: 'POST',
      headers: { 'Content-Type': file.type || 'application/octet-stream' },
      body: file,
    })
      .then((r) => json<{ attachment: AttachmentMeta }>(r))
      .then((d) => d.attachment),
  departmentTrialBalance: (period?: PeriodRange) =>
    getReport<DepartmentTrialBalance>('department-trial-balance', period),
  departmentPl: (period?: PeriodRange) =>
    getReport<DepartmentProfitAndLoss>('department-pl', period),
  ledger: (accountId: number, subId?: number) =>
    getJson<{ report: GeneralLedger | SubLedger | null }>(ledgerUrl(accountId, subId)).then(
      (d) => d.report,
    ),
  reconciliation: () =>
    getJson<{ report: ReconcileReport }>('/api/reports/reconciliation').then((d) => d.report),
  importFormats: () =>
    getJson<{ formats: ImportFormat[] }>('/api/import-formats').then((d) => d.formats),
  updateImportFormat: (id: number, patch: { name?: string; layout?: CsvLayout }) =>
    patchJson<{ ok: true }>(`/api/import-formats/${id}`, patch),
  rawTransactions: (filter: RawListFilter) =>
    getJson<RawTransactionListResponse>(`/api/raw-transactions${qsOf({ ...filter })}`),
  ignoreRaw: (id: number) => postJson<{ ok: true }>(`/api/raw-transactions/${id}/ignore`, {}),
  /** 取り込んだ明細と同じ取引が、もう帳簿にある。明細は載せず、その仕訳を明細の口座のものにする。 */
  dropDuplicate: (draftId: number, entryId: number) =>
    postJson<{ logIds: number[] }>(`/api/drafts/${draftId}/duplicate`, { entryId }),
  /** 明細と同じ取引の、口座を付けずに入れた仕訳を、その口座へ移す。 */
  adoptUnsplit: (subAccountId: number) =>
    postJson<{ logIds: number[] }>(`/api/reports/reconciliation/${subAccountId}/adopt`, {}).then(
      (d) => d.logIds,
    ),
  /** counter は、載せないことにする前に選んであった相手の科目。 */
  restoreRaw: (
    id: number,
    counter?: Pick<EntryLineView, 'accountId' | 'subAccountId' | 'taxCategoryId'>,
  ) => postJson<{ ok: true }>(`/api/raw-transactions/${id}/restore`, { counter }),
  linkTransfer: (outRawId: number, inRawId: number) =>
    postJson<{ entryId: number }>('/api/settlement/link', { outRawId, inRawId }).then(
      (d) => d.entryId,
    ),
  /** 取り込んだ入金を、請求書の回収として確定する。 */
  settleDraft: (id: number, documentIds: number[]) =>
    postJson<{ ok: true }>(`/api/drafts/${id}/settle`, { documentIds }),
  /** ある取引先の、入金を待っている売掛金。amount を渡すと、その入金の分け方も返る。 */
  receivableCollection: (params: { counterpartyId: number; date: string; amount: number | null }) =>
    getJson<{ collection: ReceivableCollection }>(
      `/api/receivables/collection${qsOf(params)}`,
    ).then((d) => d.collection),
  splitDraft: (id: number, lines: ManualEntryLineInput[]) =>
    postJson<{ ok: true }>(`/api/drafts/${id}/split`, { lines }),
  unlinkTransfer: (rawId: number) => postJson<{ ok: true }>('/api/settlement/unlink', { rawId }),
  /** 会計年度の一覧。bookId を渡すと、開いていない帳簿のものを見る。 */
  fiscalYears: (bookId?: string) =>
    req(
      '/api/fiscal-years',
      bookId === undefined ? undefined : { headers: { [BOOK_HEADER]: bookId } },
    )
      .then((r) => json<{ fiscalYears: FiscalYearView[] }>(r))
      .then((d) => d.fiscalYears),
  /** 次の会計年度を始める（前の年度は締めなくてよい）。 */
  startNextFiscalYear: () =>
    postJson<{ fiscalYear: FiscalYearView }>('/api/fiscal-years/next', {}).then(
      (d) => d.fiscalYear,
    ),
  /** 締めを取り消すと元に戻る、手で直した翌年度の開始残高（科目の名前）。 */
  openingEdits: (id: number) =>
    getJson<{ edited: string[] }>(`/api/closing/reopen/${id}`).then((d) => d.edited),
  reopenFiscalYear: (id: number) => postJson<{ ok: true }>(`/api/closing/reopen/${id}`, {}),
  // 初回セットアップ: 推奨年度の取得・対象年度の確定（暦年1本を open で作成）。
  suggestedFiscalYear: () =>
    getJson<{ year: number }>('/api/fiscal-years/suggested').then((d) => d.year),
  /** まだ何も入れていない最初の年度を、別の年にする。 */
  moveInitialFiscalYear: (year: number) =>
    putJson<{ ok: true }>('/api/fiscal-years/initial', { year }),
  createInitialFiscalYear: (year: number) =>
    postJson<{ fiscalYear: FiscalYearView }>('/api/fiscal-years', { year }).then(
      (d) => d.fiscalYear,
    ),
  /** 前の年度との比較。前の年度も同じ月日の範囲で集計する。 */
  comparePl: (period?: PeriodRange & { tax?: 'excluded' }) =>
    getReport<ComparativeProfitAndLoss>('comparison/pl', period),
  compareTrialBalance: (period?: PeriodRange) =>
    getReport<ComparativeTrialBalance>('comparison/trial-balance', period),
  compareBs: (to?: string) => getReport<ComparativeBalanceSheet>('comparison/bs', { to }),
  /**
   * サーバが作るファイル（CSV・PDF）を名前付きでダウンロードする（Blob 経由）。画面からは ui/saveFile.ts を使う。
   * Shift_JIS で欠落した文字があれば（X-Export-Lossy-Chars ヘッダ）警告文字列を返す。
   */
  download: async (path: string, filename: string): Promise<string | void> => {
    const res = await assertOk(await req(path))
    const lossy = res.headers.get('X-Export-Lossy-Chars')
    const url = URL.createObjectURL(await res.blob())
    const a = document.createElement('a')
    a.href = url
    a.download = filename
    document.body.appendChild(a)
    a.click()
    a.remove()
    URL.revokeObjectURL(url)
    if (lossy)
      return `Shift_JIS に変換できない文字（${decodeURIComponent(lossy)}）が ? に置換されました。該当の摘要・科目名・取引先名を見直してください。`
  },
  /** サーバが作る PDF など、ファイルの中身。 */
  file: async (path: string, name: string): Promise<File> => {
    const blob = await (await assertOk(await req(path))).blob()
    return new File([blob], name, { type: blob.type })
  },
  entries: (filter: ListEntriesFilter = {}) =>
    getJson<EntryListPage>(`/api/entries${qsOf({ ...filter })}`),
  recallEntries: (q: string) =>
    getJson<{ entries: EntryView[] }>(`/api/entries/recall${qsOf({ q })}`).then((d) => d.entries),
  entry: (id: number) => getJson<{ entry: EntryDetail }>(`/api/entries/${id}`).then((d) => d.entry),
  updateEntry: (id: number, input: EntryInput & { note?: string | null }) =>
    putJson<{ logId: number }>(`/api/entries/${id}`, input),
  /** asImported なら、確定のときに分けた科目もやめて、取り込んだときの形に戻す。 */
  unconfirmEntry: (id: number, note?: string | null, { asImported = false } = {}) =>
    postJson<{ ok: true }>(`/api/entries/${id}/unconfirm`, { note: note ?? null, asImported }),
  deleteEntry: (id: number, note?: string | null) =>
    delJson<{ ok: true }>(`/api/entries/${id}`, { note: note ?? null }),
  /** 訂正・削除の記録。targetId を渡せば1つの仕訳のもの、無ければ年度のもの。 */
  auditLogs: (params: { targetId?: number; offset?: number; limit?: number }) =>
    getJson<AuditLogPage>(`/api/audit-logs${qsOf(params)}`),
  assetRegister: () =>
    getJson<{ register: AssetRegister | null }>('/api/fixed-assets').then((d) => d.register),
  assetSchedule: (id: number) =>
    getJson<{ schedule: AssetSchedule }>(`/api/fixed-assets/${id}/schedule`).then(
      (d) => d.schedule,
    ),
  /** 登録の途中の試算。計算に足りない入力があるあいだは null。 */
  previewAsset: (input: AssetPreviewInput, id?: number) =>
    readPost('/api/fixed-assets/preview', { ...input, id })
      .then((r) => json<{ preview: AssetPreviewResult }>(r))
      .then((d) => d.preview),
  createAsset: (
    input: FixedAssetInput,
    options: { purchase?: AssetPurchase; bookIntake?: boolean },
  ) => postJson<{ id: number }>('/api/fixed-assets', { ...input, ...options }).then((d) => d.id),
  updateAsset: (id: number, input: FixedAssetInput) =>
    putJson<{ ok: true }>(`/api/fixed-assets/${id}`, input),
  deleteAsset: (id: number) => delJson<{ ok: true }>(`/api/fixed-assets/${id}`),
  /** 任意償却の資産で、見ている年度に償却する額。 */
  setAssetAmount: (id: number, amount: number) =>
    putJson<{ ok: true }>(`/api/fixed-assets/${id}/chosen-amount`, { amount }),
  linkAssetPurchase: (id: number, purchase: AssetPurchase) =>
    putJson<{ ok: true }>(`/api/fixed-assets/${id}/purchase`, purchase),
  setNotAsset: (entryId: number, notAsset: boolean) =>
    putJson<{ ok: true }>(`/api/fixed-assets/candidates/${entryId}`, { notAsset }),
  /** outside は、台帳から作ったのではない償却の仕訳がほかにあるときの扱い。 */
  postDepreciation: (outside?: OutsideChoice) =>
    postJson<{ result: DepreciationPostingResult }>('/api/fixed-assets/post-depreciation', {
      outside,
    }).then((d) => d.result),
  cancelDepreciation: () => delJson<{ ok: true }>('/api/fixed-assets/post-depreciation'),
  previewDisposal: (id: number, input: DisposalInput) =>
    readPost(`/api/fixed-assets/${id}/disposal/preview`, input)
      .then((r) => json<{ preview: DisposalPreview }>(r))
      .then((d) => d.preview),
  disposeAsset: (id: number, input: DisposalInput) =>
    postJson<{ ok: true }>(`/api/fixed-assets/${id}/disposal`, input),
  undoDisposal: (id: number) => delJson<{ ok: true }>(`/api/fixed-assets/${id}/disposal`),
  // 証憑（添付ファイル）。
  entryAttachments: (entryId: number) =>
    getJson<{ attachments: AttachmentMeta[] }>(`/api/entries/${entryId}/attachments`).then(
      (d) => d.attachments,
    ),
  uploadAttachment: (entryId: number, file: File) =>
    req(`/api/entries/${entryId}/attachments${qsOf({ fileName: file.name })}`, {
      method: 'POST',
      headers: { 'Content-Type': file.type || 'application/octet-stream' },
      body: file,
    })
      .then((r) => json<{ attachment: AttachmentMeta }>(r))
      .then((d) => d.attachment),
  /** 請求書などに載せる、角印・ロゴの画像。 */
  seal: () =>
    getJson<{ seal: AttachmentMeta | null }>('/api/business-settings/seal').then((d) => d.seal),
  setSeal: (file: File) =>
    req(`/api/business-settings/seal${qsOf({ fileName: file.name })}`, {
      method: 'PUT',
      headers: { 'Content-Type': file.type || 'application/octet-stream' },
      body: file,
    }).then((r) => json<{ seal: AttachmentMeta }>(r)),
  removeSeal: () => delJson<{ ok: true }>('/api/business-settings/seal'),
  deleteAttachment: (id: number) => delJson<{ ok: true }>(`/api/attachments/${id}`),
  /** 別の窓でファイルを見るときの URL。PDF は、ページの一覧を閉じた形で開く。 */
  viewUrl: (path: string) => `${path}${bookQuery()}#navpanes=0`,
  attachmentUrl: (id: number) => api.viewUrl(`/api/attachments/${id}/download`),
  // --- 書類（請求書など） --------------------------------------------------------
  /** 番号・件名・取引先・合計の額で、書類を種類によらず探す。 */
  searchDocuments: (q: string, limit: number) =>
    getJson<{ documents: DocumentView[] }>(`/api/documents${qsOf({ q, limit })}`).then(
      (d) => d.documents,
    ),
  documents: (docType: DocumentType) =>
    getJson<{ documents: DocumentView[] }>(`/api/documents${qsOf({ docType })}`).then(
      (d) => d.documents,
    ),
  document: (id: number) => getJson<OpenedDocument>(`/api/documents/${id}`),
  /** 新しい書類の下書き（まだ保存しない）。取引先かもとの書類を渡すと、その続きを作る。 */
  prefillDocument: (
    docType: DocumentType,
    from: { fromId?: number; counterpartyId?: number } = {},
  ) => getJson<DocumentPrefill>(`/api/documents/prefill${qsOf({ docType, ...from })}`),
  /** 書類の日付を変えたときの番号。 */
  documentNumber: (docType: DocumentType, docNo: string, date: string) =>
    getJson<{ docNo: string }>(`/api/documents/number${qsOf({ docType, docNo, date })}`).then(
      (d) => d.docNo,
    ),
  dueInvoices: () =>
    getJson<{ invoices: DueInvoice[] }>('/api/documents/due').then((d) => d.invoices),
  /** 前回の請求書から、次の下書きを作る。 */
  continueInvoices: (fromIds: readonly number[]) =>
    postJson<{ ids: number[] }>('/api/documents/due', { fromIds }).then((d) => d.ids),
  documentLineSuggestions: (counterpartyId: number | null) =>
    getJson<{ lines: DocumentLineSuggestion[] }>(
      `/api/documents/line-suggestions${qsOf({ counterpartyId })}`,
    ).then((d) => d.lines),
  checkDocument: (id: number | null, input: DocumentInput) =>
    readPost('/api/documents/check', { ...input, id }).then((r) => json<DocumentCheck>(r)),
  previewDocument: async (input: DocumentInput) =>
    new Uint8Array(
      await (await assertOk(await readPost('/api/documents/preview', input))).arrayBuffer(),
    ),
  documentPaper: async (id: number) =>
    new Uint8Array(
      await (await assertOk(await req(`/api/documents/${id}/paper.pdf`))).arrayBuffer(),
    ),
  createDocument: (input: DocumentInput) =>
    postJson<{ id: number }>('/api/documents', input).then((d) => d.id),
  updateDocument: (id: number, input: DocumentInput) =>
    putJson<{ ok: true }>(`/api/documents/${id}`, input),
  issueDocument: (id: number) => postJson<{ ok: true }>(`/api/documents/${id}/issue`, {}),
  reopenDocument: (id: number) => postJson<{ ok: true }>(`/api/documents/${id}/reopen`, {}),
  voidDocument: (id: number) => postJson<{ ok: true }>(`/api/documents/${id}/void`, {}),
  restoreDocument: (id: number) => postJson<{ ok: true }>(`/api/documents/${id}/restore`, {}),
  /** 入金を記録するときの初期値（日付・額・口座）。 */
  documentPayment: (id: number) =>
    getJson<{ payment: PaymentDefaults }>(`/api/documents/${id}/payment`).then((d) => d.payment),
  collectDocument: (id: number, payment: DocumentPayment) =>
    postJson<{ result: PaymentResult }>(`/api/documents/${id}/collect`, payment).then(
      (d) => d.result,
    ),
  /** もう仕訳に入っている入金と結び付けて、入金済みにする。 */
  linkDocumentPayment: (id: number, entryId: number) =>
    postJson<{ result: PaymentResult }>(`/api/documents/${id}/collect`, { entryId }).then(
      (d) => d.result,
    ),
  /** keepEntry なら、取り込んだ入金の仕訳も確定したまま残す。 */
  uncollectDocument: (id: number, keepEntry = false) =>
    postJson<{ ok: true }>(`/api/documents/${id}/uncollect`, { keepEntry }),

  // --- 決算 -------------------------------------------------------------------
  closingStatus: () =>
    getJson<{ status: ClosingStatus }>('/api/closing/status').then((d) => d.status),
  /** year は、画面で見ている年度と違うとき。 */
  setClosingCheck: (check: ClosingCheck, done: boolean, year?: number) =>
    req('/api/closing/checks', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(year !== undefined && { [FISCAL_YEAR_HEADER]: String(year) }),
      },
      body: JSON.stringify({ check, done }),
    }).then((r) => json<{ ok: true }>(r)),
  postStock: (items: { accountId: number; amount: number }[]) =>
    postJson<{ stock: StockState }>('/api/closing/stock', { items }).then((d) => d.stock),
  /** 去年の貸倒引当金を収入に戻し、provide なら今年の分を経費にする。 */
  postAllowance: (provide: boolean) =>
    postJson<{ ok: true }>('/api/closing/allowance', { provide }),
  accrueConsumptionTax: (accrue: boolean) =>
    postJson<{ ok: true }>('/api/closing/consumption-tax', { accrue }),
  proration: () =>
    getJson<{ proration: ProrationSetup }>('/api/proration').then((d) => d.proration),
  upsertProration: (input: UpsertProrationSetting) =>
    postJson<{ id: number }>('/api/proration/settings', input),
  deleteProration: (id: number) => delJson<{ ok: true }>(`/api/proration/settings/${id}`),
  /** 支払先だけの割合。businessRatio が null なら、科目の割合に戻す。 */
  setPayeeRatio: (settingId: number, input: SetPayeeRatio) =>
    putJson<{ ok: true }>(`/api/proration/settings/${settingId}/payee`, input),
  copyPriorProration: () => postJson<{ ok: true }>('/api/proration/copy-prior', {}),
  postProration: () =>
    postJson<{ result: ProrationPostingResult }>('/api/proration/post', {}).then((d) => d.result),
  openingBalances: () => getJson<OpeningBalancesResponse>('/api/opening-balances'),
  upsertOpeningBalance: (input: {
    accountId: number
    subAccountId?: number | null
    side: 'debit' | 'credit'
    amount: number
  }) => postJson<{ id: number }>('/api/opening-balances', input),
  /** 開始残高をまとめて動かし、動かした額を返す。exact なら、元入金を合わせて動かすことはしない。 */
  shiftOpening: (shifts: readonly OpeningShift[], exact = false) =>
    postJson<{ shifts: OpeningShift[] }>('/api/opening-balances/shift', { shifts, exact }).then(
      (d) => d.shifts,
    ),
  deleteOpeningBalance: (id: number) => delJson<{ ok: true }>(`/api/opening-balances/${id}`),
  capitalTransferPreview: () =>
    getJson<{ preview: CapitalTransferPreview }>('/api/closing/capital-transfer/preview').then(
      (d) => d.preview,
    ),
  rolloverPrecheck: () => getJson<RolloverPrecheck>('/api/closing/rollover/precheck'),
  executeRollover: () =>
    postJson<{ result: RolloverResult }>('/api/closing/rollover', { confirm: true }).then(
      (d) => d.result,
    ),

  // --- マスタ -----------------------------------------------------------------
  counterparties: (includeInactive = false) =>
    getJson<{ counterparties: Counterparty[] }>(
      `/api/counterparties${qsOf({ includeInactive })}`,
    ).then((d) => d.counterparties),
  createCounterparty: (input: CounterpartyInput) =>
    postJson<{ id: number }>('/api/counterparties', input),
  updateCounterparty: (id: number, input: CounterpartyInput) =>
    putJson<{ ok: true }>(`/api/counterparties/${id}`, input),
  /** from の仕訳・書類・残高を、すべて into のものにする。 */
  mergeCounterparties: (from: number, into: number) =>
    postJson<{ ok: true }>(`/api/counterparties/${from}/merge`, { into }),
  setCounterpartyActive: (id: number, isActive: boolean) =>
    postJson<{ ok: true }>(`/api/counterparties/${id}/active`, { isActive }),

  subAccounts: (accountId?: number, includeInactive = false) => {
    return getJson<{ subAccounts: SubAccount[] }>(
      `/api/sub-accounts${qsOf({ accountId: accountId || undefined, includeInactive })}`,
    ).then((d) => d.subAccounts)
  },
  createSubAccount: (input: SubAccountInput) =>
    postJson<{ id: number }>('/api/sub-accounts', input),
  /** 取引先別の補助科目を get-or-create（開始残高の取引先別繰越用。請求書起票と同じ補助科目に収束）。 */
  linkCounterpartySubAccount: (input: { accountId: number; counterpartyId: number }) =>
    postJson<{ id: number }>('/api/sub-accounts/by-counterparty', input).then((d) => d.id),
  updateSubAccount: (id: number, patch: Partial<Omit<SubAccountInput, 'accountId'>>) =>
    patchJson<{ ok: true }>(`/api/sub-accounts/${id}`, patch),
  setSubAccountActive: (id: number, isActive: boolean) =>
    postJson<{ ok: true }>(`/api/sub-accounts/${id}/active`, { isActive }),

  departments: (includeInactive = false) =>
    getJson<{ departments: Department[] }>(`/api/departments${qsOf({ includeInactive })}`).then(
      (d) => d.departments,
    ),
  createDepartment: (name: string) => postJson<{ id: number }>('/api/departments', { name }),
  updateDepartment: (id: number, name: string) =>
    putJson<{ ok: true }>(`/api/departments/${id}`, { name }),
  setDepartmentActive: (id: number, isActive: boolean) =>
    postJson<{ ok: true }>(`/api/departments/${id}/active`, { isActive }),

  items: (includeInactive = false) =>
    getJson<{ items: Item[] }>(`/api/items${qsOf({ includeInactive })}`).then((d) => d.items),
  createItem: (input: ItemInput) => postJson<{ id: number }>('/api/items', input),
  updateItem: (id: number, input: ItemInput) => putJson<{ ok: true }>(`/api/items/${id}`, input),
  setItemActive: (id: number, isActive: boolean) =>
    postJson<{ ok: true }>(`/api/items/${id}/active`, { isActive }),

  rules: () => getJson<{ rules: Rule[] }>('/api/rules').then((d) => d.rules),
  previewRule: (input: RulePreviewInput) =>
    readPost('/api/rules/preview', input)
      .then((r) => json<{ preview: RulePreview }>(r))
      .then((d) => d.preview),
  orderRules: (ids: readonly number[]) => putJson<{ ok: true }>('/api/rules/order', { ids }),
  applyRule: (id: number) => postJson<{ applied: number }>(`/api/rules/${id}/apply`, {}),
  createRule: (input: RuleInput) => postJson<{ id: number }>('/api/rules', input),
  updateRule: (id: number, input: RuleInput) => putJson<{ ok: true }>(`/api/rules/${id}`, input),
  setRuleActive: (id: number, isActive: boolean) =>
    postJson<{ ok: true }>(`/api/rules/${id}/active`, { isActive }),
  deleteRule: (id: number) => delJson<{ ok: true }>(`/api/rules/${id}`),
}

/** GET → JSON（83 箇所にあった `req(path).then((r) => json(r))` の手書きを畳む・issue #132）。 */
function getJson<T>(url: string): Promise<T> {
  return req(url).then((r) => json<T>(r))
}
/** DELETE → JSON。body は理由付き削除（deleteEntry の監査 note 等）用。 */
function delJson<T>(url: string, body?: unknown): Promise<T> {
  return req(
    url,
    body === undefined
      ? { method: 'DELETE' }
      : {
          method: 'DELETE',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        },
  ).then((r) => json<T>(r))
}
/** JSON body の POST/PUT 共通ヘルパー。 */
function postJson<T>(url: string, body: unknown): Promise<T> {
  return req(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }).then((r) => json<T>(r))
}
function putJson<T>(url: string, body: unknown): Promise<T> {
  return req(url, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }).then((r) => json<T>(r))
}
function patchJson<T>(url: string, body: unknown): Promise<T> {
  return req(url, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }).then((r) => json<T>(r))
}
