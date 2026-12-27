import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type Database from 'better-sqlite3'
import { ecDedupHash, ecAdjustmentDedupHash } from '../../import/ec.js'
import { layoutFrom } from '../../import/layout.js'
import { withDedupHashes } from '../../import/types.js'
import { openSqlite } from '../router.js'

/** 列の形を変えるついでに、入っているデータも直すマイグレーション。 */
const DIR = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
  '..',
  'migrations',
  'data',
)
const tags = (
  JSON.parse(fs.readFileSync(path.join(DIR, 'meta', '_journal.json'), 'utf8')) as {
    entries: { tag: string }[]
  }
).entries.map((e) => e.tag)

const apply = (db: Database.Database, files: string[]) => {
  for (const f of files)
    for (const sql of fs
      .readFileSync(path.join(DIR, `${f}.sql`), 'utf8')
      .split('--> statement-breakpoint'))
      db.exec(sql)
}

/** このマイグレーションの直前までを適用した DB。 */
const before = (file: string): Database.Database => {
  const db = openSqlite(':memory:')
  apply(db, tags.slice(0, tags.indexOf(file)))
  return db
}

describe('0023: 自動仕訳ルールの条件', () => {
  it('同じ明細に当たる条件へ直し、直せないものは止めて残す', () => {
    const db = before('0023_rule_conditions')
    db.exec(`
      insert into account_categories (id, report_type, section, name) values (1, 'PL', '経費', '経費');
      insert into statement_items (id, category_id, name) values (1, 1, '通信費');
      insert into accounts (id, statement_item_id, name, normal_balance, created_at, updated_at) values (1, 1, '通信費', 'debit', 'x', 'x');
      insert into sub_accounts (account_id, name, linked_account_ref, import_source_type, created_at, updated_at) values (1, 'UFJ', 'ufj-1', 'bank_ufj', 'x', 'x');
    `)
    const insert = db.prepare(
      "insert into auto_journal_rules (name, priority, match_field, match_op, match_value, direction, result_account_id, is_active, created_at, updated_at) values (?, ?, ?, ?, ?, 'out', ?, ?, 'x', 'x')",
    )
    insert.run('AWS', 1, 'description', 'contains', 'AWS', 1, 1)
    insert.run('範囲', 2, 'amount', 'range', '{"min":1000,"max":5000}', 1, 1)
    insert.run('以上', 3, 'amount', 'range', '{"min":9000}', 1, 0)
    insert.run('ちょうど', 4, 'amount', 'equals', '980', 1, 1)
    insert.run('口座', 5, 'source', 'equals', 'bank_ufj', 1, 1)
    insert.run('無い口座', 6, 'source', 'equals', 'card_mufg_visa', 1, 1)
    insert.run('金額の一部', 7, 'amount', 'contains', '5', 1, 1)
    insert.run('科目なし', 8, 'description', 'contains', 'x', null, 1)

    apply(db, ['0023_rule_conditions'])
    const rows = db
      .prepare(
        'select memo, match_op, match_value, direction, amount_min, amount_max, account_ref, is_active from auto_journal_rules order by priority',
      )
      .raw()
      .all()
    expect(rows).toEqual([
      ['AWS', 'contains', 'AWS', 'out', null, null, null, 1],
      ['範囲', 'contains', '', 'out', 1000, 5000, null, 1],
      ['以上', 'contains', '', 'out', 9000, null, null, 0],
      ['ちょうど', 'contains', '', 'out', 980, 980, null, 1],
      ['口座', 'contains', '', 'out', null, null, 'ufj-1', 1],
      ['無い口座', 'contains', 'card_mufg_visa', 'out', null, null, null, 0],
      ['金額の一部', 'contains', '5', 'out', null, null, null, 0],
    ])
  })
})

