import { eq } from 'drizzle-orm'
import { PDFDocument, type PDFImage } from 'pdf-lib'
import {
  DOCUMENT_LABELS,
  isReducedRate,
  taxRateLabel,
  type BusinessSettingsView,
  type DocumentInput,
  type DocumentTaxRate,
  type DocumentTotals,
  type DocumentType,
} from '@kanean/shared'
import { documentTotals } from '@kanean/core'
import type { DataDb } from '../db/router.js'
import { counterparties } from '../db/data/schema.js'
import { amountLines } from '../documents/documents.js'
import { getBusinessSettings } from '../masters/businessSettings.js'
import { embedSeal } from '../masters/seal.js'
import { embedJapaneseFont } from './assets.js'
import { A4, Sheet, SIZE, SUB } from './sheet.js'

/**
 * 見積書・納品書・請求書・領収書の紙面（A4 縦）。
 *
 * 請求書と領収書は、適格請求書に要る項目を載せる: 発行者の名前と登録番号・取引日・内容（軽減税率の印）・
 * 税率ごとの金額と適用税率・税率ごとの消費税額・宛名。
 * 明細が1ページに入らなければ、見出しを付けて次のページに続ける。
 * 文字の左端は LEFT の1本に、数字の右端は RIGHT に揃える。
 */

const LEFT = 50
const RIGHT = A4.width - LEFT
const TOP = 48
const BOTTOM = A4.height - 54
/** 発行者と番号の左端。 */
const ISSUER = RIGHT - 190
/** 角印・ロゴの大きさ（約21mm）。 */
const SEAL = 60
/** 「件名」「お振込先」などの見出しの幅。 */
const LABEL = 78

interface Wording {
  /** 書類の日付の呼び名。 */
  date: string
  greeting: string
  amount: string
  due: string | null
  /** 源泉徴収税額を引いた額の呼び名。 */
  payable: string
}
const WORDING: Readonly<Record<DocumentType, Wording>> = {
  quote: {
    date: '見積日',
    greeting: '下記のとおり、お見積り申し上げます。',
    amount: 'お見積金額',
    due: '有効期限',
    payable: 'お支払額',
  },
  delivery: {
    date: '納品日',
    greeting: '下記のとおり、納品いたしました。',
    amount: '合計金額',
    due: null,
    payable: 'お支払額',
  },
  invoice: {
    date: '請求日',
    greeting: '下記のとおり、ご請求申し上げます。',
    amount: 'ご請求金額',
    due: 'お支払期限',
    payable: 'ご請求金額',
  },
  receipt: {
    date: '領収日',
    greeting: '下記の金額を、正に領収いたしました。',
    amount: '領収金額',
    due: null,
    payable: '領収金額',
  },
}

const yenMark = (n: number): string => `¥${n.toLocaleString('ja-JP')}`
const amountText = (n: number): string =>
  n < 0 ? `−${(-n).toLocaleString('ja-JP')}` : n.toLocaleString('ja-JP')
const quantityText = (n: number): string => n.toLocaleString('ja-JP', { maximumFractionDigits: 3 })
const dateText = (iso: string): string =>
  `${Number(iso.slice(0, 4))}年${Number(iso.slice(5, 7))}月${Number(iso.slice(8, 10))}日`
const rateText = (rate: DocumentTaxRate): string =>
  rate === null ? '対象外' : rate === 0 ? '免税' : isReducedRate(rate) ? `${rate}% ※` : `${rate}%`

interface Recipient {
  name: string
  honorific: string
  zip: string | null
  /** 所在地。建物名は行を分ける。 */
  address: string[]
  /** 担当者（「経理部 田中」のように部署から書く）。 */
  contact: string | null
}

function recipientOf(db: DataDb, doc: DocumentInput): Recipient | null {
  const c =
    doc.counterpartyId == null
      ? undefined
      : db.select().from(counterparties).where(eq(counterparties.id, doc.counterpartyId)).get()
  if (!c) return null
  const contact = [c.contactTitle, c.contactName].filter(Boolean).join(' ')
  // 担当者に宛てるときは、会社名に敬称を付けず、担当者に「様」を付ける。
  return {
    name: c.name,
    honorific: contact ? '' : (doc.honorific ?? ''),
    zip: c.zip,
    address: [`${c.prefecture ?? ''}${c.address1 ?? ''}`, c.address2 ?? ''].filter(Boolean),
    contact: contact ? `${contact} 様` : null,
  }
}

