import type { CsvLayout, ImportFormat } from '@kanean/shared'
import { asc, eq } from 'drizzle-orm'
import { importFormats } from '../db/data/schema.js'
import type { DataDb, DataTx } from '../db/router.js'
import { checkLayout } from '../import/layout.js'

/**
 * 一覧に無い銀行・カードの CSV の読み方（csv-format §8）。
 * 取込口座からは `format:{id}`（types.customSourceType）で参照する。過去の取込の出どころなので、消す操作は無い。
 */

export function listImportFormats(db: DataDb): ImportFormat[] {
  return db
    .select({ id: importFormats.id, name: importFormats.name })
    .from(importFormats)
    .orderBy(asc(importFormats.id))
    .all()
}

/** 登録した読み方。保存した内容が壊れていれば LayoutError（読み間違えるより、取り込まないほうがよい）。 */
export function layoutOfFormat(db: DataDb, id: number): CsvLayout {
  const row = db.select().from(importFormats).where(eq(importFormats.id, id)).all()[0]
  if (!row) throw new Error(`CSV の読み方 ${id} が見つかりません`)
  let saved: unknown = null
  try {
    saved = JSON.parse(row.layout)
  } catch {
    // 下の checkLayout が「正しくない」と報告する。
  }
  return checkLayout(saved)
}

export interface ImportFormatInput {
  name: string
  /** API からの未検証の JSON を受ける。 */
  layout: unknown
}

export function createImportFormat(db: DataDb | DataTx, input: ImportFormatInput): number {
  const now = new Date().toISOString()
  return db
    .insert(importFormats)
    .values({
      name: nameOf(input.name),
      layout: JSON.stringify(checkLayout(input.layout)),
      createdAt: now,
      updatedAt: now,
    })
    .returning()
    .all()[0].id
}

/** 渡した項目だけを変える。 */
export function updateImportFormat(
  db: DataDb,
  id: number,
  { name, layout }: Partial<ImportFormatInput>,
): void {
  const changed = db
    .update(importFormats)
    .set({
      ...(name === undefined ? {} : { name: nameOf(name) }),
      ...(layout === undefined ? {} : { layout: JSON.stringify(checkLayout(layout)) }),
      updatedAt: new Date().toISOString(),
    })
    .where(eq(importFormats.id, id))
    .run()
  if (changed.changes === 0) throw new Error(`CSV の読み方 ${id} が見つかりません`)
}

function nameOf(input: string): string {
  const name = input.trim()
  if (!name) throw new Error('銀行・カードの名前を入れてください')
  return name
}
