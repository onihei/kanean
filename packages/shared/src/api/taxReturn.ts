/**
 * 税・申告の wire 型（納税予測・消費税申告・青色申告特別控除・確定申告・青色決算書様式）。
 * server が実装の正、web/mcp は読者（issue #236）。
 *
 * 消費税の税率・事業区分は core（TaxRate / SimplifiedCategory）と同値のリテラル並びで持つ
 * （shared は core に依存できない: core → shared の依存方向）。
 */
import type { Yen } from '../money.js'
import type { AssetKind, DisposalKind } from './assets.js'

// --- 納税予測（GET /tax-forecast） ------------------------------------------

/** 納税予測の1シナリオ。すべて円整数。 */
export interface TaxForecastScenario {
  /** 年換算後の事業所得（青色申告特別控除後・㊺相当）。 */
  businessIncome: Yen
  /** 課税される所得金額（所得控除適用後・千円未満切捨て）。 */
  taxableIncome: Yen
  /** 所得税及び復興特別所得税の額（源泉・予定納税の控除前＝年間の税負担額）。 */
  incomeTax: Yen
  /** 住民税概算（所得割10%＋均等割5,000円）。 */
  residentTax: Yen
  /** 個人事業税概算（事業主控除290万円・5%。課税標準は青色控除前㊸）。 */
  businessTax: Yen
  /** 消費税（簡易課税。年換算した課税売上の税抜額ベース）。 */
  consumptionTax: Yen
  /** 年間税負担合計（incomeTax＋residentTax＋businessTax＋consumptionTax）。 */
  totalTax: Yen
  /** ふるさと納税の上限の目安（自己負担 2,000円で済む寄附額・千円未満切捨て）。 */
  donationLimit: Yen
}

export interface TaxForecastWhatIf extends TaxForecastScenario {
  /** 適用した追加経費（年額）。 */
  extraExpense: Yen
  /** 適用した追加所得控除（年額）。 */
  extraDeduction: Yen
  /** 税負担差 = whatIf.totalTax − projected.totalTax（負＝節税）。 */
  delta: Yen
}

/** 申告のときに納める額と、その期限。 */
export interface AtFiling {
  amount: Yen
  due: string
  filed: boolean
}

export interface TaxForecast {
  fiscalYearId: number
  /** 年のはじめ（途中で開業した年は、開業した月）から now までの月数（当月を含む）と、12月までの月数。 */
  elapsedMonths: number
  months: number
  /** 確定した仕訳のある最後の月。1件も無ければ null。いまの月より前なら、見込みは少なめに出ている。 */
  lastMonth: number | null
  /** 期中実績（confirmed 仕訳ベース・年換算前）。 */
  actual: {
    /** 事業所得㊺（青色申告特別控除後）。 */
    businessIncome: Yen
    /** 売上（収入金額・税込）。 */
    sales: Yen
  }
  /** 年換算ベースの予測（what-if 適用前の基準）。 */
  projected: TaxForecastScenario
  /** extraExpense / extraDeduction 指定時のみ。 */
  whatIf?: TaxForecastWhatIf
  /** 申告の前に納まる額（源泉徴収される所得税・予定納税・消費税の中間納付）。 */
  prepaid: Yen
  /** 申告のときに納める額（すでに納めた分を引いたあと。マイナスは戻る額）と、その期限（YYYY-MM-DD）、申告を済ませたか。 */
  atFiling: { incomeTax: AtFiling; consumption: AtFiling }
  /** この見込みどおりなら、翌年の7月と11月に1回ずつ納める予定納税の額。要らなければ 0。 */
  nextYearPrepayment: Yen
  /** まだ帳簿に入れていないが、見込みに入れている決算の仕訳。 */
  assumed: ('depreciation' | 'proration')[]
  /** 消費税を見込みに入れていない理由（入れているときは null）。税額の横に書く短い文。 */
  consumptionNote: string | null
  /** 参考値・税理士確認前の免責（UI 必須表示）。 */
  disclaimer: string
}

// --- 年度の申告のしかた --------------------------------------------------------

/** その年分の申告のしかた。年ごとに決まるので年度が持ち、締めた年度のものは変えられない。 */
export interface TaxProfile {
  filingType: 'blue' | 'white'
  /** 期限内に e-Tax で提出する（青色申告特別控除の要件）。 */
  blueDeductionETax: boolean
  /** 優良な電子帳簿の要件を満たす・届出済み（青色申告特別控除の要件）。 */
  blueQualifiedBooks: boolean
  taxMethod: 'simplified' | 'general' | 'exempt'
  /** 簡易課税の既定の事業区分。未設定は null。 */
  taxBusinessCategory: BusinessCategory | null
  /** 年の途中で課税事業者になった日（インボイスの登録を受けた日など）。1年を通して同じなら null。 */
  taxableFrom: string | null
}