/** 紙面を PDF にする。下書きの確認にも、発行した控えにも同じものを使う。 */
export async function renderDocument(
  db: DataDb,
  bookId: string,
  doc: DocumentInput,
): Promise<Uint8Array> {
  // 作成日時を書かない。内容が同じなら同じバイト列になり、画面は中身が変わったときだけ描き直せる。
  const pdf = await PDFDocument.create({ updateMetadata: false })
  pdf.setTitle([DOCUMENT_LABELS[doc.docType], doc.docNo].filter(Boolean).join(' '))
  const sheet = new Sheet(pdf, await embedJapaneseFont(pdf, 'ipaexg.ttf'))
  new DocumentPaper(
    sheet,
    doc,
    documentTotals(amountLines(doc.lines)),
    getBusinessSettings(db),
    recipientOf(db, doc),
    await embedSeal(pdf, db, bookId),
  ).draw()
  return pdf.save()
}

const ROW_LEADING = 13.5
const ROW_PADDING = 6
/** 列と列のあいだ。 */
const GAP = 16

/** 明細の表の列の位置。数字の列は右端。 */
interface Columns {
  /** 内容の幅。 */
  description: number
  quantity: number
  unit: number
  price: number
  /** 中央。 */
  rate: number
}

class DocumentPaper {
  /** 次に書く高さ。 */
  private y = TOP
  private readonly words: Wording
  private readonly col: Columns

  constructor(
    private readonly sheet: Sheet,
    private readonly doc: DocumentInput,
    private readonly totals: DocumentTotals,
    private readonly issuer: BusinessSettingsView,
    private readonly recipient: Recipient | null,
    private readonly seal: PDFImage | null,
  ) {
    this.words = WORDING[doc.docType]
    this.col = this.columns()
  }

  /** 数字の列は、いちばん長い数字が入る幅にして、残りを内容に使う。 */
  private columns(): Columns {
    const { sheet, doc } = this
    const priced = doc.lines.filter((l) => l.quantity != null && l.unitPrice != null)
    const widest = (texts: string[], atLeast: number, size: number = SIZE.body) =>
      Math.max(atLeast, ...texts.map((t) => sheet.width(t, { size })))
    const amount = widest(
      amountLines(doc.lines).map((l) => amountText(l.amount)),
      sheet.width('金額（税抜）', { size: SIZE.note }),
    )
    const rate = RIGHT - amount - GAP - 15
    const price = rate - 15 - GAP
    const unit =
      price -
      widest(
        priced.map((l) => amountText(l.unitPrice!)),
        46,
      ) -
      GAP -
      widest(
        priced.map((l) => l.unit ?? ''),
        22,
        SIZE.note,
      )
    const quantity = unit - 4
    return {
      rate,
      price,
      unit,
      quantity,
      description:
        quantity -
        widest(
          priced.map((l) => quantityText(l.quantity!)),
          26,
        ) -
        GAP -
        LEFT,
    }
  }

  draw(): void {
    this.heading()
    this.parties()
    this.amount()
    if (this.doc.docType !== 'receipt') this.lines()
    this.summary()
    this.notes()
    this.pageNumbers()
  }

  private get title(): string {
    return DOCUMENT_LABELS[this.doc.docType]
  }

  private heading(): void {
    const { doc, sheet, words } = this
    sheet.text(this.title, LEFT, TOP, { size: SIZE.head, bold: true, spacing: 5 })
    const rows: [string, string | null | undefined][] = [
      [`${this.title}番号`, doc.docNo],
      [words.date, doc.issueDate && dateText(doc.issueDate)],
      // 納品書の取引日は、納品日そのもの。
      [
        '取引日',
        doc.docType !== 'delivery' && doc.revenueRecognitionDate
          ? dateText(doc.revenueRecognitionDate)
          : null,
      ],
    ]
    let y = TOP + 1
    for (const [label, value] of rows) {
      if (!value) continue
      sheet.text(label, ISSUER, y, { size: SIZE.note, color: SUB, beside: SIZE.body })
      sheet.text(value, RIGHT, y, { size: SIZE.body, align: 'right' })
      y += 15.5
    }
    this.y = Math.max(y, TOP + 32) + 26
  }

