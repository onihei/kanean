/**
 * 帳票 API の wire 型（issue #128）。server（集計の組み立て）と web（表示）が同じ定義を使う
 * ＝ Yen 型が web まで型レベルで貫通し、フィールドのドリフト（かつて lineCode 欠落）が起きない。
 * 集計の実装は server/src/reports/（base / statements / ledgers / taxSummaries /
 * departments / comparative）。
 */
import type { Yen } from '../money.js'
import type { Side } from '../ledger.js'

export type ReportType = 'BS' | 'PL'

/** 期間フィルタ。from/to は entry_date（ISO日付）の閉区間。 */
export interface Period {
  from?: string | null
  to?: string | null
}

export interface AccountBalanceRow {
  accountId: number
  accountName: string
  reportType: ReportType
  section: string
  categoryName: string
  itemName: string
  normalBalance: Side
  /** 区分の合計から差し引く科目（減価償却累計額・売上値引など）。 */
  contra: boolean
  totalDebit: Yen
  totalCredit: Yen
  /** normal_balance 方向の残高（正＝通常側、負＝逆側）。 */
  balance: Yen
  sortOrder: number
  /** 青色申告決算書の様式ボックス line_code（AOIRO.PL.* 等。未設定の決算書科目は null）。 */
  lineCode: string | null
}

/** 試算表の1行。balance は期間の終わりの残高。 */
export interface TrialBalanceRow extends Omit<AccountBalanceRow, 'totalDebit' | 'totalCredit'> {
  /** 期間の始まりの残高（通年なら前期繰越）。 */
  opening: Yen
  /** 期間中の借方・貸方の合計。 */
  debit: Yen
  credit: Yen
  /** 補助科目ごとの内訳。補助科目を使っていない科目では空。 */
  subs: TrialSubRow[]
}
/** 補助科目を付けずに入れた分の呼び名と、元帳の行き先で補助科目の id の代わりに使う番号（id は1から始まる）。 */
export const NO_SUB_ACCOUNT = '補助科目なし'
export const NO_SUB_ID = 0
/** 試算表の、補助科目1つの行。補助科目を付けずに入れた分は subAccountId が null。 */
export interface TrialSubRow {
  subAccountId: number | null
  name: string
  opening: Yen
  debit: Yen
  credit: Yen
  balance: Yen
}
export interface TrialBalance {
  rows: TrialBalanceRow[]
  /** 期間中の借方・貸方の合計（全科目）。 */
  totalDebit: Yen
  totalCredit: Yen
  /** 期間中の Σ借方 = Σ貸方 なら true（貸借一致）。 */
  balanced: boolean
  /** 開始残高の借方合計 − 貸方合計。0 でなければ開始残高の入力が揃っていない。 */
  openingDifference: Yen
}

/** 損益計算書・貸借対照表の区分の中の1行。 */
export interface SectionRow extends Omit<AccountBalanceRow, 'totalDebit' | 'totalCredit'> {
  /** 区分の合計に加わる額。差し引く科目（contra）は負になる。 */
  amount: Yen
}
/** 貸借対照表の1行。 */
export interface BsRow extends SectionRow {
  /** 期首の額（符号は amount と同じ決まり）。 */
  opening: Yen
}
export interface PlSectionView {
  section: string
  rows: SectionRow[]
  total: Yen
}
export interface ProfitAndLoss {
  sales: PlSectionView
  costOfSales: PlSectionView
  expenses: PlSectionView
  /** その他（繰戻額等＝貸倒引当金戻入。所得に加算する収益側）。 */
  otherIncome: PlSectionView
  /** 売上総利益 = 売上 − 売上原価。 */
  grossProfit: Yen
  /** 当期所得（控除前所得金額㊸）= 売上総利益 − 経費 + 繰戻額等。 */
  netIncome: Yen
}

