/**
 * 決算整理（開始残高・元入金振替・年度繰越）の wire 型。server が実装の正（issue #236）。
 */
import type { AssetPostingState } from './assets.js'
import type { InvoiceGap } from './documents.js'
import type { Yen } from '../money.js'
import type { HomeFiling } from './home.js'

export interface OpeningBalanceView {
  id: number
  accountId: number
  accountName: string
  subAccountId: number | null
  subAccountName: string | null
  section: string
  /** debit / credit（DB text 列由来のため string）。 */
  side: string
  amount: number
}

/** 貸借対照表の三部（資産の部/負債の部/資本の部）。グリッドの見出し用。 */
export type BsPart = '資産の部' | '負債の部' | '資本の部'

export interface BsAccountView {
  id: number
  name: string
  section: string
  part: BsPart
  /** debit / credit（DB text 列由来のため string）。 */
  normalBalance: string
  sortOrder: number
}

/** BS 科目配下の補助科目（開始残高グリッドが各科目の下に並べる）。 */
export interface BsSubAccountView {
  id: number
  accountId: number
  name: string
  sortOrder: number
  /** 明細を取り込む口座・カード。 */
  linked: boolean
}

/** 開始残高をいくら動かすか。delta は借方を正とする。 */
export interface OpeningShift {
  accountId: number
  /** null は、補助科目に分けていない分。 */
  subAccountId: number | null
  delta: number
}

/** 開始残高の貸借合計と一致判定（data-model §2.7・サーバで集計）。 */
export interface OpeningBalanceTotals {
  totalDebit: number
  totalCredit: number
  /** 借方合計 − 貸方合計。0 で一致。 */
  difference: number
  balanced: boolean
}

/** GET /opening-balances（開始残高グリッドの一括応答）。 */
export interface OpeningBalancesResponse {
  balances: OpeningBalanceView[]
  accounts: BsAccountView[]
  subAccounts: BsSubAccountView[]
  totals: OpeningBalanceTotals
  /** 前年度の残高から自動で作っている間は true（手では変えられない）。 */
  provisional: boolean
}

export interface CapitalTransferPreview {
  fiscalYearId: number
  /** 前期末元入金（元入金の期末残高）。 */
  priorMotoire: Yen
  /** 当期所得（控除前所得金額 ㊸ ＝ 損益計算書の当期所得）。 */
  incomeBeforeDeduction: Yen
  /** 事業主借 期末残高。 */
  ownerLoan: Yen
  /** 事業主貸 期末残高。 */
  ownerDraw: Yen
  /** 当期の元入金増減（＝ 当期所得 + 事業主借 − 事業主貸）。 */
  netChange: Yen
  /** 翌期首の元入金（＝翌期 opening_balances の元入金）。 */
  nextMotoire: Yen
}

export interface RolloverResult {
  nextFiscalYearId: number
  nextMotoire: Yen
  /** 生成した翌期 opening_balances の件数。 */
  generated: number
}

// --- 決算の仕訳 --------------------------------------------------------------

/** 期末に入れる仕訳（減価償却・家事按分・消費税の未払計上）が、いまの帳簿の計算どおりに入っているか。 */
export interface ClosingEntriesState {
  /** 入れる仕訳の数。0 なら、この年度には要らない。 */
  count: number
  /** いまの帳簿から計算した額。 */
  amount: Yen
  /** 帳簿に入っている額。まだ入れていなければ null。 */
  bookedAmount: Yen | null
  /** 計算した仕訳と、入っている仕訳が同じか（どちらも無いときも true）。 */
  upToDate: boolean
}

export interface ProrationSettingView {
  id: number
  accountId: number
  accountName: string
  subAccountId: number | null
  subAccountName: string | null
  /** 事業で使う割合（%）。支払先だけの割合があれば、そちらが勝つ。 */
  businessRatio: number
  method: string
  note: string | null
  /** この科目の支払先（額の大きい順）。 */
  payees: ProrationPayee[]
  /** この年度の経費の額（按分する前）。 */
  expenseAmount: Yen
  /** 家事分＝経費から除く額。もう除いてある分（removedAmount）を含む。 */
  householdAmount: Yen
  /** 家事分のうち、手で入れた仕訳や前の会計ソフトから移した仕訳で、もう事業主貸に移してある額。 */
  removedAmount: Yen
  /** 経費のうち、支払いを入れたときに家事分を分けてあるので、割合を掛けない額。 */
  settledAmount: Yen
}

