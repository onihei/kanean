import type { CsvLayout } from '@kanean/shared'
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { eq } from 'drizzle-orm'
import { DbRouter, type DataDb } from '../../db/router.js'
import { seedDataPlane } from '../../db/data/seed.js'
import { fiscalYears, accounts, importFormats, subAccounts } from '../../db/data/schema.js'
import { parseFile } from '../../import/dispatch.js'
import { importRows } from '../../import/importer.js'
import { parseBankUfj } from '../../import/parsers/banks.js'
import { journalizeBatch } from '../../journal/journalize.js'
import { listDrafts } from '../../journal/confirm.js'
import { registerCsvService, registerService, listServices } from '../services.js'
import { layoutOfFormat, listImportFormats, updateImportFormat } from '../importFormats.js'
import { createSubAccount, listSubAccounts, setSubAccountActive } from '../subAccounts.js'

let tmp: string
const USER = 'u_services'

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kanean-services-'))
  process.env.DATA_DIR = tmp
})
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }))

function accId(db: DataDb, name: string): number {
  return db.select().from(accounts).where(eq(accounts.name, name)).all()[0].id
}

function setup() {
  const router = new DbRouter()
  const db = router.bookDb(USER)
  seedDataPlane(db)
  db.insert(fiscalYears)
    .values({
      startDate: '2026-01-01',
      endDate: '2026-12-31',
      status: 'open',
      createdAt: '2026-01-01T00:00:00Z',
    })
    .run()
  const fy = db.select().from(fiscalYears).all()[0]
  return { router, db, fy }
}

describe('連携サービス登録（registerService）', () => {
  it('銀行サービス登録で普通預金配下に補助科目を自動作成し source_type/account_ref を紐付ける', () => {
    const { db } = setup()
    const svc = registerService(db, { serviceKey: 'bank_ufj', name: 'UFJ 五反田' })

    expect(svc.serviceKey).toBe('bank_ufj')
    expect(svc.accountRef).toBe('bank_ufj-1')
    expect(svc.accountName).toBe('普通預金')
    expect(svc.csv).toBe(true)

    const sub = db.select().from(subAccounts).where(eq(subAccounts.id, svc.subAccountId)).all()[0]
    expect(sub.name).toBe('UFJ 五反田')
    expect(sub.accountId).toBe(accId(db, '普通預金'))
    expect(sub.linkedAccountRef).toBe('bank_ufj-1')
    expect(sub.importSourceType).toBe('bank_ufj')
    expect(sub.isActive).toBe(true)
  })

  it('カードサービスは未払金配下・名称未指定はカタログ表示名を既定にする', () => {
    const { db } = setup()
    const svc = registerService(db, { serviceKey: 'card_mufg_visa' })
    expect(svc.accountName).toBe('未払金')
    expect(svc.name).toBe('三菱UFJ-VISA')
  })

  it('EC（amazon）は登録可だが csv=false（取込手段は別途）', () => {
    const { db } = setup()
    const svc = registerService(db, { serviceKey: 'amazon', name: 'Amazon' })
    expect(svc.kind).toBe('ec')
    expect(svc.csv).toBe(false)
    expect(svc.accountName).toBe('未払金')
  })

  it('同一サービスを複数登録でき account_ref は一意に採番される', () => {
    const { db } = setup()
    const a = registerService(db, { serviceKey: 'bank_ufj', name: 'UFJ 本店' })
    const b = registerService(db, { serviceKey: 'bank_ufj', name: 'UFJ 五反田' })
    expect(a.accountRef).toBe('bank_ufj-1')
    expect(b.accountRef).toBe('bank_ufj-2')
    expect(a.subAccountId).not.toBe(b.subAccountId)
  })

  it('2つ目の口座の呼び名を省くと、番号を付ける。同じ呼び名は付けさせない', () => {
    const { db } = setup()
    registerService(db, { serviceKey: 'bank_ufj' })
    expect(registerService(db, { serviceKey: 'bank_ufj' })).toMatchObject({
      name: '三菱UFJ銀行 2',
      accountRef: 'bank_ufj-2',
    })
    expect(() => registerService(db, { serviceKey: 'bank_ufj', name: '三菱ＵＦＪ銀行' })).toThrow(
      '普通預金にもうあります',
    )
  })

  it('未対応のサービスキーは拒否する', () => {
    const { db } = setup()
    expect(() => registerService(db, { serviceKey: 'unknown_bank' })).toThrow(
      /未対応の連携サービス/,
    )
  })
})