export interface BsSectionView {
  section: string
  rows: BsRow[]
  total: Yen
  /** 期首の合計。 */
  opening: Yen
}
export interface BalanceSheet {
  assets: BsSectionView[]
  liabilities: BsSectionView[]
  equity: BsSectionView[]
  totalAssets: Yen
  totalLiabilities: Yen
  /** 資本の部合計（控除前所得金額を含む）。 */
  totalEquity: Yen
  /** 連結: 損益計算書の当期所得（資本の部に算入・§1 末尾）。 */
  netIncome: Yen
  /** 借方計 = 貸方計 なら true。 */
  balanced: boolean
}

export interface TrendRow {
  accountId: number
  accountName: string
  reportType: ReportType
  section: string
  /** 区分の合計から差し引く科目。 */
  contra: boolean
  /** 期首の残高（損益の科目は0）。 */
  opening: Yen
  /**
   * 損益の科目は月ごとの発生額、貸借の科目は月末の残高。長さ = months.length。
   * opening・monthly・total とも、区分の合計から差し引く科目は負。
   */
  monthly: Yen[]
  /** 損益の科目は1年の合計、貸借の科目は期末の残高。 */
  total: Yen
}
export interface MonthlyTrend {
  /** 会計年度の月（YYYY-MM、期首→期末）。 */
  months: string[]
  rows: TrendRow[]
  /** 確定済みの仕訳がある最後の月。1件も無ければ null。 */
  lastMonth: string | null
  /** 期末の家事按分の仕訳で、最後の月の経費から除いた額。入れていなければ 0。 */
  household: Yen
}

export interface LedgerRow {
  entryId: number
  /** 伝票番号。付けていなければ、仕訳帳の No. は entryId。 */
  slipNo: string | null
  entryDate: string
  description: string | null
  /** この行の補助科目。 */
  subAccountName: string | null
  /** 相手科目（この行と反対側の科目。複数なら「諸口」）。 */
  counterAccount: string
  /** 相手科目の補助科目。1つに決まるときだけ。 */
  counterSubAccount: string | null
  counterpartyName: string | null
  /** 税区分の名前。 */
  taxCategoryLabel: string | null
  debit: Yen
  credit: Yen
  /** その行までの normal_balance 方向の累積残高。 */
  balance: Yen
}
export interface GeneralLedger {
  accountId: number
  accountName: string
  normalBalance: Side
  openingBalance: Yen
  /** 開始残高のある補助科目の名前。補助科目を付けずに入れた分は null。 */
  openingSubs: (string | null)[]
  rows: LedgerRow[]
  closingBalance: Yen
}
export interface SubLedger {
  /** null は、補助科目を付けずに入れた分。 */
  subAccountId: number | null
  subAccountName: string
  accountId: number
  accountName: string
  normalBalance: Side
  openingBalance: Yen
  rows: LedgerRow[]
  closingBalance: Yen
}

export interface TaxSalesRow {
  taxCategoryId: number
  code: string
  label: string
  rate: number | null
  simplifiedCategory: string | null
  /** none / return（返還等対価）/ bad_debt（貸倒れ）。 */
  adjustment: string
  grossAmount: Yen // 税込
  netAmount: Yen // 税抜（= 税込 − 税額）
  taxAmount: Yen // 消費税額
  count: number
}
/** 税率別の課税売上（税抜・通常売上のみ）。 */
export interface TaxSalesBase {
  rate: number
  net: Yen
  tax: Yen
}
export interface TaxSalesSummary {
  rows: TaxSalesRow[]
  baseByRate: TaxSalesBase[]
  totalGross: Yen
  totalNet: Yen
  totalTax: Yen
}

export interface TaxExcludedPlRow {
  accountId: number
  accountName: string
  section: string
  /** 差し引く科目（売上値引など）は負。 */
  gross: Yen
  tax: Yen
  net: Yen
}
export interface TaxExcludedPlSection {
  section: string
  rows: TaxExcludedPlRow[]
  gross: Yen
  tax: Yen
  net: Yen
}
export interface TaxExcludedProfitAndLoss {
  /** business_settings.accounting_method（既定 tax_included）。本表は税込記帳から内税を控除した本体表示。 */
  accountingMethod: string
  sales: TaxExcludedPlSection
  costOfSales: TaxExcludedPlSection
  expenses: TaxExcludedPlSection
  otherIncome: TaxExcludedPlSection
  /** 税抜（本体）ベース。 */
  grossProfitNet: Yen
  netIncomeNet: Yen
  /** 税込ベース（参考・既存 profitAndLoss と一致）。 */
  grossProfitGross: Yen
  netIncomeGross: Yen
}