/** 按分する科目の中の、支払先ごとの額と割合。 */
export interface ProrationPayee extends PayeeRef {
  name: string
  /** 支払いの回数。 */
  count: number
  amount: Yen
  /** この支払先だけの割合（%）。仕事だけに使うものは100。決めていなければ null（{@link onlyBusiness} なら100、ほかは科目の割合）。 */
  businessRatio: number | null
  /** 消費税・事業税のように、もともと仕事だけの支払い。 */
  onlyBusiness: boolean
  householdAmount: Yen
}

/** 支払先の見分け方。取引先が付いていれば取引先、無ければ摘要（月や番号の違いは無視する）。どちらか1つだけが入る。 */
export interface PayeeRef {
  counterpartyId: number | null
  description: string | null
}

/** GET /proration。家事按分の画面に出すもの。 */
export interface ProrationSetup {
  settings: ProrationSettingView[]
  state: ClosingEntriesState
  /** 自宅と兼ねることの多い経費で、金額があるのに割合が決まっていないもの。 */
  candidates: { accountId: number; accountName: string; amount: Yen }[]
  /** まだ1つも設定していないときに、前の年度の割合（写して使える）。 */
  prior: Pick<ProrationSettingView, 'accountName' | 'subAccountName' | 'businessRatio'>[]
}

/** POST /proration/settings。同じ科目（と補助科目）の割合は置き換える。 */
export interface UpsertProrationSetting {
  accountId: number
  subAccountId?: number | null
  businessRatio: number
  note?: string | null
}

/** PUT /proration/settings/:id/payee。支払先だけの割合。null なら科目の割合に戻す。 */
export interface SetPayeeRatio extends PayeeRef {
  businessRatio: number | null
}

export interface ProrationPostingResult {
  posted: number
  lines: {
    accountName: string
    subAccountName: string | null
    expenseAmount: Yen
    householdAmount: Yen
  }[]
  totalHousehold: Yen
}

/** 棚卸資産（商品など）の、期首と期末の額。 */
export interface StockItem {
  accountId: number
  name: string
  opening: Yen
  /** 期末の額。まだ入れていなければ null。 */
  closing: Yen | null
}

export interface StockState {
  items: StockItem[]
  /** 棚卸の仕訳を入れたあとで期首の在庫が変わっていれば、仕訳に入っている期首の額。入れ直しが要る。 */
  outdated: { bookedOpening: Yen } | null
  /** この年度の仕入高。 */
  purchases: Yen
  /** 家で使った商品を売上に入れた額（家事消費等）。 */
  ownUse: Yen
  /** この画面を使わずに、期首・期末の棚卸高の仕訳が入っている。 */
  manual: boolean
}

/** 貸倒引当金。去年の経費にした額を今年の収入に戻し、選べば今年の分を経費にする。 */
export interface AllowanceState {
  /** 年末の売掛金と受取手形。 */
  receivables: Yen
  /** 今年の経費にできる上限（年末の売掛金などの 5.5%）。青色申告でなければ 0。 */
  limit: Yen
  /** 去年の経費にした額。 */
  carried: Yen
  /** 帳簿に入っている、今年の経費にした額。選んでいなければ null。 */
  provided: Yen | null
  /** 入っている仕訳が、いまの計算と同じか。 */
  upToDate: boolean
  /** 決算の手順を使わずに、貸倒引当金の仕訳が入っている。 */
  manual: boolean
}

// --- 決算の手順 --------------------------------------------------------------

/**
 * 帳簿からは判断できず、利用者が「確かめた」と印を付ける項目。
 * ownUse は、家で使った商品が無いこと。family は、給与を払った家族と、配偶者控除・扶養控除に入れた家族が別の人だということ。
 * elsewhere は、この年分の決算と申告を、前の会計ソフトで済ませたこと。compared は、その年度の試算表を前の会計ソフトと見比べたこと。
 * noOpening は、この年に始めたので開始残高が要らないこと。
 */
