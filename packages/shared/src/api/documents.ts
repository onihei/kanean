import type { Yen } from '../money.js'
import type { DocumentTaxRate } from '../taxRate.js'

/** 証憑（添付ファイル）と書類（請求書・見積書・納品書・領収書）の wire 型。server が実装の正（issue #236）。 */

/** 証憑（添付ファイル）のメタ（電帳法・Exit#1）。storage_path は返さない。 */
export interface AttachmentMeta {
  id: number
  fileName: string | null
  contentType: string | null
  fileSize: number | null
  sha256: string | null
  uploadedAt: string | null
}

/** 見積書 / 納品書 / 請求書 / 領収書。 */
export type DocumentType = 'quote' | 'delivery' | 'invoice' | 'receipt'
export const DOCUMENT_LABELS: Readonly<Record<DocumentType, string>> = {
  quote: '見積書',
  delivery: '納品書',
  invoice: '請求書',
  receipt: '領収書',
}
/** 下書き / 発行済み（請求書は入金待ち）/ 入金済み / 削除。 */
export type DocumentStatus = 'draft' | 'issued' | 'collected' | 'void'

/** 書類の金額。明細からサーバが計算する。 */
export interface DocumentTotals {
  /** 税抜の合計。 */
  subtotal: Yen
  /** 税率ごとの税抜額と消費税額（税率の高い順。対象外は最後）。 */
  rates: { rate: DocumentTaxRate; net: Yen; tax: Yen }[]
  taxTotal: Yen
  /** 税込の合計。 */
  total: Yen
  /** 源泉徴収税額。 */
  withholdingTotal: Yen
  /** 差引の請求額（受け取る額）。 */
  receivable: Yen
}

/** 書類の明細。金額は税抜。 */
export interface DocumentLineView {
  id: number
  documentId: number
  lineNo: number
  itemId: number | null
  description: string | null
  deliveryDate: string | null
  unitPrice: number | null
  quantity: number | null
  unit: string | null
  amount: number | null
  taxRate: number | null
  withholding: boolean
  deliveryDocNo: string | null
}

/** 書類の一覧の1行。 */
export interface DocumentView {
  id: number
  docType: DocumentType
  docNo: string | null
  counterpartyId: number | null
  counterpartyName: string | null
  honorific: string | null
  /** 件名（領収書では但し書き）。 */
  subject: string | null
  /** 書類の日付。 */
  issueDate: string | null
  /** 支払期限（見積書では有効期限）。 */
  dueDate: string | null
  /** 取引日。請求書では売上を計上する日。 */
  revenueRecognitionDate: string | null
  paymentInfo: string | null
  remarks: string | null
  /** 紙面に出ない、自分用のメモ。 */
  memo: string | null
  subtotal: number | null
  taxTotal: number | null
  withholdingTotal: number | null
  total: number | null
  status: DocumentStatus
  /** もとにした書類（見積書→請求書、請求書→領収書など）。 */
  convertedFromId: number | null
  /** 売掛金を計上した仕訳。 */
  journalEntryId: number | null
  /** 入金の仕訳。 */
  paymentEntryId: number | null
  /** 入金した日。 */
  paymentDate: string | null
  createdAt: string
  updatedAt: string
}

/** ほかの書類への案内。 */
export type LinkedDocument = Pick<DocumentView, 'id' | 'docType' | 'docNo' | 'status'>

/** 請求書に充てた入金。1回の入金で何枚かの請求書を片付けていれば、その合計。 */
export interface DocumentReceipt {
  amount: Yen
  /** 差し引かれた源泉徴収税額（請求書で引いていなかったもの）。 */
  withholding: Yen
  /** 差し引かれた振込手数料。 */
  fee: Yen
  /** この入金で片付いた請求書の枚数。 */
  invoices: number
  /** 入金の仕訳の出どころ。here=入金を記録したとき / imported=取込 / entry=手で入れた仕訳。取り消したときの戻り方が違う。 */
  from: 'here' | 'imported' | 'entry'
}

/** 書類の詳細。 */
export interface DocumentDetail extends DocumentView {
  received: DocumentReceipt | null
  lines: DocumentLineView[]
  totals: DocumentTotals
  /** もとにした書類と、この書類から作った書類。 */
  linked: LinkedDocument[]
  /** 発行したときの PDF の控え（古い順）。直して発行し直しても、前の控えは残る。 */
  copies: AttachmentMeta[]
}

