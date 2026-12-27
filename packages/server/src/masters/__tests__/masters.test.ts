import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { eq } from 'drizzle-orm'
import { DbRouter, type DataDb } from '../../db/router.js'
import { seedDataPlane } from '../../db/data/seed.js'
import { accounts, entryTags, fiscalYears, taxCategories } from '../../db/data/schema.js'
import { createManualEntry } from '../../journal/manualEntry.js'
import { getEntry, deleteEntry } from '../../journal/entries.js'
import {
  listCounterparties,
  createCounterparty,
  updateCounterparty,
  setCounterpartyActive,
  getCounterparty,
} from '../counterparties.js'
import {
  listSubAccounts,
  createSubAccount,
  getOrCreateCounterpartySubAccount,
  updateSubAccount,
  setSubAccountActive,
} from '../subAccounts.js'
import {
  listDepartments,
  createDepartment,
  updateDepartment,
  setDepartmentActive,
} from '../departments.js'
import { listItems, createItem, updateItem, setItemActive } from '../items.js'
import { listTags, createTag, deleteTag } from '../tags.js'
import { getBusinessSettings, updateBusinessSettings } from '../businessSettings.js'

let tmp: string
const USER = 'u_masters'

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kanean-masters-'))
  process.env.DATA_DIR = tmp
})
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }))

function accId(db: DataDb, name: string): number {
  return db.select().from(accounts).where(eq(accounts.name, name)).all()[0].id
}

function setup(): { db: DataDb; fyId: number } {
  const db = new DbRouter().bookDb(USER)
  seedDataPlane(db)
  const fy = db
    .insert(fiscalYears)
    .values({
      startDate: '2026-01-01',
      endDate: '2026-12-31',
      status: 'open',
      createdAt: '2026-01-01T00:00:00Z',
    })
    .returning()
    .all()[0]
  return { db, fyId: fy.id }
}

describe('取引先（counterparties）CRUD', () => {
  it('作成・一覧（有効のみ）・更新・登録番号検証', () => {
    const { db } = setup()
    const id = createCounterparty(db, {
      name: '青葉商事株式会社',
      invoiceRegNo: 'T1234567890123',
      honorific: '御中',
    })
    expect(getCounterparty(db, id).invoiceRegNo).toBe('T1234567890123')
    expect(listCounterparties(db).map((c) => c.name)).toEqual(['青葉商事株式会社'])

    // 部分更新: name と invoiceRegNo のみ送る → honorific は維持（消失しない）。
    updateCounterparty(db, id, { name: '青葉商事（株）', invoiceRegNo: null })
    expect(getCounterparty(db, id).name).toBe('青葉商事（株）')
    expect(getCounterparty(db, id).invoiceRegNo).toBeNull()
    expect(getCounterparty(db, id).honorific).toBe('御中')
  })

  it('名称必須・登録番号フォーマット不正は拒否', () => {
    const { db } = setup()
    expect(() => createCounterparty(db, { name: '  ' })).toThrow(/取引先名/)
    expect(() => createCounterparty(db, { name: 'A', invoiceRegNo: 'T123' })).toThrow(/登録番号/)
  })

  it('登録番号と郵便番号は書き方を揃える。支払条件は月と日の数だけ受け付ける', () => {
    const { db } = setup()
    const id = createCounterparty(db, {
      name: 'A',
      invoiceRegNo: 'Ｔ1234-567890123',
      zip: '２２０００１２',
      paymentTermMonth: '1',
      paymentTermDay: '31',
    })
    expect(getCounterparty(db, id)).toMatchObject({
      invoiceRegNo: 'T1234567890123',
      zip: '220-0012',
      paymentTermMonth: '1',
      paymentTermDay: '31',
    })
    expect(() => updateCounterparty(db, id, { name: 'A', zip: '22' })).toThrow(/郵便番号/)
    expect(() => updateCounterparty(db, id, { name: 'A', paymentTermDay: '月末' })).toThrow(
      /支払条件の日/,
    )
  })

  it('論理削除（無効化）で既定一覧から外れ、includeInactive で復活可能', () => {
    const { db } = setup()
    const id = createCounterparty(db, { name: 'A社' })
    setCounterpartyActive(db, id, false)
    expect(listCounterparties(db)).toHaveLength(0)
    expect(listCounterparties(db, true)).toHaveLength(1)
    setCounterpartyActive(db, id, true)
    expect(listCounterparties(db)).toHaveLength(1)
  })
})

