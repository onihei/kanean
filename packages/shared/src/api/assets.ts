/**
 * 固定資産台帳・減価償却の wire 型。server が実装の正、web は読者。
 */
import type { Yen } from '../money.js'
import type { ClosingEntriesState, OpeningShift } from './closing.js'

export const DEPRECIATION_METHODS = [
  'straight_line',
  'declining_balance',
  'old_straight_line',
  'lump_sum',
  'minor_special',
  'voluntary',
  'equal',
] as const
/** 定額法・定率法・旧定額法・一括償却（3年均等）・少額特例（その年に全額）・任意償却（開業費など、好きな額）・均等償却（礼金・権利金など、期間で月割り）。 */
export type DepreciationMethod = (typeof DEPRECIATION_METHODS)[number]

/** 旧定率法は計算しないが、前に登録した資産に残っていることがある。 */
export const DEPRECIATION_METHOD_LABELS: Readonly<Record<string, string>> = {
  straight_line: '定額法',
  declining_balance: '定率法',
  old_straight_line: '旧定額法',
  old_declining_balance: '旧定率法',
  lump_sum: '一括償却',
  minor_special: '少額特例',
  voluntary: '任意償却',
  equal: '均等償却',
}

/** 償却のきまりが分かれる、資産の種類。設備・備品など / 建物とその設備 / 無形固定資産 / 開業費などの繰延資産 / 礼金・権利金など（期間の決まった繰延資産）。 */
export type AssetKind = 'equipment' | 'building' | 'intangible' | 'deferred' | 'prepaid'

/** 値が減らない資産と、償却を溜める科目。台帳には入れない。 */
const NOT_DEPRECIABLE = ['土地', '電話加入権', '借地権', '減価償却累計額']
/** 定額法でしか償却できない、建物とその設備。 */
const BUILDINGS = ['建物', '建物附属設備', '構築物']
/** 税法の上では期間の決まった繰延資産になるもの（所得税法施行令7条1項3号）。科目の分類は繰延資産とは限らない。 */
const PREPAID = ['長期前払費用', '公共施設負担金']
const KINDS: Readonly<Record<string, AssetKind>> = {
  有形固定資産: 'equipment',
  無形固定資産: 'intangible',
  繰延資産: 'deferred',
}

/** 台帳に入れる資産の種類を、科目が載る決算書の区分と項目から決める。台帳に入れない科目は null。 */
export function assetKindOf({
  category,
  statementItem,
}: {
  category: string
  statementItem: string
}): AssetKind | null {
  if (PREPAID.includes(statementItem)) return 'prepaid'
  if (BUILDINGS.includes(statementItem)) return 'building'
  return NOT_DEPRECIABLE.includes(statementItem) ? null : (KINDS[category] ?? null)
}

/** 資産1件の、1年分の償却。 */
export interface AssetYearView {
  year: number
  /** 償却した月数。 */
  months: number
  openingBookValue: Yen
  /** 本年分の償却費（全額）。 */
  depreciationAmount: Yen
  /** 必要経費になる額（事業割合を掛けたあと）。 */
  businessAmount: Yen
  householdAmount: Yen
  closingBookValue: Yen
  /** 掛けた事業割合。 */
  businessUseRatio: number
  /** 帳簿に仕訳が入っている。 */
  booked: boolean
}

/** ある年のはじめ（使い始めた年なら使い始めた日）の未償却残高。 */
export interface AssetOpening {
  year: number
  bookValue: Yen
}

/** 除却（捨てた・壊れた）か、売却か。 */
export type DisposalKind = 'retirement' | 'sale'

export interface AssetDisposal {
  kind: DisposalKind
  date: string
  /** 売った代金と、そこから帳簿価額を引いた額。 */
  price: Yen | null
  gain: Yen | null
}