export type TaxProfilePatch = Partial<TaxProfile>

/** 会社などから受け取った給与（源泉徴収票1枚）。 */
export interface Salary {
  /** 支払者の名前。 */
  payer: string
  /** 支払者の所在地。 */
  payerAddress: string | null
  /** 支払金額。 */
  revenue: Yen
  /** 源泉徴収税額。 */
  withholding: Yen
  /** 社会保険料等の金額。 */
  socialInsurance: Yen
  /** 勤務先で年末調整が済んでいる。 */
  adjusted: boolean
}

/** 給与の合計（源泉徴収票をすべて足したもの）。 */
export interface SalaryTotal {
  slips: Salary[]
  revenue: Yen
  /** 給与所得控除を引いた後の所得。 */
  income: Yen
  withholding: Yen
  socialInsurance: Yen
}

/** 前の年に出た赤字を、今年の所得から引いた結果（青色申告の純損失の繰越控除）。 */
export interface CarriedLosses {
  /** 3年前から前の年まで、古い順。 */
  years: CarriedLossYear[]
  /** 今年の所得から引いた額。 */
  used: Yen
  /** 翌年へ繰り越す赤字の合計（今年の赤字を含む）。 */
  next: Yen
  /** 申告書に第四表（損失申告用）を付ける年か。 */
  lossForm: boolean
}

export interface CarriedLossYear {
  /** 赤字が出た年。 */
  year: number
  /** 今年まで繰り越されてきた額。 */
  amount: Yen
  /** 今年の所得から引いた額。 */
  used: Yen
  /** 引ききれなかった額。3年前のものは、ここで引けなくなる。 */
  left: Yen
  /** 額の出どころ。input=入力 / book=この帳簿の年度から計算 / null=その年の帳簿が無く、入力も無い。 */
  source: 'input' | 'book' | null
  /** 帳簿から計算した額（入力をやめたら、この額に戻る）。 */
  booked: Yen
}

// --- 消費税申告書 -------------------------------------------------------------

/** 簡易課税の事業区分（第1種〜第6種）。 */
export type BusinessCategory = 1 | 2 | 3 | 4 | 5 | 6

/** 税率別の金額と合計（付表の Y 欄＝飲食料品・A 欄＝軽減税率・B 欄＝標準税率・C 欄＝合計）。 */
export interface ByTaxRate {
  /** 飲食料品 1%（国税 0.78%。令和9年4月〜令和11年3月）適用分。 */
  food: Yen
  /** 軽減税率 8%（国税 6.24%）適用分。 */
  reduced: Yen
  /** 標準税率 10%（国税 7.8%）適用分。 */
  standard: Yen
  total: Yen
}

/** 控除対象仕入税額の求め方。simplified=みなし仕入率 / special20=2割特例 / special30=3割特例。 */
export type ConsumptionMethod = 'simplified' | 'special20' | 'special30'

/** 事業区分別の課税売上高（付表5-3 Ⅲ）。 */
export interface ConsumptionCategoryRow {
  category: BusinessCategory
  /** 課税売上高（税抜・返還等を差し引いた後）。⑦〜⑫ */
  sales: ByTaxRate
  /** 売上に係る消費税額（返還等を差し引いた後）。⑭〜⑲ */
  salesTax: ByTaxRate
  /** 売上割合（%・小数1桁で切捨て）。 */
  sharePercent: number
}

/** 控除対象仕入税額の計算式区分（付表5-3 ⑤・⑳〜㊱、付表6 ⑦）と、その計算結果。 */
export interface ConsumptionCreditOption {
  /**
   * only=1種類の事業だけ / principle=原則 / one75=1種類で75%以上 / two75=2種類で75%以上 /
   * special=2割特例・3割特例
   */
  kind: 'only' | 'principle' | 'one75' | 'two75' | 'special'
  /** 様式の欄番号（⑤・⑳〜㊱・付表6は⑦）。 */
  box: string
  /** 計算に使う事業区分（one75 は1つ・two75 は2つ）。 */
  categories: BusinessCategory[]
  credit: ByTaxRate
}