describe('前の会計ソフトから移した口座の続きにする', () => {
  const layout: CsvLayout = {
    header: ['日付', '内容', '出金', '入金', '残高'],
    roles: ['date', 'text', 'out', 'in', 'balance'],
    outValues: [],
  }
  const subs = (db: DataDb, account: string) =>
    listSubAccounts(db, { accountId: accId(db, account) }).map((s) => s.name)

  it('同じ名前の補助科目があれば、2つ目を作らない', () => {
    const { db } = setup()
    const moved = createSubAccount(db, { accountId: accId(db, '普通預金'), name: '三菱ＵＦＪ銀行' })
    expect(registerService(db, { serviceKey: 'bank_ufj' })).toMatchObject({
      subAccountId: moved,
      name: '三菱ＵＦＪ銀行',
      accountRef: 'bank_ufj-1',
    })
    const card = createSubAccount(db, { accountId: accId(db, '未払金'), name: '楽天カード' })
    expect(
      registerCsvService(db, { name: '', kind: 'card', layout, institution: '楽天カード' }),
    ).toMatchObject({ subAccountId: card, accountRef: 'format:1-1', label: '楽天カード' })
    expect(subs(db, '普通預金')).toEqual(['三菱ＵＦＪ銀行'])
    expect(subs(db, '未払金')).toEqual(['楽天カード'])
  })

  it('名前が違っても、選んだ補助科目の続きにできる。当座預金の口座も選べる', () => {
    const { db } = setup()
    const moved = createSubAccount(db, { accountId: accId(db, '当座預金'), name: '五反田支店' })
    expect(registerService(db, { serviceKey: 'bank_ufj', subAccountId: moved })).toMatchObject({
      subAccountId: moved,
      name: '五反田支店',
      accountName: '当座預金',
      kind: 'bank',
    })
    expect(() => registerService(db, { serviceKey: 'bank_shinsei', subAccountId: moved })).toThrow(
      '「五反田支店」は、もう明細を取り込む口座です',
    )
    expect(() =>
      registerService(db, {
        serviceKey: 'card_mufg_visa',
        subAccountId: createSubAccount(db, { accountId: accId(db, '普通預金'), name: '別の口座' }),
      }),
    ).toThrow('未払金にありません')
  })

  it('新しく作ると決めたら、同じ名前の補助科目とは別の呼び名にする', () => {
    const { db } = setup()
    createSubAccount(db, { accountId: accId(db, '普通預金'), name: '三菱UFJ銀行' })
    expect(registerService(db, { serviceKey: 'bank_ufj', subAccountId: null })).toMatchObject({
      name: '三菱UFJ銀行 2',
    })
    expect(() =>
      registerService(db, { serviceKey: 'bank_ufj', subAccountId: null, name: '三菱UFJ銀行' }),
    ).toThrow('別の呼び名を付けてください')
  })
})

describe('連携サービス一覧（listServices）と draft 件数', () => {
  it('登録済みサービスを列挙し、取込で生成された draft をサービス毎に数える', () => {
    const { router, db } = setup()
    const ufj = registerService(db, { serviceKey: 'bank_ufj', name: 'UFJ 普通' })
    registerService(db, { serviceKey: 'card_mufg_visa', name: 'UFJ-VISA' })

    // UFJ 口座に2明細を取込→draft化。
    const csv = [
      '"日付","摘要","摘要内容","支払い金額","預かり金額","差引残高"',
      '"2026/6/1","ﾃｽﾄ入金","","","100,000","100,000"',
      '"2026/6/2","ﾃｽﾄ出金","","30,000","","70,000"',
    ].join('\r\n')
    const batch = importRows(router, USER, {
      sourceType: 'bank_ufj',
      accountRef: ufj.accountRef,
      rows: parseBankUfj(csv).rows,
    })
    journalizeBatch(db, batch.batchId)

    const services = listServices(db)
    expect(services.map((s) => s.serviceKey).sort()).toEqual(['bank_ufj', 'card_mufg_visa'])
    const ufjView = services.find((s) => s.subAccountId === ufj.subAccountId)!
    expect(ufjView.draftCount).toBe(2)
    const cardView = services.find((s) => s.serviceKey === 'card_mufg_visa')!
    expect(cardView.draftCount).toBe(0)
  })

  it('使わなくした口座は、includeInactive のときだけ返す', () => {
    const { db } = setup()
    const ufj = registerService(db, { serviceKey: 'bank_ufj' })
    setSubAccountActive(db, ufj.subAccountId, false)
    expect(listServices(db)).toEqual([])
    expect(listServices(db, true)).toMatchObject([{ accountRef: ufj.accountRef, isActive: false }])
  })
})