describe('0024: CSV の読み方', () => {
  it('列番号の指定を、列ごとの役割へ直す', () => {
    const db = before('0024_csv_layout')
    const insert = db.prepare(
      "insert into import_formats (name, config, created_at, updated_at) values (?, ?, 'x', 'x')",
    )
    const old = {
      encoding: 'utf8',
      headerRows: 1,
      dateCol: 0,
      descCols: [1, 5],
      balanceCol: 4,
      defaultAccountName: null,
    }
    insert.run(
      '出金と入金の列',
      JSON.stringify({ ...old, amount: { mode: 'split', paidCol: 2, receivedCol: 3 } }),
    )
    insert.run(
      '符号付き',
      JSON.stringify({ ...old, balanceCol: null, amount: { mode: 'signed', amountCol: 2 } }),
    )
    insert.run(
      '区分つき',
      JSON.stringify({
        ...old,
        amount: { mode: 'single', amountCol: 2, directionCol: 3, outValues: ['出金', '引落'] },
      }),
    )
    insert.run('壊れた設定', '{not json')

    apply(db, ['0024_csv_layout'])
    const layouts = db
      .prepare('select layout from import_formats order by id')
      .pluck()
      .all() as string[]
    const read = layouts.slice(0, 3).map((l) => layoutFrom(JSON.parse(l)))
    expect(read.map((l) => l.roles.slice(0, 7))).toEqual([
      ['date', 'text', 'out', 'in', 'balance', 'text', null],
      ['date', 'text', 'signed', null, null, 'text', null],
      ['date', 'text', 'amount', 'direction', 'balance', 'text', null],
    ])
    expect(read.map((l) => l.outValues)).toEqual([[], [], ['出金', '引落']])
    expect(read.every((l) => l.header === null)).toBe(true)
    expect(layouts[3]).toBe('{not json')
  })
})

describe('0025: 固定資産台帳', () => {
  it('償却の記録に事業割合を写し、標準の科目が無ければ足す', () => {
    const db = before('0025_asset_register')
    db.exec(`
      insert into account_categories (id, report_type, section, name, sort_order) values (1, 'BS', '資産', '無形固定資産', 1), (2, 'PL', '経費', '経費', 2);
      insert into statement_items (id, category_id, name, sort_order) values (1, 1, '電話加入権', 40), (2, 2, '雑費', 90);
      insert into tax_categories (id, code, label, taxability, direction, adjustment) values (1, 'OUT', '対象外', 'out_of_scope', 'none', 'none'), (2, 'PUR_10', '課税仕入 10%', 'taxable', 'purchase', 'none');
      insert into fiscal_years (id, start_date, end_date, status, created_at) values (1, '2024-01-01', '2024-12-31', 'closed', 'x');
      insert into fixed_assets (id, name, acquisition_cost, depreciation_method, business_use_ratio, created_at, updated_at) values (1, '車', 1000000, 'straight_line', 60, 'x', 'x');
      insert into depreciation_entries (fixed_asset_id, fiscal_year_id, opening_book_value, depreciation_amount, business_amount, closing_book_value) values (1, 1, 1000000, 200000, 120000, 800000);
    `)
    apply(db, ['0025_asset_register'])
    expect(db.prepare('select business_use_ratio from depreciation_entries').pluck().all()).toEqual(
      [60],
    )
    const added = db
      .prepare(
        'select a.name, c.name, t.code, a.normal_balance from accounts a join statement_items i on i.id = a.statement_item_id join account_categories c on c.id = i.category_id join tax_categories t on t.id = a.default_tax_category_id order by a.id',
      )
      .raw()
      .all()
    expect(added).toEqual([
      ['ソフトウェア', '無形固定資産', 'PUR_10', 'debit'],
      ['固定資産除却損', '経費', 'OUT', 'debit'],
    ])
  })

  it('新しい帳簿には、標準データの投入より先に科目を作らない', () => {
    const db = before('0025_asset_register')
    apply(db, ['0025_asset_register'])
    expect(db.prepare('select count(*) from accounts').pluck().get()).toBe(0)
  })
})