/** 消費税及び地方消費税の税額計算（第一表・付表4-3・付表5-3・付表6 の各欄）。 */
export interface ConsumptionTaxCalc {
  method: ConsumptionMethod
  /** 課税資産の譲渡等の対価の額（税抜・円未満切捨て）。付表4-3 ①-1 */
  taxableSales: ByTaxRate
  /** 課税標準額（千円未満切捨て）。第一表① */
  taxBase: ByTaxRate
  /** 消費税額。② */
  salesTax: ByTaxRate
  /** 貸倒回収に係る消費税額。③ */
  recoveredTax: ByTaxRate
  /** 控除対象仕入税額（特例のときは特別控除税額）。④ */
  purchaseCredit: ByTaxRate
  /** 返還等対価に係る税額。⑤ */
  returnTax: ByTaxRate
  /** 貸倒れに係る税額。⑥ */
  badDebtTax: ByTaxRate
  /** 控除税額小計。⑦ */
  creditTotal: ByTaxRate
  /** 控除対象仕入税額の計算の基礎となる消費税額（②＋③−⑤）。 */
  creditBase: ByTaxRate
  /** 控除不足還付税額。⑧⑰ */
  nationalRefund: Yen
  /** 差引税額（百円未満切捨て）。⑨⑱ */
  nationalTax: Yen
  /** 地方消費税の譲渡割額の還付額。⑲ */
  localRefund: Yen
  /** 地方消費税の譲渡割額の納税額（百円未満切捨て）。⑳ */
  localTax: Yen
  /** 中間納付税額⑩・中間納付譲渡割額㉑。 */
  interim: { national: Yen; local: Yen }
  /** 納付税額⑪・中間納付還付税額⑫。 */
  nationalPayable: Yen
  nationalInterimRefund: Yen
  /** 納付譲渡割額㉒・中間納付還付譲渡割額㉓。 */
  localPayable: Yen
  localInterimRefund: Yen
  /** 消費税及び地方消費税の合計税額（マイナスは還付）。㉖ */
  payable: Yen
  /** この課税期間の課税売上高（税抜・返還等を差し引いた後）。⑮ */
  periodSales: Yen
  /** 売上のある事業区分（番号順）。 */
  categories: ConsumptionCategoryRow[]
  /** 選べる計算式区分（控除額の大きい順）。先頭を適用している。 */
  creditOptions: ConsumptionCreditOption[]
}

/** 消費税の申告で、帳簿から分からない年ごとの入力。 */
export interface ConsumptionInputsView {
  /** 2割特例・3割特例を適用する（使える年分だけ有効）。 */
  specialRelief: boolean
  /** 基準期間（前々年）の課税売上高。未入力は null（帳簿に前々年があれば、その値を使う）。 */
  basePeriodSales: Yen | null
  /** 中間納付税額（国税）。 */
  interimNational: Yen
  /** 中間納付譲渡割額（地方）。 */
  interimLocal: Yen
}

export type ConsumptionInputsPatch = Partial<ConsumptionInputsView>

export interface ConsumptionTaxReturn {
  /** 年分（西暦）。 */
  year: number
  taxMethod: TaxProfile['taxMethod']
  /** 年の途中で課税事業者になった日。売上はこの日からの分だけを数えている。1年を通して同じなら null。 */
  taxableFrom: string | null
  /** 税額計算。計算できない税方式（免税・特例を使わない一般課税）では null。 */
  calc: ConsumptionTaxCalc | null
  /** 計算できない理由・計算の前提。 */
  note: string | null
  /** 設定の方式を、この年分には使えないと分かる理由（基準期間の売上が上限を超えた・登録していて免税）。無ければ null。 */
  methodProblem: string | null
  /** 既定の事業区分（税区分で事業区分を指定していない売上に使う）。 */
  businessCategory: BusinessCategory
  /** 事業区分が設定されているか（false のときは第5種で計算している）。 */
  businessCategorySet: boolean
  /** その年分で使える特例。ない年分は null。 */
  specialRelief: {
    /** 納付する割合（%）。2割特例=20・3割特例=30。 */
    rate: 20 | 30
    applied: boolean
    /** 基準期間の課税売上高が1,000万円以下か。金額が分からなければ null。 */
    withinSalesLimit: boolean | null
  } | null
  /** もう一方の方法で計算したときの合計税額（簡易課税と特例を比べる）。比べられなければ null。 */
  alternative: { method: ConsumptionMethod; payable: Yen } | null
  /**
   * 基準期間（前々年）の課税売上高。source: input=入力 / book=この帳簿の前々年。
   * untaxed は、免税だったので税抜きにせずに数えた期間（all=1年 / part=年の途中まで）。
   */
  basePeriod: {
    year: number
    sales: Yen | null
    source: 'input' | 'book' | null
    untaxed: 'all' | 'part' | null
  }
  /** 翌年の中間申告の回数（0・1・3・11）。 */
  nextYearInterimCount: 0 | 1 | 3 | 11
  inputs: ConsumptionInputsView
}

// --- 青色申告特別控除㊹・所得金額㊺ ------------------------------------------

/** 白色申告の事業専従者（6か月を超えて、専ら事業に従事した15歳以上の家族）。 */
export interface FamilyWorkers {
  spouse: boolean
  /** 配偶者のほかの人数。 */
  others: number
}