export const CLOSING_CHECKS = [
  'openItems',
  'stock',
  'ownUse',
  'proration',
  'family',
  'elsewhere',
  'compared',
  'noOpening',
] as const
export type ClosingCheck = (typeof CLOSING_CHECKS)[number]

/** 明細の残高と帳簿の残高が合わない口座。 */
export interface UnbalancedAccount {
  label: string
  difference: Yen
  /** 残高がつながらない（明細が抜けている）ところの数。 */
  gaps: number
}

/** 明細が年末まで届いていない口座。 */
export interface ShortStatement {
  label: string
  /** 最後の明細の日付。 */
  lastDate: string
}

/** 9〜11月に毎月あって、12月に無い経費。 */
export interface MissingPayment {
  accountId: number
  /** 「地代家賃（山田不動産）」。 */
  name: string
  /** 11月の額。 */
  amount: Yen
}

/** 残高がふつうと逆の側に立っている（マイナスの）科目。 */
export interface OddBalance {
  accountId: number
  /** 知らせる補助科目。{@link NO_SUB_ID} は補助科目を付けていない分、null は科目の全体。 */
  subAccountId: number | null
  /** 残高（ふつうと逆の側ならマイナス）。現金は、最初にマイナスになった日の残高。 */
  balance: Yen
  title: string
  /** 考えられる原因。 */
  detail: string
}

/** 期末に残っている債権・債務。 */
export interface OpenItem {
  accountId: number
  name: string
  kind: 'receivable' | 'payable'
  balance: Yen
}

/** GET /closing/status。決算がどこまで進んだか。文言・並びは画面が決める。 */
export interface ClosingStatus {
  entries: {
    /** 確定した仕訳。 */
    confirmed: number
    /** 確認待ちの仕訳。 */
    drafts: number
    /** 仕訳になっていない取込明細。 */
    unbookedRows: number
    /** 未確定勘定に残っている額（借方がプラス）。残っていなければ null。 */
    suspense: { accountId: number; amount: Yen } | null
  }
  /** 明細の残高と比べた口座の数と、合わなかった口座。 */
  balances: { checked: number; unbalanced: UnbalancedAccount[]; short: ShortStatement[] }
  /** 年が明けても見当たらない、毎月の支払い。 */
  missingPayments: MissingPayment[]
  /** 残高がマイナスになっている科目。 */
  oddBalances: OddBalance[]
  /** 売掛金の残高が、入金待ちの請求書と合わない取引先。 */
  invoiceGaps: InvoiceGap[]
  openItems: OpenItem[]
  stock: StockState
  /** 額は必要経費になる分。skipped は、このままでは仕訳にできない資産。 */
  depreciation: AssetPostingState & {
    /** 固定資産かもしれないのに、台帳に無い購入の数。 */
    unregistered: number
    /** 帳簿の残高と台帳の合計が違う科目。端数処理の違いは数えない。 */
    differing: string[]
  }
  /** 額は経費から除く家事分。 */
  proration: ClosingEntriesState
  /** 貸倒引当金。売掛金も去年の分も無ければ null。 */
  allowance: AllowanceState | null
  /** この年分の消費税を、未払として今年の経費にする仕訳（任意）。免税などで計算しなければ null。 */
  consumptionTax: ClosingEntriesState | null
  /**
   * 開始残高。carried は前の年度の期末から決まる。none は、この年に開業したので要らない。
   */
  opening: 'entered' | 'missing' | 'carried' | 'none'
  /** 確かめたと印を付けた項目。 */
  checks: ClosingCheck[]
  /** 資産と、負債・資本の合計が一致しているか。 */
  balanced: boolean
  filing: HomeFiling
}

/** 繰越前の警告（read-only）。当期に未処理のまま残る取込明細の件数。繰越はブロックしない。 */
export interface RolloverPrecheck {
  unprocessedRaw: { pending: number; ignored: number }
}