describe('0026: 帳簿の支払いから入れる控除', () => {
  it('記帳中の年度の 0円は「入力なし」に直し、締めた年度の額は変えない', () => {
    const db = before('0026_booked_deductions')
    db.exec(`
      insert into fiscal_years (id, start_date, end_date, status, created_at) values
        (1, '2023-01-01', '2023-12-31', 'closed', 'x'), (2, '2024-01-01', '2024-12-31', 'closed', 'x'), (3, '2025-01-01', '2025-12-31', 'open', 'x'), (4, '2026-01-01', '2026-12-31', 'open', 'x');
      insert into tax_return_inputs (fiscal_year_id, social_insurance, estimated_prepaid, life_insurance, created_at, updated_at) values (2, 0, 50000, 40000, 'x', 'x'), (3, 200000, 0, 0, 'x', 'x');
    `)
    apply(db, ['0026_booked_deductions'])
    expect(
      db
        .prepare(
          'select fiscal_year_id, social_insurance, small_business_mutual_aid, estimated_prepaid, life_insurance from tax_return_inputs order by fiscal_year_id',
        )
        .raw()
        .all(),
    ).toEqual([
      [1, 0, 0, 0, 0],
      [2, 0, 0, 50_000, 40_000],
      [3, 200_000, null, null, 0],
    ])
  })
})

describe('0027: 申告のしかたを年度ごとに持つ', () => {
  const settings = (db: Database.Database) =>
    db.exec(`
      insert into fiscal_years (id, start_date, end_date, status, created_at) values (1, '2025-01-01', '2025-12-31', 'closed', 'x'), (2, '2026-01-01', '2026-12-31', 'open', 'x');
      insert into business_settings (filing_type, blue_deduction_e_tax, tax_method, tax_business_category, business_name, created_at, updated_at) values ('blue', 1, 'exempt', '第5種', '青葉システムデザイン', 'x', 'x');
    `)

  it('帳簿に1つだった内容を、いまある年度すべてへ写す', () => {
    const db = before('0027_year_tax_profile')
    settings(db)
    apply(db, ['0027_year_tax_profile'])
    expect(
      db
        .prepare(
          'select filing_type, blue_deduction_e_tax, blue_qualified_books, tax_method, tax_business_category, taxable_from from fiscal_years',
        )
        .raw()
        .all(),
    ).toEqual([
      ['blue', 1, 0, 'exempt', 5, null],
      ['blue', 1, 0, 'exempt', 5, null],
    ])
    expect(
      db.prepare('select business_name, opened_on from business_settings').raw().all(),
    ).toEqual([['青葉システムデザイン', null]])
  })

  it('設定をまだ保存していない帳簿は、既定のまま', () => {
    const db = before('0027_year_tax_profile')
    db.exec(
      "insert into fiscal_years (id, start_date, end_date, status, created_at) values (1, '2026-01-01', '2026-12-31', 'open', 'x')",
    )
    apply(db, ['0027_year_tax_profile'])
    expect(
      db
        .prepare('select filing_type, tax_method, tax_business_category from fiscal_years')
        .raw()
        .all(),
    ).toEqual([['blue', 'simplified', null]])
  })

  it('輸出免税の税区分と「長期前払費用」を、使っている帳簿にだけ足す', () => {
    const db = before('0027_year_tax_profile')
    db.exec(`
      insert into account_categories (id, report_type, section, name) values (1, 'BS', '固定資産', '投資その他の資産');
      insert into statement_items (id, category_id, name, sort_order) values (1, 1, '敷金', 7);
      insert into tax_categories (id, code, label, taxability, direction, rate) values (1, 'PUR_10', '課税仕入 10%', 'taxable', 'purchase', 10);
    `)
    apply(db, ['0027_year_tax_profile'])
    expect(
      db
        .prepare(
          "select code, taxability, adjustment from tax_categories where code like 'SALE_0%'",
        )
        .raw()
        .all(),
    ).toEqual([
      ['SALE_0', 'zero_rated', 'none'],
      ['SALE_0_RET', 'zero_rated', 'return'],
    ])
    expect(
      db
        .prepare(
          'select a.name, a.normal_balance, a.default_tax_category_id, i.category_id from accounts a join statement_items i on i.id = a.statement_item_id',
        )
        .raw()
        .all(),
    ).toEqual([['長期前払費用', 'debit', 1, 1]])

    const empty = before('0027_year_tax_profile')
    apply(empty, ['0027_year_tax_profile'])
    expect(empty.prepare('select count(*) from tax_categories').pluck().get()).toBe(0)
    expect(empty.prepare('select count(*) from accounts').pluck().get()).toBe(0)
  })
})