describe('一覧に無い銀行・カードの登録（registerCsvService）', () => {
  const layout: CsvLayout = {
    header: ['日付', '内容', '出金', '入金', '残高'],
    roles: ['date', 'text', 'out', 'in', 'balance'],
    outValues: [],
  }

  it('読み方と口座を一緒に登録し、その読み方で取り込める', () => {
    const { db } = setup()
    const service = registerCsvService(db, { name: ' 青葉信用金庫 ', kind: 'bank', layout })
    expect(service).toMatchObject({
      serviceKey: 'format:1',
      accountRef: 'format:1-1',
      name: '青葉信用金庫',
      label: '青葉信用金庫',
      kind: 'bank',
      accountName: '普通預金',
      csv: true,
    })
    const csv = ['日付,内容,出金,入金,残高', '2026/05/01,振込,,1000,1000'].join('\n')
    expect(parseFile(layoutOfFormat(db, 1), Buffer.from(csv)).rows).toMatchObject([
      { amount: 1000, direction: 'in', balance: 1000 },
    ])
  })

  it('カードは未払金の下に作る。2つ目の口座は、同じ読み方のまま足せる', () => {
    const { db } = setup()
    registerCsvService(db, { name: '青葉カード', kind: 'card', layout })
    const second = registerService(db, { serviceKey: 'format:1', name: '青葉カード（家族）' })
    expect(second).toMatchObject({
      accountRef: 'format:1-2',
      name: '青葉カード（家族）',
      label: '青葉カード',
      kind: 'card',
      accountName: '未払金',
    })
    expect(listImportFormats(db)).toEqual([{ id: 1, name: '青葉カード' }])
  })

  it('名前の一覧から選んだ銀行・カードは、口座の呼び名を省ける。読み方には、選んだ名前を残す', () => {
    const { db } = setup()
    expect(
      registerCsvService(db, { name: '', kind: 'card', layout, institution: '楽天カード' }),
    ).toMatchObject({ name: '楽天カード', label: '楽天カード' })
    expect(
      registerCsvService(db, {
        name: '仕事用',
        kind: 'card',
        layout,
        institution: '三井住友カード',
      }),
    ).toMatchObject({ name: '仕事用', label: '三井住友カード' })
  })

  it('読み方が足りない・名前が空のときは、口座も作らない', () => {
    const { db } = setup()
    expect(() =>
      registerCsvService(db, {
        name: '青葉',
        kind: 'bank',
        layout: { ...layout, roles: ['date', 'text'] },
      }),
    ).toThrow('金額の列を選んでください')
    expect(() => registerCsvService(db, { name: '  ', kind: 'bank', layout })).toThrow('名前')
    expect(listServices(db)).toEqual([])
    expect(listImportFormats(db)).toEqual([])
  })

  it('読み方は後から直せる。壊れた読み方では取り込ませない', () => {
    const { db } = setup()
    registerCsvService(db, { name: '青葉信用金庫', kind: 'bank', layout })
    updateImportFormat(db, 1, {
      layout: { ...layout, roles: ['date', 'text', 'in', 'out', 'balance'] },
    })
    expect(layoutOfFormat(db, 1).roles).toEqual(['date', 'text', 'in', 'out', 'balance'])
    expect(listImportFormats(db)).toEqual([{ id: 1, name: '青葉信用金庫' }])
    expect(() => updateImportFormat(db, 1, { layout: { ...layout, roles: [] } })).toThrow(
      '選んでください',
    )
    expect(() => updateImportFormat(db, 9, { name: 'x' })).toThrow('見つかりません')
    db.update(importFormats).set({ layout: '{not json' }).run()
    expect(() => layoutOfFormat(db, 1)).toThrow('正しくありません')
  })
})

describe('listDrafts の subAccountId フィルタ（サービス毎の確認）', () => {
  it('指定サービスの取込元行(line_no=1)に紐づく draft のみ返す', () => {
    const { router, db, fy } = setup()
    const ufj = registerService(db, { serviceKey: 'bank_ufj', name: 'UFJ-A' })
    const ufj2 = registerService(db, { serviceKey: 'bank_ufj', name: 'UFJ-B' })

    const mk = (ref: string, amount: string) =>
      importRows(router, USER, {
        sourceType: 'bank_ufj',
        accountRef: ref,
        rows: parseBankUfj(
          [
            '"日付","摘要","摘要内容","支払い金額","預かり金額","差引残高"',
            `"2026/6/1","入金","","","${amount}","0"`,
          ].join('\r\n'),
        ).rows,
      })
    journalizeBatch(db, mk(ufj.accountRef, '100,000').batchId)
    journalizeBatch(db, mk(ufj2.accountRef, '200,000').batchId)

    expect(listDrafts(db, [fy.id])).toHaveLength(2)
    const onlyA = listDrafts(db, [fy.id], { subAccountId: ufj.subAccountId })
    expect(onlyA).toHaveLength(1)
    expect(onlyA[0].lines.find((l) => l.lineNo === 1)!.subAccountId).toBe(ufj.subAccountId)
    expect(listDrafts(db, [fy.id], { subAccountId: ufj2.subAccountId })).toHaveLength(1)
  })
})