export interface BlueReturnSummary {
  /** ㊸ 控除前所得金額。 */
  incomeBeforeDeduction: Yen
  /** 控除限度額（年分と要件で 75/65/55/10万・白色は 0）。 */
  deductionLimit: Yen
  /** ㊹ 青色申告特別控除額。 */
  deduction: Yen
  /** 白色申告の事業専従者（青色申告では使わない）と、その控除額。 */
  familyWorkers: FamilyWorkers
  familyDeduction: Yen
  /** ㊺ 所得金額（→ 確定申告書 事業所得）。 */
  income: Yen
  /** 申告区分（blue / white）。 */
  filingType: 'blue' | 'white'
  /** 期限内に e-Tax で提出する設定か。 */
  eTax: boolean
  /** 優良な電子帳簿の要件を満たす設定か。 */
  qualifiedBooks: boolean
  /** 判定根拠（表示用）。 */
  basis: string
  /** 要件を足すと控除額が増える場合の案内（増えなければ null）。 */
  upgrade: { limit: Yen; condition: string } | null
  /** e-Tax を使わず、紙で出したときの控除限度額。 */
  paperLimit: Yen
}

// --- 確定申告書 第一表・第二表（所得税） -------------------------------------

/**
 * 第一表の所得控除欄（印字順）。
 * `basic` は合計所得金額から自動で決まり、入力できない。`other` だけは様式に欄が無い
 * （欄別に分ける前に保存された「その他の所得控除」の受け皿）。
 */
export type DeductionKey =
  | 'socialInsurance'
  | 'smallBusinessMutualAid'
  | 'lifeInsurance'
  | 'earthquakeInsurance'
  | 'widowSingleParent'
  | 'studentDisability'
  | 'spouse'
  | 'dependents'
  | 'specificRelatives'
  | 'basic'
  | 'casualtyLoss'
  | 'medical'
  | 'donation'
  | 'other'

/** 控除額を直接入力できる欄（基礎控除以外）。 */
export type ManualDeductionKey = Exclude<DeductionKey, 'basic'>

/** 所得控除の1欄。金額と、その金額がどこから来たか。 */
export interface DeductionBox {
  key: DeductionKey
  /** 第一表の欄番号（⑬ など）。様式に欄が無ければ null。 */
  box: string | null
  label: string
  amount: Yen
  /** auto=所得から自動 / worksheet=計算欄から計算 / manual=控除額を直接入力 / book=入力が無いので帳簿の支払いから。 */
  source: 'auto' | 'worksheet' | 'manual' | 'book'
  /** 利用者に知らせたい判定（所得制限で 0 円になった等）。無ければ null。 */
  note: string | null
}

/**
 * 控除額の計算欄。項目があればその欄の控除額はここから計算し、直接入力した金額より優先する。
 * 所得で変わる控除（医療費・寄附金・配偶者など）は、帳簿の所得が動くたびに計算し直される。
 */
export interface DeductionWorksheet {
  /** 生命保険料（支払額）。新=平成24年以後の契約 / 旧=平成23年以前の契約。 */
  lifeInsurance?: {
    newGeneral: number
    oldGeneral: number
    newPension: number
    oldPension: number
    medicalCare: number
    /** 23歳未満の扶養親族がいる（令和8・9年分は新・一般の上限が6万円になる）。 */
    hasChildUnder23: boolean
  }
  /** 地震保険料・旧長期損害保険料（支払額）。 */
  earthquakeInsurance?: { earthquake: number; oldLongTerm: number }
  /** ひとり親・寡婦。 */
  widowSingleParent?: { status: 'single_parent' | 'widow' }
  /** 勤労学生と障害者（人数。本人・配偶者・扶養親族を合わせる）。 */
  studentDisability?: {
    student: boolean
    general: number
    special: number
    cohabitingSpecial: number
  }
  /** 配偶者の合計所得金額と、70歳以上か。 */
  spouse?: { income: number; elderly: boolean }
  /** 扶養親族の人数（16歳以上）。 */
  dependents?: {
    general: number
    specific: number
    elderlyCohabiting: number
    elderlyOther: number
  }
  /** 特定親族（19〜22歳）それぞれの合計所得金額。 */
  specificRelatives?: { incomes: number[] }
  /** 医療費。selfMedication=true はセルフメディケーション税制（選択適用）。 */
  medical?: { paid: number; reimbursed: number; selfMedication: boolean }
  /** 寄附金。都道府県・市区町村への寄附（ふるさと納税）は、住民税の欄にも書く。 */
  donation?: { furusato: number; other: number }
  /** 雑損（損害額・保険金などの補塡・うち災害関連支出）。 */
  casualtyLoss?: { loss: number; reimbursed: number; disasterRelated: number }
}