export interface DepartmentColumn {
  departmentId: number | null
  departmentName: string
}
export interface DepartmentMatrixRow {
  accountId: number
  accountName: string
  reportType: ReportType
  section: string
  /** 区分の合計から差し引く科目。 */
  contra: boolean
  /** 差し引く科目（減価償却累計額・売上値引など）は負。 */
  byDept: Yen[]
  total: Yen
}
export interface DepartmentTrialBalance {
  departments: DepartmentColumn[]
  rows: DepartmentMatrixRow[]
  /** 各部門列の借方合計・貸方合計（発生高）。 */
  totalsByDept: { totalDebit: Yen; totalCredit: Yen }[]
  totalDebit: Yen
  totalCredit: Yen
  balanced: boolean
}
export interface DepartmentPlSection {
  section: string
  rows: DepartmentMatrixRow[]
  /** 各部門列の section 小計。 */
  totalByDept: Yen[]
  total: Yen
}
export interface DepartmentProfitAndLoss {
  departments: DepartmentColumn[]
  sales: DepartmentPlSection
  costOfSales: DepartmentPlSection
  expenses: DepartmentPlSection
  otherIncome: DepartmentPlSection
  /** 売上総利益 = 売上 − 売上原価（部門別）。 */
  grossProfitByDept: Yen[]
  grossProfit: Yen
  /** 当期所得（控除前所得金額）= 売上総利益 − 経費 + 繰戻額等（部門別）。 */
  netIncomeByDept: Yen[]
  netIncome: Yen
}

export interface CompareCell {
  current: Yen
  prior: Yen
  /** 増減 = 当期 − 前期。 */
  delta: Yen
  /** 増減率(%) = 増減 ÷ 前期 ×100（小数1桁）。率で比べられないとき（前期が0以下・1000%以上）は null（'—' 表示）。 */
  deltaPct: number | null
}
/** 1科目の比較行（当期/前期いずれかに存在すれば現れる。欠けた側は0、差し引く科目は負）。 */
export interface ComparativeRow extends CompareCell {
  accountId: number
  accountName: string
  section: string
  /** 区分の合計から差し引く科目。 */
  contra: boolean
}
/** 比べる試算表の、補助科目1つの行。 */
export interface ComparativeSubRow
  extends CompareCell, Pick<TrialSubRow, 'subAccountId' | 'name'> {}
export interface ComparativeTrialRow extends ComparativeRow {
  /** 補助科目ごとの内訳。どちらの年も補助科目を使っていない科目では空。 */
  subs: ComparativeSubRow[]
}
export interface ComparativeTrialBalance {
  /** 比較対象（前期）が存在するか。false なら前期列は全て0。 */
  hasPrior: boolean
  rows: ComparativeTrialRow[]
  totalDebit: CompareCell
  totalCredit: CompareCell
}
export interface ComparativePlSection {
  section: string
  rows: ComparativeRow[]
  total: CompareCell
}
export interface ComparativeProfitAndLoss {
  hasPrior: boolean
  sales: ComparativePlSection
  costOfSales: ComparativePlSection
  expenses: ComparativePlSection
  /** その他（繰戻額等＝貸倒引当金戻入。当期所得の構成要素）。 */
  otherIncome: ComparativePlSection
  grossProfit: CompareCell
  netIncome: CompareCell
}
export interface ComparativeBsSection {
  section: string
  rows: ComparativeRow[]
  total: CompareCell
}
export interface ComparativeBalanceSheet {
  hasPrior: boolean
  assets: ComparativeBsSection[]
  liabilities: ComparativeBsSection[]
  equity: ComparativeBsSection[]
  totalAssets: CompareCell
  totalLiabilities: CompareCell
  totalEquity: CompareCell
  netIncome: CompareCell
}
