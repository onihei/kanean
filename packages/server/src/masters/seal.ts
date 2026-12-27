import type { AttachmentMeta } from '@kanean/shared'
import { PDFDocument, type PDFImage } from 'pdf-lib'
import {
  addAttachmentTo,
  getAttachmentRow,
  listAttachmentsFor,
  readAttachmentBytes,
  removeAttachment,
  type AttachmentFileInput,
} from '../attachments/service.js'
import type { DataDb } from '../db/router.js'

/**
 * 請求書などに載せる、角印かロゴの画像（1つだけ）。
 * 証憑と同じ置き場に保存するので、帳簿の控えにも書き出しにも一緒に入る。発行した書類の控えは、あとで画像を変えても変わらない。
 */

const TARGET = { type: 'seal', id: 1 } as const
/** 紙面は打つたびに描き直すので、描くのに時間のかかる大きな画像は受けない。 */
const MAX_BYTES = 2 * 1024 * 1024
const MAX_SIDE = 2000

export const getSeal = (db: DataDb): AttachmentMeta | null =>
  listAttachmentsFor(db, TARGET)[0] ?? null

const embed = (pdf: PDFDocument, bytes: Buffer, contentType: string | null): Promise<PDFImage> =>
  contentType === 'image/png' ? pdf.embedPng(bytes) : pdf.embedJpg(bytes)

/** 画像を差し替える。前の画像は消す。 */
export async function setSeal(
  db: DataDb,
  bookId: string,
  input: AttachmentFileInput,
): Promise<AttachmentMeta> {
  const refuse = 'PNG か JPEG の画像を選んでください'
  if (!['image/png', 'image/jpeg'].includes(input.contentType)) throw new Error(refuse)
  if (input.bytes.length > MAX_BYTES)
    throw new Error('画像が大きすぎます。2MB までの画像を選んでください')
  const image = await embed(await PDFDocument.create(), input.bytes, input.contentType).catch(
    () => {
      throw new Error(`この画像は読み取れません。${refuse}`)
    },
  )
  if (Math.max(image.width, image.height) > MAX_SIDE)
    throw new Error(
      `画像が大きすぎます。縦横とも${MAX_SIDE.toLocaleString()}ピクセルまでの画像を選んでください`,
    )
  const before = getSeal(db)
  const seal = addAttachmentTo(db, bookId, TARGET, input)
  if (before) removeAttachment(db, bookId, before.id)
  return seal
}

export function removeSeal(db: DataDb, bookId: string): void {
  const seal = getSeal(db)
  if (seal) removeAttachment(db, bookId, seal.id)
}

/** 紙面に置く画像。登録が無いか、ファイルが読めなければ null（画像が無いことで、請求書を出せなくしない）。 */
export async function embedSeal(
  pdf: PDFDocument,
  db: DataDb,
  bookId: string,
): Promise<PDFImage | null> {
  const seal = getSeal(db)
  const row = seal && getAttachmentRow(db, seal.id)
  if (!row) return null
  try {
    return await embed(pdf, readAttachmentBytes(bookId, row), row.contentType)
  } catch {
    return null
  }
}