/** 払った額がそのまま申告の額になる項目。入力が無ければ、帳簿の支払い（{@link PersonalPayment}）の合計を使う。 */
export type BookedInputKey = 'socialInsurance' | 'smallBusinessMutualAid' | 'estimatedPrepaid'

/**
 * 直接入力した控除額・住宅借入金等特別控除（税額控除）・予定納税額（円）。
 * null は入力が無いこと（帳簿の支払いの合計を使っている）。
 */
export type TaxReturnInputsView = Record<
  Exclude<ManualDeductionKey, BookedInputKey> | 'housingLoanCredit',
  number
> &
  Record<BookedInputKey, number | null>

/** 確定申告書の入力の保存（POST /tax-return/income-tax/inputs）。渡した項目だけ更新する。{@link BookedInputKey} に null を渡すと帳簿の額に戻る。 */
export interface TaxReturnInputsPatch extends Partial<TaxReturnInputsView> {
  /** 計算欄。項目ごとに置き換え、null を渡した項目は計算欄をやめて直接入力へ戻す。 */
  worksheet?: { [K in keyof DeductionWorksheet]?: DeductionWorksheet[K] | null }
  /** 給与の源泉徴収票。渡したものにまるごと置き換える。 */
  salaries?: Salary[]
  /** 事業と給与のほかにも所得がある。 */
  otherIncome?: boolean
  /** 前の年から繰り越した赤字（年 → 額）。null を渡した年は、帳簿から計算した額に戻る。 */
  carriedLosses?: Record<number, number | null>
  /** 白色申告の事業専従者。 */
  familyWorkers?: FamilyWorkers
  /** 決算書の「本年中における特殊事情」。空なら消す。 */
  specialNotes?: string | null
}

/**
 * 帳簿の「事業主貸」に入っている個人の支払いのうち、所得控除や予定納税に当たるもの。
 * 生命保険と寄附は、証明書の区分や寄附先が要るので、自動では控除に入れない。
 */
export interface PersonalPayment {
  box: BookedInputKey | 'lifeInsurance' | 'donation'
  /** 国民年金・小規模企業共済など。 */
  name: string
  count: number
  amount: Yen
}

/** 源泉徴収された売上の起票（POST /tax-return/withholding-sale）。 */
export interface WithholdingSaleInput {
  /** 入金日。 */
  entryDate: string
  /** 仕事を終えた日。売上はこの日に立てる。省けば入金日と同じ。 */
  saleDate?: string
  counterpartyId?: number | null
  /** 売上計上額（税込経理の税込）。 */
  gross: number
  /** 実際に差し引かれた源泉徴収税額（支払者の端数処理で1円違うことがある）。省けば税込の全額から計算する。 */
  withholding?: number
  /** 入金で差し引かれた振込手数料。 */
  fee?: number
  /** 取り込んだ入金の下書き。渡せば、新しい仕訳を作らずにこの下書きを入金として確定する。 */
  draftId?: number
  /** 入金された口座。draftId があれば要らない。 */
  depositAccountId?: number
  depositSubAccountId?: number | null
  description?: string | null
}

export interface WithholdingSaleResult {
  /** 入金の仕訳。 */
  entryId: number
  /** 仕事を終えた日に立てた売上の仕訳。入金と同じ日なら入金の仕訳に含むので null。 */
  saleEntryId: number | null
  withholding: Yen
  deposit: Yen
}

/** 入金を待っている売上で、これまでの入金と同じように源泉徴収されるはずのもの。 */
export interface ExpectedWithholding {
  /** 売上の仕訳。 */
  entryId: number
  date: string
  payerName: string
  receivable: Yen
  withholding: Yen
  /** 請求書から入れた売上（仕訳は請求書の側で変わるので、ここでは直さない）。 */
  invoiced: boolean
}

/** 額が源泉徴収の計算と合うのに、源泉所得税の補助科目に入っていない行（科目ごと）。申告で差し引かれない。 */
export interface UnmarkedWithholding {
  accountId: number
  subAccountId: number | null
  entryIds: number[]
  amount: Yen
}

export interface IncomeDetailRow {
  counterpartyId: number | null
  /** 支払者の名前。仕訳に取引先が付いていなければ null。 */
  payerName: string | null
  /** 支払者の所在地（取引先に登録が無ければ null）。 */
  payerAddress: string | null
  /** 源泉徴収された売上（税込）。 */
  revenue: Yen
  /** 源泉徴収税額。 */
  withholding: Yen
}

/**
 * 事業専従者にした家族（給与を払った、または白色申告の専従者控除を使う）と、配偶者・扶養の控除が両方ある。
 * 事業専従者は、配偶者控除や扶養控除の対象にならない。帳簿には誰に払ったかの続柄が無いので、別の人かを確かめてもらう。
 */
