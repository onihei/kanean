import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DbRouter, migrateControlDb } from '../../db/router.js'
import { apiRoutes } from '../api.js'

/**
 * ルート台帳（issue #114 の分割の安全網）。
 *
 * api.ts をドメイン別サブルーターへ分割しても「公開しているルートの集合」が
 * 変わらないことを機械検証する。分割の各コミットはこのテストが green のまま進める。
 * ルートを意図して増減させたときだけ、この一覧を更新する（差分がレビューに見える）。
 */

let tmp: string
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kanean-routes-'))
  process.env.DATA_DIR = tmp
  migrateControlDb()
})
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }))

const ROUTES = [
  'DELETE /attachments/:id',
  'DELETE /business-settings/seal',
  'DELETE /entries/:id',
  'DELETE /filing/records/:id',
  'DELETE /fixed-assets/:id',
  'DELETE /fixed-assets/:id/disposal',
  'DELETE /fixed-assets/post-depreciation',
  'DELETE /imports/:id',
  'DELETE /journal-imports/:id',
  'DELETE /opening-balances/:id',
  'DELETE /proration/settings/:id',
  'DELETE /rules/:id',
  'DELETE /tags/:id',
  'GET /accounts',
  'GET /attachments/:id/download',
  'GET /audit-logs',
  'GET /business-settings',
  'GET /business-settings/seal',
  'GET /closing/capital-transfer/preview',
  'GET /closing/reopen/:id',
  'GET /closing/rollover/precheck',
  'GET /closing/status',
  'GET /counterparties',
  'GET /departments',
  'GET /documents',
  'GET /documents/:id',
  'GET /documents/:id/paper.pdf',
  'GET /documents/:id/payment',
  'GET /documents/due',
  'GET /documents/line-suggestions',
  'GET /documents/number',
  'GET /documents/prefill',
  'GET /drafts',
  'GET /drafts/count',
  'GET /entries',
  'GET /entries/:id',
  'GET /entries/:id/attachments',
  'GET /entries/recall',
  'GET /filing/instruction-sheet',
  'GET /filing/precheck',
  'GET /filing/records',
  'GET /fiscal-years',
  'GET /fiscal-years/suggested',
  'GET /fixed-assets',
  'GET /fixed-assets/:id/schedule',
  'GET /home',
  'GET /import-formats',
  'GET /imports',
  'GET /items',
  'GET /journal-imports',
  'GET /opening-balances',
  'GET /proration',
  'GET /raw-transactions',
  'GET /receivables/collection',
  'GET /reports/blue-statement',
  'GET /reports/breakdown/depreciation',
  'GET /reports/breakdown/monthly-sales-purchase',
  'GET /reports/breakdown/rent',
  'GET /reports/breakdown/salary',
  'GET /reports/breakdown/senju',
  'GET /reports/bs',
  'GET /reports/bs.csv',
  'GET /reports/comparison/bs',
  'GET /reports/comparison/bs.csv',
  'GET /reports/comparison/pl',
  'GET /reports/comparison/pl.csv',
  'GET /reports/comparison/trial-balance',
  'GET /reports/comparison/trial-balance.csv',
  'GET /reports/department-pl',
  'GET /reports/department-pl.csv',
  'GET /reports/department-trial-balance',
  'GET /reports/department-trial-balance.csv',
  'GET /reports/fixed-assets.csv',
  'GET /reports/journal.csv',
  'GET /reports/ledger/:accountId',
  'GET /reports/ledger/:accountId/csv',
  'GET /reports/monthly-trend',
  'GET /reports/monthly-trend.csv',
  'GET /reports/pl',
  'GET /reports/pl.csv',
  'GET /reports/reconciliation',
  'GET /reports/sub-ledger/:subAccountId',
  'GET /reports/sub-ledger/:subAccountId/csv',
  'GET /reports/tax-excluded-pl',
  'GET /reports/tax-excluded-pl.csv',
  'GET /reports/tax-sales',
  'GET /reports/tax-sales.csv',
  'GET /reports/trial-balance',
  'GET /reports/trial-balance.csv',
  'GET /rules',
  'GET /services',
  'GET /services/catalog',
  'GET /settlement/links',
  'GET /settlement/transfer-candidates',
  'GET /statement-items',
  'GET /sub-accounts',
  'GET /tags',
  'GET /tax-categories',
  'GET /tax-profile',
  'GET /tax-return/blue-deduction',
  'GET /tax-return/blue-statement',
  'GET /tax-return/blue-statement.pdf',
  'GET /tax-return/consumption',
  'GET /tax-return/consumption.pdf',
  'GET /tax-return/income-tax',
  'GET /tax-return/income-tax.pdf',
  'PATCH /import-formats/:id',
  'PATCH /lines/:lineId',
  'PATCH /sub-accounts/:id',
  'POST /accounts',
  'POST /accounts/:id/active',
  'POST /closing/allowance',
  'POST /closing/checks',
  'POST /closing/consumption-tax',
  'POST /closing/reopen/:id',
  'POST /closing/rollover',
  'POST /closing/stock',
  'POST /counterparties',
  'POST /counterparties/:id/active',
  'POST /counterparties/:id/merge',
  'POST /departments',
  'POST /departments/:id/active',
  'POST /documents',
  'POST /documents/:id/collect',
  'POST /documents/:id/issue',
  'POST /documents/:id/reopen',
  'POST /documents/:id/restore',
  'POST /documents/:id/uncollect',
  'POST /documents/:id/void',
  'POST /documents/check',
  'POST /documents/due',
  'POST /documents/preview',
  'POST /drafts/:id/duplicate',
  'POST /drafts/:id/settle',
  'POST /drafts/:id/split',
  'POST /entries',
  'POST /entries/:id/attachments',
  'POST /entries/:id/confirm',
  'POST /entries/:id/unconfirm',
  'POST /entries/bulk-edit',
  'POST /entries/bulk-revert',
  'POST /entries/confirm-batch',
  'POST /filing/records',
  'POST /filing/records/:id/attachments',
  'POST /fiscal-years',
  'POST /fiscal-years/next',
  'POST /fixed-assets',
  'POST /fixed-assets/:id/disposal',
  'POST /fixed-assets/:id/disposal/preview',
  'POST /fixed-assets/post-depreciation',
  'POST /fixed-assets/preview',
  'POST /import',
  'POST /import-formats/read',
  'POST /items',
  'POST /items/:id/active',
  'POST /journal-imports',
  'POST /journal-imports/preview',
  'POST /opening-balances',
  'POST /opening-balances/shift',
  'POST /proration/copy-prior',
  'POST /proration/post',
  'POST /proration/settings',
  'POST /raw-transactions/:id/ignore',
  'POST /raw-transactions/:id/restore',
  'POST /reports/reconciliation/:id/adopt',
  'POST /rules',
  'POST /rules/:id/active',
  'POST /rules/:id/apply',
  'POST /rules/preview',
  'POST /services',
  'POST /services/csv',
  'POST /settlement/link',
  'POST /settlement/unlink',
  'POST /sub-accounts',
  'POST /sub-accounts/:id/active',
  'POST /sub-accounts/by-counterparty',
  'POST /tags',
  'POST /tax-return/consumption/inputs',
  'POST /tax-return/expected-withholding',
  'POST /tax-return/income-tax/inputs',
  'POST /tax-return/withholding-sale',
  'PUT /accounts/:id',
  'PUT /business-settings',
  'PUT /business-settings/seal',
  'PUT /counterparties/:id',
  'PUT /departments/:id',
  'PUT /documents/:id',
  'PUT /entries/:id',
  'PUT /fiscal-years/initial',
  'PUT /fixed-assets/:id',
  'PUT /fixed-assets/:id/chosen-amount',
  'PUT /fixed-assets/:id/purchase',
  'PUT /fixed-assets/candidates/:entryId',
  'PUT /items/:id',
  'PUT /proration/settings/:id/payee',
  'PUT /rules/:id',
  'PUT /rules/order',
  'PUT /tax-profile',
] as const

describe('api ルート台帳', () => {
  it('method+path の集合が台帳と一致する', () => {
    const app = apiRoutes(new DbRouter())
    const actual = [
      ...new Set(app.routes.filter((r) => r.method !== 'ALL').map((r) => `${r.method} ${r.path}`)),
    ].sort()
    expect(actual).toEqual([...ROUTES])
  })

  it('「:id」の付くルートが先にあって、届かなくなっているルートが無い', () => {
    const routes = apiRoutes(new DbRouter()).routes.filter((r) => r.method !== 'ALL')
    const matches = (pattern: string, path: string): boolean => {
      const [a, b] = [pattern.split('/'), path.split('/')]
      return (
        a.length === b.length &&
        a.every((part, i) => part === b[i] || (part.startsWith(':') && !b[i].startsWith(':')))
      )
    }
    const hidden = routes.filter((r, i) =>
      routes
        .slice(0, i)
        .some(
          (before) =>
            before.method === r.method && before.path !== r.path && matches(before.path, r.path),
        ),
    )
    expect(hidden.map((r) => `${r.method} ${r.path}`)).toEqual([])
  })
})