export interface FixedAssetView {
  id: number
  managementNo: string | null
  name: string
  accountId: number | null
  accountName: string | null
  kind: AssetKind
  acquisitionCost: Yen
  /** 数量。建物とその設備では面積（㎡）。 */
  quantityOrArea: number
  acquiredDate: string | null
  /** 事業で使い始めた日。null なら取得日と同じ。 */
  businessStartDate: string | null
  /** 中古で買った物の、最初に使われた年月（YYYY-MM）と、新品としての耐用年数。 */
  firstUsedMonth: string | null
  legalLife: number | null
  depreciationMethod: string
  usefulLife: number | null
  depreciationRate: number | null
  businessUseRatio: number
  /** 家で使っていた物を、事業に回した。 */
  privateUse: boolean
  /** この帳簿より前から使っている物の、引き継いだ未償却残高。 */
  opening: AssetOpening | null
  note: string | null
  purchaseEntryId: number | null
  /** その仕訳は、台帳に入れたときに一緒に作った事業主借の仕訳。台帳から消すと、一緒に消える。 */
  intake: boolean
  /** 選んだ年度の終わりまでに手放している。 */
  disposal: AssetDisposal | null
  /** 計算の条件を直せない理由。締めた年度で償却した / 手放した。 */
  lock: 'closed' | 'disposed' | null
  /** 買った仕訳が締めた年度にあれば、その年度。貸借対照表が決まっているので、額・日付・科目は直せない。 */
  closedPurchaseYear: number | null
  /** 償却を計算できる（耐用年数などがそろっている）。 */
  supported: boolean
  /** 選んだ年度の償却。償却しない年は null。 */
  current: AssetYearView | null
  /** 選んだ年度のはじめと終わりの帳簿価額。 */
  openingBookValue: Yen
  bookValue: Yen
}

export interface FixedAssetInput {
  name: string
  accountId: number | null
  acquisitionCost: number
  acquiredDate: string
  businessStartDate?: string | null
  depreciationMethod: DepreciationMethod
  usefulLife?: number | null
  /** 公示の表と違う定額法の償却率。 */
  depreciationRate?: number | null
  firstUsedMonth?: string | null
  legalLife?: number | null
  businessUseRatio?: number
  privateUse?: boolean
  opening?: AssetOpening | null
  quantityOrArea?: number
  managementNo?: string | null
  note?: string | null
}

/** 台帳に入れるきっかけになった、購入の仕訳の行。 */
export interface AssetPurchase {
  entryId: number
  lineNo: number
}

/** 登録の途中の入力。償却のしかたを決めていないか、決めたしかたが使えなくなっていれば、選べるもののうち最初のもので試算する。 */
export type AssetPreviewInput = Omit<FixedAssetInput, 'depreciationMethod'> & {
  depreciationMethod: DepreciationMethod | null
}

/** 登録するときの試算。 */
export interface AssetPreview {
  /** 試算に使った償却のしかた。 */
  method: DepreciationMethod
  /** 計算に使う耐用年数。中古は簡便法で見積もる。 */
  usefulLife: number | null
  /** 家で使っていた年数と、事業で使い始めた日の未償却残高。 */
  converted: { years: number; bookValue: Yen } | null
  methods: AssetMethodOption[]
  /** 選んでいる償却のしかたの予定。 */
  years: AssetYearView[]
}

/** 入力の途中で計算できないあいだは、足りないものを返す。 */
export type AssetPreviewResult = AssetPreview | { problem: string }

export interface AssetMethodOption {
  method: DepreciationMethod
  /** 選んだ年度の必要経費。耐用年数が決まっていなければ null。 */
  expense: Yen | null
  /** 償却が終わる年。 */
  lastYear: number | null
  /** 選べない理由。 */
  refused: string | null
}

export interface DisposalInput {
  kind: DisposalKind
  date: string
  /** 売った代金と、受け取った先の科目。 */
  price?: number | null
  accountId?: number | null
  subAccountId?: number | null
}