export interface FamilyOverlap {
  /** 入っている控除の名前（配偶者控除・扶養控除など）。 */
  deductions: string[]
  /** 別の人ではありえない（配偶者を事業専従者にしていて、配偶者の控除も入っている）。 */
  certain: boolean
  /** 別の人だと、利用者が確かめた。 */
  confirmed: boolean
}

export interface IncomeTaxReturn {
  /** 年分（西暦）。 */
  year: number
  /** この年に開業したときの、開業日。前の年からの事業なら null。 */
  openedOn: string | null
  /** 収入金額等：事業（＝売上・税込経理の税込）。 */
  businessRevenue: Yen
  /** 所得金額等：事業＝青色決算書 所得金額㊺。 */
  businessIncome: Yen
  /** 給与。源泉徴収票の入力から。 */
  salary: SalaryTotal
  /** 事業と給与のほかにも所得がある（年金・株式・不動産など）。この税額には入っていない。 */
  otherIncome: boolean
  /** 合計所得金額（事業と給与の合計。赤字ならマイナス）。 */
  totalIncome: Yen
  /** 前の年からの赤字と、翌年へ繰り越す赤字。 */
  losses: CarriedLosses
  /** 前の年からの赤字を引いた後の所得（第一表⑫）。所得控除はここから引く。 */
  incomeAfterLosses: Yen
  /** 扶養親族・配偶者控除の対象になる、親族の合計所得金額の上限（年分で変わる）。 */
  dependentIncomeLimit: number
  /** 直接入力した控除額など（計算欄を使っている欄も、最後に入力した値を保持する）。 */
  inputs: TaxReturnInputsView
  /** 帳簿にある、所得控除や予定納税に当たる支払い（金額の大きい順）。 */
  payments: PersonalPayment[]
  /** 控除額の計算欄（使っている項目だけ）。 */
  worksheet: DeductionWorksheet
  /** 第一表の所得控除欄（印字順）。合計・税額はこの金額から計算する。 */
  deductions: DeductionBox[]
  /** 同じ家族に、事業専従者と控除の両方を使っていないか確かめること。無ければ null。 */
  familyOverlap: FamilyOverlap | null
  /** 所得控除合計。 */
  totalDeductions: Yen
  /** 課税される所得金額（千円未満切捨て）。 */
  taxableIncome: Yen
  /** 課税所得に対する税額（累進税率）。 */
  baseTax: Yen
  /** 税額控除（住宅借入金等特別控除。税額を超える分は切り捨てた後の額）。 */
  taxCredit: Yen
  /** 再差引所得税額（基準所得税額）。 */
  netTax: Yen
  /** 復興特別所得税（令和9年分からは防衛特別所得税を含む。×2.1%）。 */
  surtax: Yen
  /** surtax の税目名。 */
  surtaxLabel: string
  /** 所得税及び復興特別所得税の額。 */
  taxWithSurtax: Yen
  /** 源泉徴収税額（帳簿の報酬の分と、給与の分）。 */
  withholding: Yen
  /** 還付になる年に、入金がまだの売上の源泉徴収税額。相手が納めるまで還付されない。無ければ 0。 */
  unpaidWithholding: Yen
  /** この年の入金で引かれたが、前の年までの売上の分なので、この年の申告に入れない額。 */
  priorWithholding: Yen
  /** この年の売上の分で、翌年の入金で引かれた額（withholding に入っている）。 */
  laterWithholding: Yen
  expectedWithholding: ExpectedWithholding[]
  unmarkedWithholding: UnmarkedWithholding[]
  /** 申告納税額（黒字は百円未満切捨て・赤字は負のまま）。 */
  declaredTax: Yen
  /** 予定納税額。 */
  estimatedPrepaid: Yen
  /** 第3期分の税額（申告納税額 − 予定納税額。負＝還付）。描画層はこれを参照し再計算しない。 */
  balance: Yen
  /** 納める税金。還付の場合は0。 */
  payable: Yen
  /** 還付される税金。納付の場合は0。 */
  refund: Yen
  /** 第二表 所得の内訳（支払者別 収入・源泉徴収税額）。 */
  incomeDetail: IncomeDetailRow[]
}

// --- 青色決算書 内訳ページ（form-mapping §1.3〜§1.7） ------------------------

