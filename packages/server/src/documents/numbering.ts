import { and, desc, eq, isNotNull, ne } from 'drizzle-orm'
import type { DocumentType } from '@kanean/shared'
import type { DataDb } from '../db/router.js'
import { documents } from '../db/data/schema.js'

/**
 * 直前の番号に続く番号。末尾の数字を1つ進め、桁数はそのまま保つ。
 * 番号に年（2026-012）や年月（202612-03）が入っていて、日付の年月と違えば、そこを直して 1 から数え直す。
 */
export function nextNumber(last: string | null, date: string): string {
  const [year, month] = [date.slice(0, 4), date.slice(5, 7)]
  if (!last) return `${year}-001`
  const tail = /\d+$/.exec(last)?.[0]
  if (!tail) return `${last}-2`
  const head = last.slice(0, -tail.length)
  const first = '1'.padStart(tail.length, '0')
  const yearMonth = /(?<!\d)(20\d{2})([-/.]?)(0[1-9]|1[0-2])(?!\d)/.exec(head)
  if (yearMonth) {
    const [whole, y, mark, m] = yearMonth
    if (y !== year || m !== month) return head.replace(whole, `${year}${mark}${month}`) + first
  } else {
    const y = /(?<!\d)20\d{2}(?!\d)/.exec(head)?.[0]
    if (y && y !== year) return head.replace(y, year) + first
  }
  return head + String(Number(tail) + 1).padStart(tail.length, '0')
}

/** 番号に入っている年や年月が、日付と合っているか（入っていなければ合っているものとする）。 */
function isOn(docNo: string, date: string): boolean {
  const head = docNo.replace(/\d+$/, '')
  return head === docNo || nextNumber(docNo, date).replace(/\d+$/, '') === head
}

/** 書類の日付を変えたときの番号。年や年月が日付と合わなくなったら、その日付の次の番号にする。 */
export const docNoOn = (db: DataDb, docType: DocumentType, docNo: string, date: string): string =>
  isOn(docNo, date) ? docNo : nextDocNo(db, docType, date)

/** 次に使う番号。同じ種類の書類でもう使っている番号は飛ばす。 */
export function nextDocNo(db: DataDb, docType: DocumentType, date: string): string {
  const used = db
    .select({ docNo: documents.docNo })
    .from(documents)
    .where(
      and(eq(documents.docType, docType), ne(documents.status, 'void'), isNotNull(documents.docNo)),
    )
    .orderBy(desc(documents.id))
    .all()
    .map((d) => d.docNo!)
  const taken = new Set(used)
  let no = nextNumber(used.find((n) => isOn(n, date)) ?? used[0] ?? null, date)
  while (taken.has(no)) no = nextNumber(no, date)
  return no
}
