import type {
  AttachmentMeta,
  AccountInput,
  CounterpartyInput,
  CsvReading,
  FiscalYearView,
  RegisteredService,
  RuleInput,
  RulePreviewInput,
  TaxCategory,
} from '@kanean/shared'
import { Hono, type Context } from 'hono'
import { eq } from 'drizzle-orm'
import { z } from 'zod'
import { forgetWatermarks } from '../../acquisition/watermark.js'
import { dataDir } from '../../config.js'
import type { DbRouter, DataDb } from '../../db/router.js'
import type { BookVariables } from '../../books/middleware.js'
import { journalLines, taxCategories } from '../../db/data/schema.js'
import { taxCategoryRank } from '../../db/data/seed.js'
import { openNextFiscalYear } from '../../closing/rollover.js'
import {
  createInitialFiscalYear,
  listFiscalYears,
  moveInitialFiscalYear,
  suggestInitialFiscalYear,
} from '../../fiscalYear/setup.js'
import { SERVICE_CATALOG } from '../../services/catalog.js'
import {
  createAccount,
  listAccounts,
  listStatementItems,
  setAccountActive,
  updateAccount,
} from '../../masters/accounts.js'
import {
  listServices,
  registerCsvService,
  registerService,
  type LinkedService,
} from '../../masters/services.js'
import {
  listCounterparties,
  createCounterparty,
  updateCounterparty,
  setCounterpartyActive,
} from '../../masters/counterparties.js'
import { mergeCounterparties } from '../../masters/mergeCounterparties.js'
import { getSeal, removeSeal, setSeal } from '../../masters/seal.js'
import {
  listSubAccounts,
  createSubAccount,
  getOrCreateCounterpartySubAccount,
  updateSubAccount,
  setSubAccountActive,
  type SubAccountInput,
  type SubAccountPatch,
} from '../../masters/subAccounts.js'
import { listImportFormats, updateImportFormat } from '../../masters/importFormats.js'
import { readCsv } from '../../import/detect.js'
import { layoutFrom } from '../../import/layout.js'
import {
  listDepartments,
  createDepartment,
  updateDepartment,
  setDepartmentActive,
} from '../../masters/departments.js'
import {
  listItems,
  createItem,
  updateItem,
  setItemActive,
  type ItemInput,
} from '../../masters/items.js'
import { listTags, createTag, deleteTag } from '../../masters/tags.js'
import {
  applyRule,
  createRule,
  deleteRule,
  listRules,
  orderRules,
  previewRule,
  setRuleActive,
  updateRule,
} from '../../journal/rules.js'
import { assignPayments } from '../../journal/reguess.js'
import {
  getBusinessSettings,
  updateBusinessSettings,
  type BusinessSettingsPatch,
} from '../../masters/businessSettings.js'
import { bookHelpers, intParam } from '../helpers.js'

/** 続きにする補助科目。null なら新しく作り、省くと同じ名前の補助科目を探す。 */
const continues = z.number().int().positive().nullish()
const serviceSchema = z.object({
  serviceKey: z.string(),
  name: z.string().nullish(),
  subAccountId: continues,
})
const csvServiceSchema = z.object({
  name: z.string(),
  kind: z.enum(['bank', 'card']),
  layout: z.unknown(),
  institution: z.string().nullish(),
  subAccountId: continues,
})

/**
 * マスタ系ルート（科目・年度・税区分・事業者設定・連携サービス・各種マスタ CRUD）。
 * issue #114 で api.ts から分割（ハンドラは逐語移動・挙動不変）。
 */