export interface DepreciationRow {
  fixedAssetId: number
  managementNo: string | null
  name: string
  /** 資産の種類と、決算書の科目（勘定科目が決まっていなければ null）。 */
  kind: AssetKind | null
  statementItem: string | null
  /** 面積又は数量。 */
  quantityOrArea: number
  acquiredDate: string | null
  /** 事業で使い始めた日。 */
  serviceStart: string | null
  acquisitionCost: Yen
  /** 本年のはじめの未償却残高（本年使い始めた資産は、使い始めたときの残高）。 */
  openingBookValue: Yen
  depreciationMethod: string
  usefulLife: number | null
  /** ロ 償却の基礎になる金額。 */
  basis: Yen
  /** ハ 償却率又は改定償却率（様式に書く文字。率を使わない方法は空）。 */
  rateText: string
  /** ニ 本年中の償却期間（月数）。少額特例は null。 */
  months: number | null
  /** イの下段 償却保証額（定率法だけ）。 */
  guaranteeAmount: Yen | null
  /** 償却の段階。摘要に書く。 */
  stage: '改定償却' | '均等償却' | null
  /** 中古で買った資産か。 */
  used: boolean
  /** 本年中に手放したとき、その日と理由。 */
  disposal: { date: string; kind: DisposalKind } | null
  /** 摘要（措法28の2・改定償却・売却や除却の日）。 */
  note: string
  /** 本年分の普通償却費（事業＋家事の全額）。 */
  depreciationAmount: Yen
  businessUseRatio: number
  /** 本年分の必要経費算入額（事業分・損益⑱へ算入）。 */
  businessAmount: Yen
  /** 未償却残高（期末）。 */
  closingBookValue: Yen
  specialDepreciation: Yen | null
}

export interface DepreciationBreakdown {
  rows: DepreciationRow[]
  /** 必要経費算入額の合計（== 損益 ⑱）。 */
  businessAmountTotal: Yen
}

/** 給料賃金・専従者給与の内訳の1行（人ごと）。 */
export interface PersonRow {
  /** 仕訳の補助科目か取引先に入っている、人の名前。どちらも無ければ null。 */
  name: string | null
  amount: Yen
}

export interface PersonBreakdown {
  rows: PersonRow[]
  total: Yen
}

/** 利子割引料の内訳（金融機関を除く）の1行（借入先ごと）。 */
export interface InterestRow {
  name: string
  address: string | null
  /** 期末の借入残高。どの借入金か、帳簿から決められなければ null。 */
  outstanding: Yen | null
  /** 本年中の利子割引料（家事按分の前）。 */
  paid: Yen
  /** 左のうち必要経費算入額（家事按分の後）。 */
  amount: Yen
}

export interface InterestBreakdown {
  /** 金融機関のほかの借入先。 */
  rows: InterestRow[]
  /** 金融機関に払った分と、払った相手が分からない分。 */
  rest: Yen
  /** 必要経費算入額の合計（＝損益㉒）。 */
  total: Yen
}

/** 税理士・弁護士等の報酬・料金の内訳の1行（支払先ごと）。 */
export interface ProfessionalFeeRow {
  /** 取引先の名前。仕訳に取引先が無ければ null。 */
  name: string | null
  address: string | null
  /** 本年中の報酬等の金額（家事按分の前）。 */
  paid: Yen
  /** 左のうち必要経費算入額（家事按分の後）。 */
  amount: Yen
  /** 源泉徴収税額（報酬の仕訳で預り金に入れた額）。 */
  withholding: Yen
}

export interface ProfessionalFees {
  rows: ProfessionalFeeRow[]
  /** 報酬が入っている損益の行（決算書の科目）と、その額。作成コーナーでは、この額を別の行に分けて入れる。 */
  lines: { label: string; amount: Yen }[]
}

/** 地代家賃の内訳の1行（支払先ごと）。 */
export interface RentRow {
  /** 取引先 id（支払先が分からなければ null）。 */
  counterpartyId: number | null
  /** 支払先（分からなければ null）。 */
  name: string | null
  address: string | null
  /** 本年中の賃借料（家事按分の前）。 */
  paid: Yen
  /** 左のうち必要経費算入額（家事按分の後）。 */
  amount: Yen
}

export interface RentBreakdown {
  rows: RentRow[]
  /** 必要経費算入額の合計（＝損益㉓）。 */
  total: Yen
}

export interface MonthlySalesPurchaseRow {
  /** 月（1〜12）。 */
  month: number
  sales: Yen
  purchases: Yen
}

export interface MonthlySalesPurchase {
  /** 1〜12月。売上は家事消費等・雑収入を**含まない**（様式で別の行に書く）。 */
  rows: MonthlySalesPurchaseRow[]
  /** 家事消費等（年額）。 */
  homeConsumption: Yen
  /** 雑収入（年額）。 */
  miscIncome: Yen
  /** 計（12か月＋家事消費等＋雑収入＝損益①）。 */
  salesTotal: Yen
  purchasesTotal: Yen
  /** 計のうち、軽減税率対象の額。 */
  reducedSales: Yen
  reducedPurchases: Yen
}

/** 売上先・仕入先ごとの金額（決算書3ページの明細）。 */
export interface PartnerRow {
  counterpartyId: number
  name: string
  /** 所在地（取引先に登録が無ければ null）。 */
  address: string | null
  /** 適格請求書発行事業者の登録番号（T＋13桁）。 */
  invoiceRegNo: string | null
  amount: Yen
}