export interface DocumentLineInput {
  itemId?: number | null
  description?: string | null
  deliveryDate?: string | null
  /** 値引きはマイナス。 */
  unitPrice?: number | null
  /** 小数第3位まで。 */
  quantity?: number | null
  unit?: string | null
  /** 税抜の金額。数量と単価があれば、そちらから計算した額を使う。 */
  amount?: number | null
  /** 10 / 8 / 1 / 0（輸出免税）/ null（消費税の対象外）。 */
  taxRate?: number | null
  withholding?: boolean
  deliveryDocNo?: string | null
}

/** 書類の下書き。書きかけのまま保存でき、足りないところは発行するときに確かめる。 */
export interface DocumentInput {
  docType: DocumentType
  docNo?: string | null
  counterpartyId?: number | null
  honorific?: string | null
  subject?: string | null
  issueDate?: string | null
  dueDate?: string | null
  revenueRecognitionDate?: string | null
  paymentInfo?: string | null
  remarks?: string | null
  memo?: string | null
  convertedFromId?: number | null
  lines: DocumentLineInput[]
}

/** 明細の内容の候補（以前の書類の明細と、品目マスタ）。選ぶと単価・単位・税率も入る。 */
export interface DocumentLineSuggestion {
  itemId: number | null
  description: string
  unitPrice: number | null
  unit: string | null
  taxRate: number | null
  withholding: boolean
}

/** いつもの間隔で請求している相手の、まだ作っていない次の請求書（GET /documents/due）。 */
export interface DueInvoice {
  /** もとにする前回の請求書。 */
  fromId: number
  counterpartyName: string
  /** 次の件名と請求日（前回から進めたもの）。 */
  subject: string | null
  issueDate: string
  /** 請求額。前回と同じ額。 */
  amount: Yen
}

export interface DocumentNote {
  text: string
  /** 事業者の設定で直すところか。 */
  settings?: boolean
}

/** 書類の内容の確認。 */
export interface DocumentCheck {
  totals: DocumentTotals
  /** 発行する前に直すところ。 */
  problems: DocumentNote[]
  /** 発行はできるが、確かめておきたいところ。 */
  notes: DocumentNote[]
}

/** 入金の記録。 */
export interface DocumentPayment {
  /** 入金した日。 */
  paymentDate: string
  /** 入金した額。請求額との差は、差し引かれた源泉徴収税額と振込手数料に分けて記帳する。 */
  amount: number
  /** 入金した口座。 */
  accountId: number
  subAccountId: number | null
}

/** 入金を記録するときの初期値。 */
export interface PaymentDefaults extends Omit<DocumentPayment, 'paymentDate'> {
  /** 支払期限を過ぎた請求書では null（いつ入金されたのかを、期限の日のまま記録させない）。 */
  paymentDate: string | null
  /** もう仕訳に入っている、この請求書の入金とみられるもの。 */
  booked: BookedPayment | null
}

/** 請求書と結び付いていない、記帳済みの入金。 */
export interface BookedPayment {
  entryId: number
  date: string
  description: string | null
}

/** 入金を記録した結果。 */
export interface PaymentResult {
  /** 入金した額。 */
  amount: Yen
  /** 差し引かれた源泉徴収税額（請求書で引いていなかったもの）。 */
  withholding: Yen
  /** 差し引かれた振込手数料。 */
  fee: Yen
  /** 記帳済みの仕訳と結び付けるときに、仕訳を直していれば（取引先を付けた）、その変更の記録。 */
  logId: number | null
}

/** 売掛金の残高が、入金待ちの請求書の合計より少ない取引先。 */
export interface InvoiceGap {
  counterpartyId: number
  name: string
  /** 足りない額。 */
  short: Yen
  /** 足りない額と同じ額の請求書（無ければ null）。 */
  documentId: number | null
}

/** 書類を開いたときの内容。下書きなら、発行できるかの確認も付ける。 */
export interface OpenedDocument {
  document: DocumentDetail
  check: DocumentCheck | null
}

/** 新しい書類の下書き。前回の書類を写したときは、どれを写したか。 */
export interface DocumentPrefill {
  document: DocumentInput
  copiedFrom: { id: number; docNo: string | null; issueDate: string | null } | null
  check: DocumentCheck
}