export interface DisposalPreview {
  /** 手放した年の償却（手放した月まで）。 */
  current: AssetYearView | null
  /** 手放したときの帳簿価額。 */
  bookValue: Yen
  gain: Yen | null
  /** 代金のうち消費税の課税売上になる額と、その区分。消費税を納めていなければ null。 */
  taxable: { amount: Yen; label: string } | null
  entries: PlannedEntry[]
}

export interface PlannedEntry {
  description: string
  lines: {
    side: 'debit' | 'credit'
    accountName: string
    subAccountName: string | null
    amount: Yen
    taxLabel: string | null
  }[]
}

/** 科目ごとの、帳簿の残高と台帳の残高。 */
export interface AssetAccountCheck {
  accountId: number
  accountName: string
  books: Yen
  register: Yen
  /** この帳簿より前の償却で、端数処理の違いから起こりうる差（1年に1円）。この範囲の差は、合っているとみなす。 */
  slack: number
  /** 年のはじめの残高。bookValue は、台帳の帳簿価額（取得価額から減価償却累計額を引いた額）。減価償却累計額の行では0。 */
  opening: { books: Yen; register: Yen; bookValue: Yen; slack: number }
}

/** 固定資産かもしれないのに、台帳に無い購入。 */
export interface AssetCandidate extends AssetPurchase {
  date: string
  description: string | null
  accountId: number
  accountName: string
  amount: Yen
  /** 固定資産の科目に入れてあるか、経費の科目に入れてあるか。 */
  kind: 'asset' | 'expense'
  /** 経費に入れてあるのに、同じ金額の資産が台帳にもある（二重の経費になっている）。 */
  registered: { id: number; name: string } | null
}

export interface AssetRegister {
  /** 対象の年分。 */
  year: number
  assets: FixedAssetView[]
  /** 償却の仕訳が、いまの台帳どおりに入っているか。 */
  posting: AssetPostingState
  /** 少額特例の年間の枠と、使った額。青色申告でなければ null。 */
  minorSpecial: { used: Yen; cap: Yen } | null
  checks: AssetAccountCheck[]
  /** 開始残高に台帳の資産が足りないとき、台帳に合わせるために動かす額。どちらが正しいか決まらないときと、前の年度から引き継いだ開始残高では空。 */
  openingShifts: OpeningShift[]
  candidates: AssetCandidate[]
}

export interface AssetPostingState extends ClosingEntriesState {
  /** 償却の対象なのに、仕訳にできない資産。 */
  skipped: { assetId: number; name: string; reason: string }[]
  /** 台帳から作ったのではない減価償却の仕訳（前の会計ソフトから移したもの・手で入れたもの）。 */
  outside: {
    /** 台帳の計算と同じ額なので、台帳の償却とみなしている分（資産の数と、経費になる額）。count・amount には入らない。 */
    matched: { count: number; amount: Yen }
    /** 台帳の計算に当てはまらない仕訳。台帳からも入れると、二重になるかもしれない。 */
    others: OutsideDepreciation[]
  }
}

export interface OutsideDepreciation {
  id: number
  date: string
  description: string | null
  /** 減価償却費にした額。 */
  amount: Yen
  /** 償却のほかの科目が混ざっていない。混ざっていると、台帳の仕訳とまるごと入れ替えることはできない。 */
  only: boolean
}

/** 外から入れた償却の仕訳を、台帳の仕訳と入れ替えるか、残したまま台帳の仕訳も入れるか。 */
export type OutsideChoice = 'replace' | 'keep'

export interface AssetSchedule {
  asset: FixedAssetView
  years: AssetYearView[]
  /** 購入・償却・処分の仕訳。 */
  entries: { id: number; date: string; description: string | null; source: string; amount: Yen }[]
}

/** 償却の記帳方法（直接法 / 間接法）。 */
export type RecordMethod = 'direct' | 'indirect'

export interface DepreciationPostingResult {
  recordMethod: RecordMethod
  /** 償却した資産の数。 */
  posted: number
  skipped: AssetPostingState['skipped']
  totalDepreciation: Yen
  totalBusinessAmount: Yen
}