  /** 左に宛名、右に発行者。 */
  private parties(): void {
    const { sheet, recipient, issuer } = this
    const small = { size: SIZE.note, leading: 13 }
    const top = this.y
    let left = top
    const width = 270
    if (recipient) {
      if (recipient.zip) {
        sheet.text(`〒${recipient.zip}`, LEFT, left, small)
        left += small.leading
      }
      for (const line of recipient.address) left += sheet.paragraph(line, LEFT, left, width, small)
      if (recipient.zip || recipient.address.length > 0) left += 5
      const name = recipient.honorific
        ? `${recipient.name}\u3000${recipient.honorific}`
        : recipient.name
      const { size, lines } = this.nameLines(name, width)
      for (const line of lines)
        left += sheet.paragraph(line, LEFT, left, width, { size, bold: true, leading: 19 })
      if (recipient.contact) {
        left +=
          sheet.paragraph(recipient.contact, LEFT, left + 2, width, {
            size: SIZE.strong,
            leading: 16,
          }) + 2
      }
      sheet.rule(LEFT, LEFT + width, left + 2, 'normal')
      left += 4
    }

    // 角印は、屋号の右の端に重ねる。文字が読めるように、先に置く。
    if (this.seal) sheet.image(this.seal, RIGHT, top - 6, SEAL)
    let right = top
    const put = (
      value: string | null,
      style: { size: number; leading: number; bold?: boolean } = small,
    ) => {
      if (value) right += sheet.paragraph(value, ISSUER, right, RIGHT - ISSUER, style)
    }
    put(issuer.businessName ?? issuer.ownerName, { size: SIZE.strong, leading: 17, bold: true })
    if (issuer.businessName) put(issuer.ownerName, { size: SIZE.body, leading: 15 })
    right += 2
    put(issuer.postalCode && `〒${issuer.postalCode}`)
    put(issuer.address)
    put(issuer.phone && `TEL ${issuer.phone}`)
    put(issuer.email)
    put(issuer.invoiceRegNo && `登録番号 ${issuer.invoiceRegNo}`)
    this.y = Math.max(left, right) + 24
  }

  /** 長い名前は、少し小さくすれば空白のところで折り返せるなら、語の途中で切らない。 */
  private nameLines(name: string, width: number): { size: number; lines: string[] } {
    const { sheet } = this
    const words = name.split(' ')
    const size = [SIZE.name, SIZE.strong].find((s) =>
      words.every((w) => sheet.width(w, { size: s }) <= width),
    )
    if (size === undefined) return { size: SIZE.strong, lines: [name] }
    const lines: string[] = []
    for (const word of words) {
      const joined = [...lines.slice(-1), word].join(' ')
      if (lines.length > 0 && sheet.width(joined, { size }) <= width)
        lines[lines.length - 1] = joined
      else lines.push(word)
    }
    return { size, lines }
  }

  private amount(): void {
    const { sheet, doc, totals, words } = this
    sheet.text(words.greeting, LEFT, this.y, { size: SIZE.body })
    this.y += 24
    if (doc.subject && doc.docType !== 'receipt') {
      sheet.text('件名', LEFT, this.y, { size: SIZE.note, color: SUB, beside: SIZE.strong })
      this.y +=
        sheet.paragraph(doc.subject, LEFT + LABEL, this.y, RIGHT - LEFT - LABEL, {
          size: SIZE.strong,
          bold: true,
          leading: 16.5,
        }) + 10
    }
    sheet.text(words.amount, LEFT, this.y, { size: SIZE.body, beside: SIZE.head })
    // 見積書と納品書は源泉徴収の前の額を大きく出し、引いた額は内訳に添える。
    const billed = doc.docType === 'invoice' || doc.docType === 'receipt'
    // 領収書の金額は、後から数字を書き足せないように終わりに印を付ける慣習にならう。
    const amount =
      yenMark(billed ? totals.receivable : totals.total) + (doc.docType === 'receipt' ? '−' : '')
    const style = { size: SIZE.head, bold: true } as const
    sheet.text(amount, LEFT + LABEL, this.y, style)
    const note =
      billed && totals.withholdingTotal > 0 ? '税込・源泉徴収後' : totals.taxTotal > 0 ? '税込' : ''
    sheet.text(note, LEFT + LABEL + sheet.width(amount, style) + 8, this.y, {
      size: SIZE.note,
      color: SUB,
      beside: SIZE.head,
    })
    if (words.due && doc.dueDate) {
      const due = dateText(doc.dueDate)
      const dueStyle = { size: SIZE.strong, bold: true, align: 'right', beside: SIZE.head } as const
      sheet.text(due, RIGHT, this.y, dueStyle)
      sheet.text(words.due, RIGHT - sheet.width(due, dueStyle) - 10, this.y, {
        size: SIZE.body,
        align: 'right',
        beside: SIZE.head,
      })
    }
    this.y += SIZE.head + 9
    sheet.rule(LEFT, RIGHT, this.y, 'strong')
    if (doc.docType === 'receipt') {
      this.y += 14
      sheet.text('但し', LEFT, this.y, { size: SIZE.note, color: SUB, beside: SIZE.strong })
      this.y +=
        sheet.paragraph(
          `${doc.subject?.replace(/として$/, '') || '\u3000'.repeat(8)}として`,
          LEFT + LABEL,
          this.y,
          RIGHT - LEFT - LABEL,
          { size: SIZE.strong, leading: 16.5 },
        ) + 4
    }
    this.y += 24
  }