export interface PartnerBreakdown {
  /** 金額の大きい順（取引先の分かる分すべて）。 */
  rows: PartnerRow[]
  /** 取引先の分からない分。 */
  unassigned: Yen
  /** rows＋unassigned（売上は損益①・仕入は損益③と一致する）。 */
  total: Yen
}

/** 貸倒引当金繰入額の計算（①〜⑤）。total（⑤）が0なら様式上は空欄。 */
export interface ReserveAllowanceCalc {
  /** ① 個別評価による本年分繰入額（未モデル化・常に 0）。 */
  individual: Yen
  /** ② 年末における一括評価による貸金の合計額（期末 売掛金＋受取手形）。 */
  grossReceivables: Yen
  /** ③ 本年分繰入限度額（② × 5.5%）。 */
  limit: Yen
  /** ④ 本年分繰入額（一括評価）＝ ⑤ − ①。 */
  lumpReserve: Yen
  /** ⑤ 本年分貸倒引当金繰入額（＝損益 RESERVE_IN 実績）。 */
  total: Yen
  /** 適用した繰入率。 */
  rate: number
}

// --- 青色申告決算書（4ページ分の様式データ） ---------------------------------

/** 損益計算書の様式ボックス（欄番号 box・ラベル・金額）。 */
export interface FormBox {
  /** 内部 line_code（AOIRO.PL.*）。空欄行は AOIRO.PL.EXP_BLANK_n。 */
  code: string
  /** 表示ラベル（決算書科目名）。 */
  label: string
  /** 官製様式の欄番号（丸数字・慣用値。令和6年様式で要突合）。 */
  box: string | null
  amount: Yen
}

export interface BlueReturnStatementPl {
  sales: FormBox // ①
  openStock: FormBox // ②
  purchase: FormBox // ③
  subtotalCost: FormBox // ④ = ②+③
  closeStock: FormBox // ⑤
  costOfSales: FormBox // ⑥ = ④−⑤（差引原価）
  grossProfit: FormBox // ⑦ = ①−⑥（売上総利益）
  /** ⑧〜㉛（標準経費＋空欄行㉕〜㉚＋雑費。専従者給与・繰入額は含めない）。 */
  expenses: FormBox[]
  expenseTotal: FormBox // ㉜（経費計）
  netBeforeAdjust: FormBox // ㉝ = ⑦−㉜（差引金額）
  reserveBack: FormBox // 各種引当金等 繰戻額（貸倒引当金戻入）
  reserveIn: FormBox // 各種引当金等 繰入額（貸倒引当金繰入）
  senju: FormBox // 専従者給与
  incomeBeforeDeduction: FormBox // ㊸（青色申告特別控除前の所得金額）
  blueDeduction: FormBox // ㊹（青色申告特別控除額）
  income: FormBox // ㊺（所得金額）
}

/** 貸借対照表の様式行（固定行は label 省略・空欄行は科目名を持つ）。 */
export interface BsFormRow {
  row: number
  /** 固定行は undefined（様式に印字済）。空欄行は科目名を記入。 */
  label?: string
  opening: Yen
  closing: Yen
}

export interface BlueBalanceSheet {
  assets: BsFormRow[]
  liabilities: BsFormRow[]
  /** 青色申告特別控除前の所得金額（期末のみ・期首は空欄）。 */
  incomeBeforeDeduction: Yen
  assetTotal: { opening: Yen; closing: Yen }
  liabTotal: { opening: Yen; closing: Yen }
  /** 貸借一致（期末）。 */
  balanced: boolean
}

/** 青色申告決算書の集約（GET /tax-return/blue-statement）。 */
export interface BlueStatementReport {
  /** 事業をしていた期間。開業した年は、開業の日から。 */
  period: { from: string; to: string }
  pl: BlueReturnStatementPl
  balanceSheet: BlueBalanceSheet
  summary: BlueReturnSummary
  monthly: MonthlySalesPurchase
  salary: PersonBreakdown
  senju: PersonBreakdown
  rent: RentBreakdown
  /** 利子割引料の内訳（3ページ）。 */
  interest: InterestBreakdown
  /** 税理士・弁護士等の報酬・料金の内訳（3ページ）。 */
  professionalFees: ProfessionalFees
  /** 本年中における特殊事情（3ページ）。無ければ null。 */
  specialNotes: string | null
  /** 売上（収入）金額の明細（3ページ）。 */
  salesPartners: PartnerBreakdown
  /** 仕入金額の明細（3ページ）。 */
  purchasePartners: PartnerBreakdown
  depreciation: DepreciationBreakdown
  reserveAllowance: ReserveAllowanceCalc
}