export function mastersRoutes(router: DbRouter): Hono<{ Variables: BookVariables }> {
  const app = new Hono<{ Variables: BookVariables }>()
  const { dbOf } = bookHelpers(router)

  /** 論理削除トグル（POST /:id/active {isActive}）。5マスタで一字一句同型だった（B8=#120）。 */
  const activeRoute = (
    path: string,
    setActive: (db: DataDb, id: number, isActive: boolean) => void,
  ): void => {
    app.post(path, async (c) => {
      const id = intParam(c)
      if (id == null) return c.json({ error: 'id が不正' }, 400)
      const body = (await c.req.json().catch(() => null)) as { isActive?: boolean } | null
      if (typeof body?.isActive !== 'boolean')
        return c.json({ error: 'isActive (boolean) が必要' }, 400)
      setActive(dbOf(c), id, body.isActive)
      return c.json({ ok: true })
    })
  }

  /**
   * 素直なマスタ CRUD の一括登録（B8=#120。取引先・部門・品目）:
   * GET 一覧（?includeInactive=1）/ POST 201 {id} / PUT /:id {ok} / POST /:id/active {ok}。
   * body 検証は「name 必須」で共通（メッセージ・ステータスは従来と同一。詳細検証はドメイン層）。
   * rules / sub-accounts は固有ルート・固有検証があるため対象外（tags は物理削除で別形）。
   */
  const masterCrud = <B extends { name?: string }>(spec: {
    path: string
    listKey: string
    list: (db: DataDb, includeInactive: boolean) => unknown
    create: (db: DataDb, body: B) => number
    update: (db: DataDb, id: number, body: B) => void
    setActive: (db: DataDb, id: number, isActive: boolean) => void
  }): void => {
    app.get(spec.path, (c) =>
      c.json({ [spec.listKey]: spec.list(dbOf(c), c.req.query('includeInactive') === '1') }),
    )
    app.post(spec.path, async (c) => {
      const body = (await c.req.json().catch(() => null)) as B | null
      if (!body?.name) return c.json({ error: 'name が必要' }, 400)
      return c.json({ id: spec.create(dbOf(c), body) }, 201)
    })
    app.put(`${spec.path}/:id`, async (c) => {
      const id = intParam(c)
      if (id == null) return c.json({ error: 'id が不正' }, 400)
      const body = (await c.req.json().catch(() => null)) as B | null
      if (!body?.name) return c.json({ error: 'name が必要' }, 400)
      spec.update(dbOf(c), id, body)
      return c.json({ ok: true })
    })
    activeRoute(`${spec.path}/:id/active`, spec.setActive)
  }

  // 勘定科目（標準の科目は名前と集計先を変えられない）。
  masterCrud<AccountInput>({
    path: '/accounts',
    listKey: 'accounts',
    list: listAccounts,
    create: createAccount,
    update: updateAccount,
    setActive: setAccountActive,
  })
  app.get('/statement-items', (c) => c.json({ statementItems: listStatementItems(dbOf(c)) }))

  // --- 事業者設定（business_settings 単一行。roadmap Phase4 各種設定） -----------
  app.get('/business-settings', (c) => c.json({ settings: getBusinessSettings(dbOf(c)) }))
  app.put('/business-settings', async (c) => {
    const body = (await c.req.json().catch(() => null)) as BusinessSettingsPatch | null
    if (!body || typeof body !== 'object') return c.json({ error: 'リクエストボディが不正' }, 400)
    updateBusinessSettings(dbOf(c), body)
    return c.json({ settings: getBusinessSettings(dbOf(c)) })
  })

  // 請求書などに載せる、角印・ロゴの画像。画像そのものは /attachments/:id/download で返す。
  app.get('/business-settings/seal', (c) =>
    c.json({ seal: getSeal(dbOf(c)) } satisfies { seal: AttachmentMeta | null }),
  )
  app.put('/business-settings/seal', async (c) => {
    const bytes = Buffer.from(await c.req.arrayBuffer())
    return c.json({
      seal: await setSeal(dbOf(c), c.get('bookId'), {
        fileName: c.req.query('fileName') ?? '',
        contentType: c.req.header('content-type') ?? '',
        bytes,
      }),
    })
  })
  app.delete('/business-settings/seal', (c) => {
    removeSeal(dbOf(c), c.get('bookId'))
    return c.json({ ok: true })
  })

  app.get('/fiscal-years', (c) =>
    c.json({ fiscalYears: listFiscalYears(dbOf(c)) } satisfies { fiscalYears: FiscalYearView[] }),
  )

  // 初回セットアップの推奨年度（1〜4月は前年・それ以外は当年）。サーバ時刻を正とする。
  app.get('/fiscal-years/suggested', (c) => c.json({ year: suggestInitialFiscalYear(new Date()) }))

  // 初回の会計年度を明示作成（暦年1本・open）。CSV先頭行からの自動確定は廃止。既存があれば 400。
  app.post('/fiscal-years', async (c) => {
    const body = (await c.req.json().catch(() => null)) as { year?: number } | null
    if (!body || typeof body.year !== 'number') return c.json({ error: 'year（西暦）が必要' }, 400)
    const { id } = createInitialFiscalYear(dbOf(c), body.year)
    return c.json({ fiscalYear: listFiscalYears(dbOf(c)).find((y) => y.id === id) })
  })
  // 始める年度をまちがえたとき、何も入れていない最初の年度を、別の年にする。
  app.put('/fiscal-years/initial', async (c) => {
    const body = (await c.req.json().catch(() => null)) as { year?: number } | null
    if (!body || typeof body.year !== 'number') return c.json({ error: 'year（西暦）が必要' }, 400)
    moveInitialFiscalYear(dbOf(c), body.year)
    forgetWatermarks(dataDir(), c.get('bookId'))
    return c.json({ ok: true })
  })
  // 次の会計年度を始める（直前の年度は締めなくてよい。開始残高は締めるまで暫定値）。
  app.post('/fiscal-years/next', (c) => {
    const { id } = openNextFiscalYear(dbOf(c))
    return c.json({ fiscalYear: listFiscalYears(dbOf(c)).find((y) => y.id === id) })
  })

  app.get('/tax-categories', (c) => {
    const db = dbOf(c)
    const used = new Set(
      db
        .selectDistinct({ id: journalLines.taxCategoryId })
        .from(journalLines)
        .all()
        .map((l) => l.id),
    )
    const rows = db
      .select({
        id: taxCategories.id,
        code: taxCategories.code,
        label: taxCategories.label,
        taxability: taxCategories.taxability,
        direction: taxCategories.direction,
        rate: taxCategories.rate,
        adjustment: taxCategories.adjustment,
        simplifiedCategory: taxCategories.simplifiedCategory,
      })
      .from(taxCategories)
      .where(eq(taxCategories.isActive, true))
      .all()
      .sort((a, b) => taxCategoryRank(a.code) - taxCategoryRank(b.code))
      .map((t) => ({ ...t, used: used.has(t.id) }))
    return c.json({ taxCategories: rows } satisfies { taxCategories: TaxCategory[] })
  })

  // 連携サービス（口座マスタをカタログ駆動に拡張）。登録で補助科目を自動作成し、取込・仕訳確認をサービス毎に行う。
  app.get('/services/catalog', (c) => c.json({ catalog: SERVICE_CATALOG }))
  app.get('/services', (c) =>
    c.json({ services: listServices(dbOf(c), c.req.query('includeInactive') === '1') }),
  )
  /** 口座を足す。前に取り込んだ明細にこの口座への支払いがあれば、科目を入れる。 */
  const addService = (db: DataDb, register: (db: DataDb) => LinkedService): RegisteredService => {
    const before = new Set(listSubAccounts(db, { includeInactive: true }).map((s) => s.id))
    const service = register(db)
    return {
      service,
      continued: before.has(service.subAccountId),
      assigned: assignPayments(db, service.subAccountId),
    }
  }
  app.post('/services', async (c) => {
    const body = serviceSchema.safeParse(await c.req.json().catch(() => null))
    if (!body.success) return c.json({ error: 'serviceKey が必要' }, 400)
    return c.json(
      addService(dbOf(c), (db) => registerService(db, body.data)),
      201,
    )
  })
  // アプリが読み方を持たない銀行・カードを、CSV の読み方と一緒に登録する。
  app.post('/services/csv', async (c) => {
    const body = csvServiceSchema.safeParse(await c.req.json().catch(() => null))
    if (!body.success) return c.json({ error: 'name と kind（bank / card）が必要' }, 400)
    return c.json(
      addService(dbOf(c), (db) => registerCsvService(db, body.data)),
      201,
    )
  })

  // --- マスタ管理（取引先・補助科目・部門・品目・タグ。roadmap Phase1） -------
  // 削除は論理削除（POST /:id/active {isActive}）。物理削除はタグのみ。

  // 取引先（counterparties）。
  masterCrud<CounterpartyInput>({
    path: '/counterparties',
    listKey: 'counterparties',
    list: listCounterparties,
    create: createCounterparty,
    update: updateCounterparty,
    setActive: setCounterpartyActive,
  })
  // 2つに分かれて登録された同じ取引先を、1つにまとめる。
  app.post('/counterparties/:id/merge', async (c) => {
    const id = intParam(c)
    const body = (await c.req.json().catch(() => null)) as { into?: unknown } | null
    if (id == null || !Number.isInteger(body?.into)) return c.json({ error: 'into が必要' }, 400)
    mergeCounterparties(dbOf(c), id, body!.into as number)
    return c.json({ ok: true })
  })

  // 補助科目（sub_accounts）。?accountId= でその勘定配下のみ。
  app.get('/sub-accounts', (c) => {
    const accountId = c.req.query('accountId')
    return c.json({
      subAccounts: listSubAccounts(dbOf(c), {
        accountId: accountId ? Number(accountId) : undefined,
        includeInactive: c.req.query('includeInactive') === '1',
      }),
    })
  })
  app.post('/sub-accounts', async (c) => {
    const body = (await c.req.json().catch(() => null)) as SubAccountInput | null
    if (!body?.accountId || !body?.name) return c.json({ error: 'accountId と name が必要' }, 400)
    return c.json({ id: createSubAccount(dbOf(c), body) }, 201)
  })
  // 取引先別の補助科目を get-or-create（開始残高から売掛/買掛の取引先別繰越を作る導線。請求書起票と同じ補助科目に収束）。
  app.post('/sub-accounts/by-counterparty', async (c) => {
    const body = (await c.req.json().catch(() => null)) as {
      accountId?: number
      counterpartyId?: number
    } | null
    if (!body?.accountId || !body?.counterpartyId)
      return c.json({ error: 'accountId と counterpartyId が必要' }, 400)
    return c.json({
      id: getOrCreateCounterpartySubAccount(dbOf(c), body.accountId, body.counterpartyId),
    })
  })
  app.patch('/sub-accounts/:id', async (c) => {
    const id = intParam(c)
    if (id == null) return c.json({ error: 'id が不正' }, 400)
    const body = (await c.req.json().catch(() => null)) as SubAccountPatch | null
    if (!body || typeof body !== 'object') return c.json({ error: 'JSON body が必要' }, 400)
    updateSubAccount(dbOf(c), id, body)
    return c.json({ ok: true })
  })
  activeRoute('/sub-accounts/:id/active', setSubAccountActive)

  // 一覧に無い銀行・カードの CSV の読み方（csv-format §8）。登録は POST /services/csv。
  app.get('/import-formats', (c) => c.json({ formats: listImportFormats(dbOf(c)) }))
  // CSV（body）を試しに読む。?layout= に読み方の JSON を渡さなければ、中身から推測する。
  app.post('/import-formats/read', async (c) => {
    const layout = c.req.query('layout')
    return c.json(
      readCsv(
        Buffer.from(await c.req.arrayBuffer()),
        layout === undefined ? null : layoutFrom(JSON.parse(layout)),
      ) satisfies CsvReading,
    )
  })
  app.patch('/import-formats/:id', async (c) => {
    const id = intParam(c)
    if (id == null) return c.json({ error: 'id が不正' }, 400)
    const body = (await c.req.json().catch(() => null)) as {
      name?: string
      layout?: unknown
    } | null
    if (!body || typeof body !== 'object') return c.json({ error: 'JSON body が必要' }, 400)
    updateImportFormat(dbOf(c), id, { name: body.name, layout: body.layout })
    return c.json({ ok: true })
  })

  // 部門（departments）。ドメイン層の入出力が name 文字列なのでここで詰め替える。
  masterCrud<{ name?: string }>({
    path: '/departments',
    listKey: 'departments',
    list: listDepartments,
    create: (db, body) => createDepartment(db, body.name ?? ''),
    update: (db, id, body) => updateDepartment(db, id, body.name ?? ''),
    setActive: setDepartmentActive,
  })

  // 品目（items）。
  masterCrud<ItemInput>({
    path: '/items',
    listKey: 'items',
    list: listItems,
    create: createItem,
    update: updateItem,
    setActive: setItemActive,
  })

  // タグ（tags）。物理削除。
  app.get('/tags', (c) => c.json({ tags: listTags(dbOf(c)) }))
  app.post('/tags', async (c) => {
    const body = (await c.req.json().catch(() => null)) as { name?: string } | null
    if (!body?.name) return c.json({ error: 'name が必要' }, 400)
    return c.json({ id: createTag(dbOf(c), body.name) }, 201)
  })
  app.delete('/tags/:id', (c) => {
    const id = intParam(c)
    if (id == null) return c.json({ error: 'id が不正' }, 400)
    deleteTag(dbOf(c), id)
    return c.json({ ok: true })
  })

  // 自動仕訳ルール（auto_journal_rules）。取込明細の相手科目を決める条件。
  const ruleBody = async (c: Context): Promise<RuleInput | null> => {
    const body = (await c.req.json().catch(() => null)) as RuleInput | null
    return typeof body?.resultAccountId === 'number' ? body : null
  }
  app.get('/rules', (c) => c.json({ rules: listRules(dbOf(c)) }))
  app.post('/rules', async (c) => {
    const body = await ruleBody(c)
    if (!body) return c.json({ error: 'resultAccountId が必要' }, 400)
    return c.json({ id: createRule(dbOf(c), body) }, 201)
  })
  app.post('/rules/preview', async (c) => {
    const body = (await c.req.json().catch(() => null)) as RulePreviewInput | null
    if (!body) return c.json({ error: '条件が必要' }, 400)
    return c.json({ preview: previewRule(dbOf(c), body) })
  })
  app.put('/rules/order', async (c) => {
    const body = (await c.req.json().catch(() => null)) as { ids?: number[] } | null
    if (!Array.isArray(body?.ids)) return c.json({ error: 'ids が必要' }, 400)
    orderRules(dbOf(c), body.ids)
    return c.json({ ok: true })
  })
  app.put('/rules/:id', async (c) => {
    const id = intParam(c)
    if (id == null) return c.json({ error: 'id が不正' }, 400)
    const body = await ruleBody(c)
    if (!body) return c.json({ error: 'resultAccountId が必要' }, 400)
    updateRule(dbOf(c), id, body)
    return c.json({ ok: true })
  })
  app.post('/rules/:id/apply', (c) => {
    const id = intParam(c)
    if (id == null) return c.json({ error: 'id が不正' }, 400)
    return c.json({ applied: applyRule(dbOf(c), id) })
  })
  activeRoute('/rules/:id/active', setRuleActive)
  app.delete('/rules/:id', (c) => {
    const id = intParam(c)
    if (id == null) return c.json({ error: 'id が不正' }, 400)
    deleteRule(dbOf(c), id)
    return c.json({ ok: true })
  })

  return app
}