  private tableHead(): void {
    const { sheet, col } = this
    const style = { size: SIZE.note, color: SUB } as const
    sheet.text('内容', LEFT, this.y, style)
    sheet.text('数量', col.quantity, this.y, { ...style, align: 'right' })
    sheet.text('単価', col.price, this.y, { ...style, align: 'right' })
    sheet.text('税率', col.rate, this.y, { ...style, align: 'center' })
    sheet.text('金額（税抜）', RIGHT, this.y, { ...style, align: 'right' })
    this.y += 15
    sheet.rule(LEFT, RIGHT, this.y, 'normal')
  }

  private lines(): void {
    const { sheet, doc, col } = this
    this.tableHead()
    const amounts = amountLines(doc.lines)
    doc.lines.forEach((line, i) => {
      if (!line.description && amounts[i].amount === 0) return
      const text = sheet.wrap(line.description ?? '', col.description, SIZE.body)
      const height = Math.max(1, text.length) * ROW_LEADING + ROW_PADDING * 2 - 2
      if (this.y + height > BOTTOM) {
        this.nextPage()
        this.tableHead()
      }
      const y = this.y + ROW_PADDING
      text.forEach((t, n) => sheet.text(t, LEFT, y + n * ROW_LEADING, { size: SIZE.body }))
      const right = { size: SIZE.body, align: 'right' } as const
      if (line.quantity != null && line.unitPrice != null) {
        sheet.text(quantityText(line.quantity), col.quantity, y, right)
        sheet.text(line.unit ?? '', col.unit, y, { size: SIZE.note, beside: SIZE.body })
        sheet.text(amountText(line.unitPrice), col.price, y, right)
      }
      sheet.text(rateText(amounts[i].taxRate), col.rate, y, {
        size: SIZE.note,
        align: 'center',
        beside: SIZE.body,
      })
      sheet.text(amountText(amounts[i].amount), RIGHT, y, right)
      this.y += height
      sheet.rule(LEFT, RIGHT, this.y)
    })
  }