describe('補助科目（sub_accounts）CRUD', () => {
  it('勘定配下に作成・accountId 絞り込み・親勘定は更新で不変', () => {
    // 普通預金には標準シードの補助科目があるため、作成した補助科目を id で特定して検証する。
    const { db } = setup()
    const bank = accId(db, '普通預金')
    const sales = accId(db, '売上高')
    const sub = createSubAccount(db, { accountId: bank, name: 'UFJ普通' })
    createSubAccount(db, { accountId: sales, name: '物販' })

    expect(listSubAccounts(db, { accountId: bank }).find((s) => s.id === sub)?.name).toBe('UFJ普通')
    expect(listSubAccounts(db, { accountId: sales }).some((s) => s.id === sub)).toBe(false)

    updateSubAccount(db, sub, { name: 'UFJ普通（改）' })
    const row = listSubAccounts(db, { accountId: bank }).find((s) => s.id === sub)!
    expect(row.name).toBe('UFJ普通（改）')
    expect(row.accountId).toBe(bank) // 親勘定は不変
  })

  it('既定税区分・取引先の存在検証、無効化', () => {
    const { db } = setup()
    const bank = accId(db, '普通預金')
    const tc = db.select().from(taxCategories).all()[0].id
    const cp = createCounterparty(db, { name: '取引先X' })
    const sub = createSubAccount(db, {
      accountId: bank,
      name: '取引先X補助',
      defaultTaxCategoryId: tc,
      counterpartyId: cp,
    })
    updateSubAccount(db, sub, { name: '改名' }) // 名前だけを直しても、税区分と取引先は残る
    expect(listSubAccounts(db, { accountId: bank }).find((s) => s.id === sub)).toMatchObject({
      name: '改名',
      counterpartyId: cp,
      defaultTaxCategoryId: tc,
    })

    expect(() =>
      createSubAccount(db, { accountId: bank, name: 'NG', defaultTaxCategoryId: 99999 }),
    ).toThrow(/税区分/)
    expect(() =>
      createSubAccount(db, { accountId: bank, name: 'NG', counterpartyId: 99999 }),
    ).toThrow(/取引先/)
    expect(() => createSubAccount(db, { accountId: 99999, name: 'NG' })).toThrow(/勘定科目/)

    setSubAccountActive(db, sub, false)
    expect(listSubAccounts(db, { accountId: bank }).some((s) => s.id === sub)).toBe(false)
    expect(
      listSubAccounts(db, { accountId: bank, includeInactive: true }).some((s) => s.id === sub),
    ).toBe(true)
  })
})

describe('部門（departments）CRUD', () => {
  it('作成・更新・無効化', () => {
    const { db } = setup()
    const id = createDepartment(db, '営業部')
    expect(listDepartments(db).map((d) => d.name)).toEqual(['営業部'])
    updateDepartment(db, id, '第一営業部')
    expect(listDepartments(db)[0].name).toBe('第一営業部')
    expect(() => createDepartment(db, ' ')).toThrow(/部門名/)
    setDepartmentActive(db, id, false)
    expect(listDepartments(db)).toHaveLength(0)
  })
})

describe('品目（items）CRUD', () => {
  it('作成・税率/単価検証・無効化', () => {
    const { db } = setup()
    const id = createItem(db, {
      name: 'コンサル',
      unitPrice: 50000,
      taxRate: 10,
      withholding: true,
    })
    expect(listItems(db)[0].withholding).toBe(true)
    updateItem(db, id, { name: 'コンサルA', unitPrice: 60000, taxRate: 10 })
    expect(listItems(db)[0].name).toBe('コンサルA')

    expect(() => createItem(db, { name: 'NG', taxRate: 5 })).toThrow(/消費税率/)
    expect(() => createItem(db, { name: 'NG', unitPrice: -1 })).toThrow(/単価/)

    setItemActive(db, id, false)
    expect(listItems(db)).toHaveLength(0)
  })
})

describe('タグ（tags）CRUD', () => {
  it('作成は同名で冪等、削除は entry_tags 参照も外す', () => {
    const { db, fyId } = setup()
    const t1 = createTag(db, '経費精算')
    const t2 = createTag(db, '経費精算') // 同名 → 同 id
    expect(t1).toBe(t2)
    expect(listTags(db)).toHaveLength(1)

    // 仕訳へ付与してから削除 → entry_tags も消える。
    const entryId = createManualEntry(db, {
      fiscalYearId: fyId,
      entryDate: '2026-04-01',
      lines: [
        { side: 'debit', accountId: accId(db, '通信費'), amount: 1000 },
        { side: 'credit', accountId: accId(db, '現金'), amount: 1000 },
      ],
    })
    db.insert(entryTags).values({ entryId, tagId: t1 }).run()
    deleteTag(db, t1)
    expect(listTags(db)).toHaveLength(0)
    expect(db.select().from(entryTags).all()).toHaveLength(0)
  })

  it('タグ付与済みの仕訳も deleteEntry で削除できる（entry_tags を先に外す）', () => {
    const { db, fyId } = setup()
    const tag = createTag(db, '要確認')
    const entryId = createManualEntry(db, {
      fiscalYearId: fyId,
      entryDate: '2026-04-01',
      lines: [
        { side: 'debit', accountId: accId(db, '通信費'), amount: 1000 },
        { side: 'credit', accountId: accId(db, '現金'), amount: 1000 },
      ],
    })
    db.insert(entryTags).values({ entryId, tagId: tag }).run()
    // entry_tags の FK で落ちずに削除でき、付与も消える。
    expect(() => deleteEntry(db, entryId, '削除')).not.toThrow()
    expect(db.select().from(entryTags).all()).toHaveLength(0)
    expect(listTags(db)).toHaveLength(1) // タグ自体は残る
  })
})

