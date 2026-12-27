import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type Database from 'better-sqlite3'
import { drizzle } from 'drizzle-orm/better-sqlite3'
import { openSqlite, type DataDb } from '../router.js'
import { seedDataPlane } from '../data/seed.js'

/**
 * 0017（事業区分）と 0021（飲食料品 1%）: 使用中の帳簿の税区分を、新しい帳簿の標準データと同じ形に揃える。
 * 仕訳は税区分を id で参照しているので、既存の行は作り直さず書き換える。
 */
const DIR = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
  '..',
  'migrations',
  'data',
)
const FIRST = '0017_tax_forms_and_profile'

function apply(db: Database.Database, tags: string[]): void {
  for (const tag of tags) {
    for (const statement of fs
      .readFileSync(path.join(DIR, `${tag}.sql`), 'utf8')
      .split('--> statement-breakpoint')) {
      db.exec(statement)
    }
  }
}

const tags = (
  JSON.parse(fs.readFileSync(path.join(DIR, 'meta', '_journal.json'), 'utf8')) as {
    entries: { tag: string }[]
  }
).entries.map((e) => e.tag)
const before = tags.slice(0, tags.indexOf(FIRST))

const SELECT =
  'select code, label, taxability, direction, rate, simplified_category, adjustment from tax_categories order by code'

describe('税区分の移行', () => {
  it('使用中の帳簿でも、税区分が新しい帳簿と同じになる', () => {
    const used = openSqlite(':memory:')
    apply(used, before)
    const insert = used.prepare(
      'insert into tax_categories (code, label, taxability, direction, rate, simplified_category, adjustment) values (?, ?, ?, ?, ?, ?, ?)',
    )
    const oldRows: [string, string, string, string, number | null, string | null, string][] = [
      ['SALE_10_C5', '課売 10% 五種', 'taxable', 'sale', 10, '第5種', 'none'],
      ['SALE_8_C5', '課売 (軽)8% 五種', 'taxable', 'sale', 8, '第5種', 'none'],
      ['SALE_10_C5_RET', '課売-返還 10% 五種', 'taxable', 'sale', 10, '第5種', 'return'],
      ['SALE_8_C5_RET', '課売-返還 (軽)8% 五種', 'taxable', 'sale', 8, '第5種', 'return'],
      ['SALE_10_C5_BAD', '課売-貸倒 10% 五種', 'taxable', 'sale', 10, '第5種', 'bad_debt'],
      ['SALE_8_C5_BAD', '課売-貸倒 (軽)8% 五種', 'taxable', 'sale', 8, '第5種', 'bad_debt'],
      ['PUR_10', '課仕 10%', 'taxable', 'purchase', 10, null, 'none'],
      ['PUR_8', '課仕 (軽)8%', 'taxable', 'purchase', 8, null, 'none'],
      ['PUR_10_RET', '課仕-返還 10%', 'taxable', 'purchase', 10, null, 'return'],
      ['PUR_8_RET', '課仕-返還 (軽)8%', 'taxable', 'purchase', 8, null, 'return'],
      ['NONTAX_SALE', '非売', 'non_taxable', 'sale', 0, null, 'none'],
      ['NONTAX_PUR', '非仕', 'non_taxable', 'purchase', 0, null, 'none'],
      ['OUT', '対象外', 'out_of_scope', 'none', null, null, 'none'],
      ['OUT_PUR', '対象外仕', 'out_of_scope', 'purchase', null, null, 'none'],
    ]
    for (const r of oldRows) insert.run(...r)
    const idOf = (code: string) =>
      (used.prepare('select id from tax_categories where code = ?').get(code) as { id: number }).id
    const saleId = idOf('SALE_10_C5')
    used
      .prepare(
        "insert into business_settings (tax_business_category, created_at, updated_at) values ('2', 'x', 'x')",
      )
      .run()
    used
      .prepare(
        "insert into fiscal_years (start_date, end_date, status, created_at) values ('2026-01-01', '2026-12-31', 'open', 'x')",
      )
      .run()

    apply(used, tags.slice(before.length))

    const fresh = openSqlite(':memory:')
    apply(fresh, tags)
    seedDataPlane(drizzle(fresh) as unknown as DataDb)

    expect(used.prepare(SELECT).all()).toEqual(fresh.prepare(SELECT).all())
    // 仕訳から参照されている行は id が変わらない。
    expect(idOf('SALE_10')).toBe(saleId)
    expect(used.prepare('select tax_business_category as c from fiscal_years').get()).toEqual({
      c: 2,
    })
  })
})