describe('0029: 期末商品棚卸高の向き', () => {
  it('残高が貸方に立つ科目に直す。自分で足した科目も、決算書の科目で見分ける', () => {
    const db = before('0029_statement_details')
    db.exec(`
      insert into account_categories (id, report_type, section, name) values (1, 'PL', '売上原価', '売上原価');
      insert into statement_items (id, category_id, name, statement_line_code) values (1, 1, '期末商品棚卸高', 'AOIRO.PL.CLOSE_STOCK'), (2, 1, '期首商品棚卸高', 'AOIRO.PL.OPEN_STOCK');
      insert into accounts (id, statement_item_id, name, normal_balance, created_at, updated_at) values (1, 1, '期末商品棚卸高', 'debit', 'x', 'x'), (2, 1, '期末の仕掛品', 'debit', 'x', 'x'), (3, 2, '期首商品棚卸高', 'debit', 'x', 'x');
    `)
    apply(db, ['0029_statement_details'])
    expect(db.prepare('select name, normal_balance from accounts order by id').raw().all()).toEqual(
      [
        ['期末商品棚卸高', 'credit'],
        ['期末の仕掛品', 'credit'],
        ['期首商品棚卸高', 'debit'],
      ],
    )
  })
})

describe('0028: 金額の向きと、同じ明細を見分ける値', () => {
  const tag = '0028_amount_direction_and_hash'
  const setup = () => {
    const db = before(tag)
    db.exec(`
      insert into import_batches (id, source_type, account_ref, imported_at) values (1, 'bank_ufj', 'ufj-1', 'x'), (2, 'amazon', 'amazon-1', 'x'), (3, 'receipt', 'receipt', 'x');
    `)
    const add = db.prepare(
      'insert into raw_transactions (batch_id, account_ref, txn_date, amount, direction, description, raw_payload, dedup_hash) values (?, ?, ?, ?, ?, ?, ?, ?)',
    )
    const hashes = () =>
      db.prepare('select dedup_hash from raw_transactions order by id').pluck().all()
    return { db, add, hashes }
  }

  it('銀行・カードの明細は、取り込むときと同じ値になる', () => {
    const { db, add, hashes } = setup()
    const rows = [
      {
        txnDate: '2026-05-11',
        amount: 150,
        direction: 'out' as const,
        description: '自販機',
        rawPayload: '["2026/5/11","自販機"]',
      },
      {
        txnDate: '2026-05-11',
        amount: 150,
        direction: 'out' as const,
        description: '自販機',
        rawPayload: '["2026/5/11","自販機"]',
      },
      {
        txnDate: '2026-05-12',
        amount: 330_000,
        direction: 'in' as const,
        description: '振込 ミナト',
        rawPayload: 'JSON でない古い行',
      },
    ]
    rows.forEach((r, i) =>
      add.run(
        1,
        'ufj-1',
        r.txnDate,
        r.amount,
        r.direction,
        r.description,
        r.rawPayload,
        `古い値${i}`,
      ),
    )
    apply(db, [tag])
    expect(hashes()).toEqual(withDedupHashes(rows).map((r) => r.dedupHash))
  })

  it('注文とレシートは、それぞれの見分け方に戻す', () => {
    const { db, add, hashes } = setup()
    const order = (over: object) =>
      JSON.stringify({ track: 'ec_skill', source: 'amazon', orderId: '503-1', ...over })
    add.run(
      2,
      'amazon-1',
      '2026-05-01',
      1000,
      'out',
      'ケーブル',
      order({ lineNo: 1 }),
      '銀行の作り方の値1',
    )
    add.run(
      2,
      'amazon-1',
      '2026-05-01',
      300,
      'out',
      '送料・手数料',
      order({ adjustment: 'shipping' }),
      '銀行の作り方の値2',
    )
    add.run(
      2,
      'amazon-1',
      '2026-04-01',
      500,
      'out',
      '本',
      JSON.stringify({ orderId: '503-0', lineNo: 2 }),
      '銀行の作り方の値3',
    )
    add.run(
      3,
      'receipt',
      '2026-05-02',
      800,
      'out',
      '喫茶店',
      JSON.stringify({ track: 'receipt', image: { sha256: 'abc' } }),
      '銀行の作り方の値4',
    )
    apply(db, [tag])
    expect(hashes()).toEqual([
      ecDedupHash('amazon', '503-1', 1),
      ecAdjustmentDedupHash('amazon', '503-1', 'shipping'),
      ecDedupHash('amazon', '503-0', 2),
      'abc',
    ])
  })

  it('同じ注文がもう二重に入っていれば、先の行の値は変えずに残す', () => {
    const { db, add, hashes } = setup()
    const payload = JSON.stringify({ source: 'amazon', orderId: '503-1', lineNo: 1 })
    add.run(2, 'amazon-1', '2026-05-01', 1000, 'out', 'ケーブル', payload, '書き直された値')
    add.run(
      2,
      'amazon-1',
      '2026-05-01',
      1000,
      'out',
      'ケーブル',
      payload,
      ecDedupHash('amazon', '503-1', 1),
    )
    apply(db, [tag])
    expect(hashes()).toEqual(['書き直された値', ecDedupHash('amazon', '503-1', 1)])
  })

  it('マイナスで入った返品は、反対の向きのプラスに直す。仕訳の借方と貸方も入れ替わり、差し引きは変わらない', () => {
    const { db, add, hashes } = setup()
    db.exec(`
      insert into fiscal_years (id, start_date, end_date, status, created_at) values (1, '2026-01-01', '2026-12-31', 'open', 'x');
      insert into account_categories (id, report_type, section, name) values (1, 'PL', '経費', '経費'), (2, 'BS', '負債', '負債');
      insert into statement_items (id, category_id, name) values (1, 1, '消耗品費'), (2, 2, '未払金');
      insert into accounts (id, statement_item_id, name, normal_balance, created_at, updated_at) values (1, 1, '消耗品費', 'debit', 'x', 'x'), (2, 2, '未払金', 'credit', 'x', 'x');
      insert into journal_entries (id, fiscal_year_id, entry_date, source, status, created_at, updated_at) values (1, 1, '2026-05-08', 'import', 'confirmed', 'x', 'x');
      insert into journal_lines (entry_id, line_no, side, account_id, amount, tax_amount) values (1, 1, 'credit', 2, -33000, null), (1, 2, 'debit', 1, -33000, -3000);
    `)
    add.run(1, 'ufj-1', '2026-05-08', -33_000, 'out', 'ヨドバシカメラ 返品', '[]', 'x')
    apply(db, [tag])
    expect(db.prepare('select amount, direction from raw_transactions').raw().all()).toEqual([
      [33_000, 'in'],
    ])
    expect(
      db
        .prepare('select line_no, side, amount, tax_amount from journal_lines order by line_no')
        .raw()
        .all(),
    ).toEqual([
      [1, 'debit', 33_000, null],
      [2, 'credit', 33_000, 3000],
    ])
    expect(hashes()).toEqual(
      withDedupHashes([
        {
          txnDate: '2026-05-08',
          amount: 33_000,
          direction: 'in',
          description: 'ヨドバシカメラ 返品',
          rawPayload: '',
        },
      ]).map((r) => r.dedupHash),
    )
  })
})