  /** 税率ごとの金額と消費税額、源泉徴収税額、合計。途中でページをまたがない。 */
  private summary(): void {
    const { sheet, totals, words } = this
    const withheld = totals.withholdingTotal > 0
    const mixed = totals.rates.length > 1
    const height = 26 + totals.rates.length * 17 + 24 + (mixed ? 21 : 0) + (withheld ? 42 : 0)
    if (this.y + height > BOTTOM) this.nextPage()
    this.y += 14
    const label = { size: SIZE.note, color: SUB } as const
    const value = { size: SIZE.body, align: 'right' } as const
    const taxes = totals.rates.map((r) => (r.rate === null ? '—' : amountText(r.tax)))
    const taxWidth = Math.max(
      56,
      ...[...taxes, amountText(totals.taxTotal)].map((t) => sheet.width(t, value)),
    )
    const netX = RIGHT - taxWidth - GAP
    const x = Math.min(
      RIGHT - 262,
      netX - sheet.width(amountText(totals.subtotal), value) - GAP - 90,
    )
    sheet.text('税率', x, this.y, label)
    sheet.text('税抜の金額', netX, this.y, { ...label, align: 'right' })
    sheet.text('消費税', RIGHT, this.y, { ...label, align: 'right' })
    this.y += 14
    sheet.rule(x, RIGHT, this.y)
    this.y += 4
    const row = (name: string, net: number, tax: string) => {
      sheet.text(name, x, this.y, { size: SIZE.body })
      sheet.text(amountText(net), netX, this.y, value)
      sheet.text(tax, RIGHT, this.y, value)
      this.y += 17
    }
    totals.rates.forEach(({ rate, net }, i) =>
      row(
        rate ? `${rate}%${isReducedRate(rate) ? '（軽減税率 ※）' : ''}` : taxRateLabel(rate),
        net,
        taxes[i],
      ),
    )
    if (mixed) {
      sheet.rule(x, RIGHT, this.y)
      this.y += 4
      row('小計', totals.subtotal, amountText(totals.taxTotal))
    }
    const total = (name: string, amount: number, strong = false) => {
      sheet.rule(x, RIGHT, this.y, strong ? 'normal' : 'hair')
      this.y += 5
      sheet.text(name, x, this.y, {
        size: SIZE.body,
        bold: strong,
        beside: strong ? SIZE.strong : SIZE.body,
      })
      sheet.text(amountText(amount), RIGHT, this.y, {
        size: strong ? SIZE.strong : SIZE.body,
        bold: strong,
        align: 'right',
      })
      this.y += strong ? 19 : 16
    }
    total('合計（税込）', totals.total, !withheld)
    if (withheld) {
      total('源泉徴収税額', -totals.withholdingTotal)
      total(words.payable, totals.receivable, true)
    }
    if (totals.rates.some((r) => isReducedRate(r.rate)))
      sheet.text('※ は軽減税率の対象です。', LEFT, this.y - 19, {
        size: SIZE.note,
        color: SUB,
        beside: SIZE.strong,
      })
    this.y += 14
  }

  private notes(): void {
    const { sheet, doc } = this
    const blocks: [string, string | null | undefined][] = [
      ['お振込先', doc.docType === 'invoice' ? doc.paymentInfo : null],
      ['備考', doc.remarks],
    ]
    for (const [label, value] of blocks) {
      if (!value) continue
      const lines = sheet.wrap(value, RIGHT - LEFT - LABEL, SIZE.body)
      if (this.y + Math.min(lines.length * 15, 90) > BOTTOM) this.nextPage()
      sheet.rule(LEFT, RIGHT, this.y)
      this.y += 9
      sheet.text(label, LEFT, this.y, { size: SIZE.note, color: SUB, beside: SIZE.body })
      for (const line of lines) {
        if (this.y + 15 > BOTTOM) this.nextPage()
        sheet.text(line, LEFT + LABEL, this.y, { size: SIZE.body })
        this.y += 15
      }
      this.y += 8
    }
  }

  private nextPage(): void {
    this.sheet.addPage()
    const { sheet, doc } = this
    sheet.text(`${this.title}${doc.docNo ? ` ${doc.docNo}` : ''}（続き）`, LEFT, TOP, {
      size: SIZE.body,
      bold: true,
    })
    this.y = TOP + 24
  }

  /** 2ページ以上のときだけ、何ページ中の何ページ目かを入れる。 */
  private pageNumbers(): void {
    const { sheet } = this
    const count = sheet.pages.length
    if (count === 1) return
    for (let i = 0; i < count; i++) {
      sheet.turnTo(i)
      sheet.text(`${i + 1} / ${count}`, A4.width / 2, A4.height - 36, {
        size: SIZE.note,
        color: SUB,
        align: 'center',
      })
    }
  }
}

/** 保存するときのファイル名。日付・取引先・金額で探せるように、日付から始める。 */
export function documentFileName(
  doc: Pick<DocumentInput, 'docType' | 'docNo' | 'issueDate'>,
  counterpartyName: string | null,
): string {
  return `${[
    doc.issueDate?.replaceAll('-', ''),
    counterpartyName,
    DOCUMENT_LABELS[doc.docType],
    doc.docNo,
  ]
    .filter(Boolean)
    .join('_')
    .replace(/[\\/:*?"<>|\s]+/g, ' ')}.pdf`
}
