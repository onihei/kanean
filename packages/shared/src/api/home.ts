import type { Yen } from '../money.js'
import type { OddBalance, UnbalancedAccount } from './closing.js'
import type { FiledDifference } from './filing.js'
import type { CompareCell } from './reports.js'

/**
 * ホームに出す事実（GET /home）。文言・並び・色は画面が決める。
 * todo と receivables は「いま」のことなので、選んでいる年度によらない。result と accounts は選んだ年度の額。
 */
export interface HomeSummary {
  /** サーバーの今日（YYYY-MM-DD）。 */
  today: string
  todo: HomeTodo
  setup: HomeSetup
  /** 選んだ年度の売上・経費・所得（損益計算書と同じ額）と、前の年との比較。 */
  result: HomeResult
  /** 現金・預金とカードの残高（その年度に動きがあるものだけ）。 */
  accounts: HomeAccount[]
  /** 入金を待っている請求書（支払期限の早い順。期限の無いものは最後）。 */
  receivables: HomeReceivable[]
}

export interface HomeResult {
  /** 前の年の何と比べるか。年の途中なら同じ日まで、終わった年なら1年分。前の年の帳簿が無ければ null。 */
  comparedWith: 'same_day' | 'year' | null
  sales: CompareCell
  costOfSales: CompareCell
  expenses: CompareCell
  income: CompareCell
}

export interface HomeTodo {
  /** 確認待ちの仕訳（開いている年度すべて）。 */
  drafts: number
  /** 仕訳になっていない取込明細がある年度と、その件数。 */
  unbookedRows: { year: number; count: number }[]
  /** 明細の残高と帳簿の残高が合わない口座。翌年度へ持ち越したものは、始まった年度だけを出す。 */
  unbalanced: (UnbalancedAccount & { year: number })[]
  /** 残高がマイナスになっている科目。持ち越しは unbalanced と同じ。 */
  oddBalances: (OddBalance & { year: number })[]
  /** 科目を決めていない額（未確定勘定）が残っている年度。持ち越しは unbalanced と同じ。 */
  suspense: { year: number; accountId: number; amount: Yen }[]
  /** しばらく取り込んでいない口座・カード。lastImportedOn は最後に取り込んだ日。 */
  staleImports: { subAccountId: number; name: string; lastImportedOn: string }[]
  /** 決算と申告の時期に入った年分（12月から、その年度を締めるまで）。 */
  filings: HomeFiling[]
  /** 前の会計ソフトで申告を済ませた年度のうち、まだ締めていないもの。 */
  handovers: number[]
  /** 今日を含む会計年度が無いときに、次に始める年度。 */
  nextYear: number | null
}

export interface HomeFiling {
  year: number
  /** もう締めた年度。 */
  closed: boolean
  incomeTax: FilingDue
  /** 免税事業者なら null。 */
  consumption: FilingDue | null
}

export interface FilingDue {
  /** 申告と納付の期限（YYYY-MM-DD）。 */
  due: string
  /** 提出の記録があるか。 */
  filed: boolean
  /** 提出した後に帳簿を直して、税額が変わっているとき。 */
  difference: FiledDifference | null
  /** 締めた年度の、まだ出していない申告で納める額（戻るときは負）。計算できなければ null。 */
  amount?: Yen | null
}

/** 帳簿をつけ始める前に済ませる設定が、終わっているか。 */
export interface HomeSetup {
  business: boolean
  /** いちばん古い年度に、開始残高を入れたか（その年に始めたので要らないか）。あとの年度の分は、前の年度から自動で決まる。 */
  opening: boolean
  service: boolean
  /** 仕訳を付け始めているか。試しに入れた数件では、まだとみる。 */
  entries: boolean
}

export interface HomeAccount {
  accountId: number
  subAccountId: number | null
  name: string
  kind: 'cash' | 'card'
  /** cash は残高、card は未払いの額。 */
  balance: Yen
}

export interface HomeReceivable {
  documentId: number
  docNo: string | null
  counterpartyName: string | null
  dueDate: string | null
  /** 入金される額（総額−源泉所得税）。 */
  amount: Yen
}