describe('仕訳明細への配線（補助科目・取引先・部門が書き込まれ名称解決される）', () => {
  it('createManualEntry の明細に id を付与すると getEntry が名称付きで返す', () => {
    const { db, fyId } = setup()
    const bank = accId(db, '普通預金')
    const sub = createSubAccount(db, { accountId: bank, name: 'UFJ普通' })
    const cp = createCounterparty(db, { name: '青葉商事株式会社' })
    const dep = createDepartment(db, '営業部')

    const id = createManualEntry(db, {
      fiscalYearId: fyId,
      entryDate: '2026-05-01',
      description: '入金',
      lines: [
        {
          side: 'debit',
          accountId: bank,
          subAccountId: sub,
          counterpartyId: cp,
          departmentId: dep,
          amount: 30000,
        },
        { side: 'credit', accountId: accId(db, '売上高'), counterpartyId: cp, amount: 30000 },
      ],
    })

    const e = getEntry(db, id)
    const debit = e.lines.find((l) => l.side === 'debit')!
    expect(debit.subAccountName).toBe('UFJ普通')
    expect(debit.counterpartyName).toBe('青葉商事株式会社')
    expect(debit.departmentName).toBe('営業部')
    const credit = e.lines.find((l) => l.side === 'credit')!
    expect(credit.counterpartyName).toBe('青葉商事株式会社')
    expect(credit.departmentName).toBeNull()
  })
})

describe('事業者設定（business settings）configured', () => {
  it('未保存は configured=false、保存後は屋号が空でも configured=true', () => {
    const { db } = setup()
    // 1行も無い初期状態。
    expect(getBusinessSettings(db).configured).toBe(false)

    // 屋号なし（businessName を送らない）で業種だけ保存 → 行が作られ configured=true。
    updateBusinessSettings(db, { industry: 'ソフトウェア開発' })
    const s = getBusinessSettings(db)
    expect(s.configured).toBe(true)
    expect(s.businessName).toBeNull()
  })

  it('開業日は、実在する日付だけを受け付ける。空にすると消える', () => {
    const { db } = setup()
    updateBusinessSettings(db, { openedOn: '2026-10-05' })
    expect(getBusinessSettings(db).openedOn).toBe('2026-10-05')
    expect(() => updateBusinessSettings(db, { openedOn: '2026-02-30' })).toThrow('実在する日付')
    updateBusinessSettings(db, { openedOn: '' })
    expect(getBusinessSettings(db).openedOn).toBeNull()
  })

  it('evidenceCapture（電帳法・証憑保存）は既定 false で、更新でトグルできる', () => {
    const { db } = setup()
    expect(getBusinessSettings(db).evidenceCapture).toBe(false) // 既定OFF
    updateBusinessSettings(db, { evidenceCapture: true })
    expect(getBusinessSettings(db).evidenceCapture).toBe(true)
    updateBusinessSettings(db, { evidenceCapture: false })
    expect(getBusinessSettings(db).evidenceCapture).toBe(false)
  })
})

describe('取引先別補助科目（get-or-create・重複ガード）', () => {
  it('getOrCreateCounterpartySubAccount は取引先名で作成し、再呼び出しは同じ補助科目を返す', () => {
    const { db } = setup()
    const cpId = createCounterparty(db, { name: '青葉商事株式会社' })
    const arId = accId(db, '売掛金')
    const first = getOrCreateCounterpartySubAccount(db, arId, cpId)
    const sub = listSubAccounts(db, { accountId: arId }).find((s) => s.id === first)
    expect(sub).toMatchObject({ name: '青葉商事株式会社', counterpartyId: cpId })
    // 2回目は新規作成せず同一 id。
    expect(getOrCreateCounterpartySubAccount(db, arId, cpId)).toBe(first)
    expect(listSubAccounts(db, { accountId: arId })).toHaveLength(1)
  })

  it('createSubAccount は同一(勘定, 取引先)の二重作成を拒否（手動作成が自動作成と重複しない）', () => {
    const { db } = setup()
    const cpId = createCounterparty(db, { name: '青葉商事株式会社' })
    const arId = accId(db, '売掛金')
    getOrCreateCounterpartySubAccount(db, arId, cpId)
    expect(() =>
      createSubAccount(db, { accountId: arId, name: '別名でも不可', counterpartyId: cpId }),
    ).toThrow(/同じ取引先の補助科目/)
  })
})
