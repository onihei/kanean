import { and, eq, like, ne } from 'drizzle-orm'
import {
  DOCUMENT_LABELS,
  FOOD_RATE_CUT,
  inFoodRateCut,
  taxRateLabel,
  type BusinessSettingsView,
  type DocumentCheck,
  type DocumentInput,
  type DocumentNote,
  type DocumentType,
} from '@kanean/shared'
import { documentTotals } from '@kanean/core'
import type { DataDb } from '../db/router.js'
import { counterparties, documents } from '../db/data/schema.js'
import { requireOpenYearOn } from '../db/lookups.js'
import { getBusinessSettings } from '../masters/businessSettings.js'
import { missingGlyphs } from '../pdf/assets.js'
import { taxProfileOn } from '../taxreturn/profile.js'
import { amountLines } from './documents.js'

const DATE_LABELS: Readonly<Record<DocumentType, string>> = {
  quote: '見積日',
  delivery: '納品日',
  invoice: '請求日',
  receipt: '領収日',
}
/** 紙で渡す領収書に収入印紙が要る金額（税抜）。 */
const STAMP_DUTY_FROM = 50_000

/**
 * 書類を発行できるかと、金額。
 * 請求書と領収書は、適格請求書に要る項目（発行者と登録番号・取引日・内容・税率ごとの金額と税額・宛名）も見る。
 */
export function checkDocument(
  db: DataDb,
  input: DocumentInput,
  selfId: number | null = null,
): DocumentCheck {
  const label = DOCUMENT_LABELS[input.docType]
  const settings = getBusinessSettings(db)
  const lines = amountLines(input.lines)
  const totals = documentTotals(lines)
  const problems: DocumentNote[] = []
  const notes: DocumentNote[] = []
  const soldOn = input.revenueRecognitionDate ?? input.issueDate

  if (input.counterpartyId == null) problems.push({ text: '宛先を選んでください' })
  const docNo = input.docNo?.trim()
  if (!docNo) problems.push({ text: '番号を入れてください' })
  else if (isUsed(db, input.docType, docNo, selfId))
    problems.push({ text: `番号 ${docNo} は、別の${label}で使っています` })
  if (!input.issueDate) problems.push({ text: `${DATE_LABELS[input.docType]}を入れてください` })

  const priced = lines.flatMap((l, i) => (l.amount === 0 ? [] : [i]))
  if (priced.length === 0) problems.push({ text: '明細に金額を入れてください' })
  for (const i of priced)
    if (!input.lines[i].description?.trim())
      problems.push({ text: `${i + 1}行目の内容を入れてください` })
  for (const { rate, net } of totals.rates)
    if (net < 0) problems.push({ text: `値引きが、${taxRateLabel(rate)}の金額を超えています` })
  if (soldOn && soldOn < FOOD_RATE_CUT.from && lines.some((l) => l.taxRate === 1))
    problems.push({ text: '税率1%は、2027年4月1日からの取引に使います' })
  if (!settings.businessName && !settings.ownerName)
    problems.push({ text: '発行する人の屋号か氏名が、設定に入っていません', settings: true })
  if (input.docType === 'invoice' && soldOn) {
    try {
      requireOpenYearOn(db, soldOn, '取引日')
    } catch (e) {
      problems.push({ text: (e as Error).message })
    }
  }

  const taxed = input.docType === 'invoice' || input.docType === 'receipt'
  if (
    taxed &&
    taxProfileOn(db, soldOn)?.taxMethod !== 'exempt' &&
    !settings.invoiceRegNo &&
    totals.taxTotal > 0
  ) {
    notes.push({
      text: '登録番号が設定に入っていないので、適格請求書（インボイス）になりません',
      settings: true,
    })
  }
  const missing = missingGlyphs(printedText(db, input, settings))
  if (missing.length > 0)
    notes.push({
      text: `${missing.map((ch) => `「${ch}」`).join('')}は PDF の書体に無く、□ になります。別の字に変えてください`,
    })
  const twin = findTwin(db, input, totals.total, selfId)
  if (twin)
    notes.push({
      text: `同じ月に、同じ件名と金額の請求書 ${twin.docNo ?? ''}（${twin.issueDate!.replaceAll('-', '/')} 付）があります`,
    })
  if (input.docType === 'invoice' && !input.paymentInfo?.trim())
    notes.push({ text: '振込先が空です', settings: !settings.bankAccount })
  if (input.issueDate && input.dueDate && input.dueDate < input.issueDate)
    notes.push({
      text: `${input.docType === 'quote' ? '有効期限' : '支払期限'}が、${DATE_LABELS[input.docType]}より前です`,
    })
  if (soldOn && inFoodRateCut(soldOn) && lines.some((l) => l.taxRate === 8))
    notes.push({
      text: '飲食料品の税率は、2027年4月から1%です。8%のままなのは、定期購読の新聞などに限ります',
    })
  if (totals.rates.some((r) => r.rate === 0))
    notes.push({
      text: '輸出免税にできるのは、日本に事務所などを持たない海外の相手との取引です。契約書などの書類は、7年間残してください',
    })
  if (input.docType === 'receipt' && totals.subtotal >= STAMP_DUTY_FROM)
    notes.push({
      text: '紙に印刷して渡すときは、収入印紙が要ります（PDF を送るだけなら要りません）',
    })
  return { totals, problems, notes }
}

/** 紙面に載る、人が書いた文字のすべて。 */
function printedText(db: DataDb, doc: DocumentInput, settings: BusinessSettingsView): string {
  const to =
    doc.counterpartyId == null
      ? undefined
      : db.select().from(counterparties).where(eq(counterparties.id, doc.counterpartyId)).get()
  return [
    ...[doc.docNo, doc.honorific, doc.subject, doc.paymentInfo, doc.remarks],
    ...doc.lines.flatMap((l) => [l.description, l.unit]),
    ...(to
      ? [to.name, to.prefecture, to.address1, to.address2, to.contactTitle, to.contactName]
      : []),
    ...[
      settings.businessName,
      settings.ownerName,
      settings.address,
      settings.phone,
      settings.email,
    ],
  ].join('')
}

/** 二重に請求していないか。同じ取引先に、同じ月・同じ件名・同じ額で出した請求書。 */
function findTwin(
  db: DataDb,
  { docType, counterpartyId, subject, issueDate }: DocumentInput,
  total: number,
  selfId: number | null,
) {
  if (
    docType !== 'invoice' ||
    counterpartyId == null ||
    !issueDate ||
    !subject?.trim() ||
    total === 0
  )
    return undefined
  return db
    .select({ docNo: documents.docNo, issueDate: documents.issueDate })
    .from(documents)
    .where(
      and(
        eq(documents.docType, docType),
        eq(documents.counterpartyId, counterpartyId),
        eq(documents.subject, subject.trim()),
        eq(documents.total, total),
        like(documents.issueDate, `${issueDate.slice(0, 7)}-%`),
        ne(documents.status, 'void'),
        selfId == null ? undefined : ne(documents.id, selfId),
      ),
    )
    .get()
}

function isUsed(db: DataDb, docType: DocumentType, docNo: string, selfId: number | null): boolean {
  return (
    db
      .select({ id: documents.id })
      .from(documents)
      .where(
        and(
          eq(documents.docType, docType),
          eq(documents.docNo, docNo),
          ne(documents.status, 'void'),
          selfId == null ? undefined : ne(documents.id, selfId),
        ),
      )
      .get() !== undefined
  )
}
