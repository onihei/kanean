import type {
  ClosingCheck,
  OpeningBalancesResponse,
  OpeningShift,
  SetPayeeRatio,
  UpsertProrationSetting,
} from '@kanean/shared'
import { Hono } from 'hono'
import type { DbRouter } from '../../db/router.js'
import type { BookVariables } from '../../books/middleware.js'
import {
  copyPriorProration,
  deleteProrationSetting,
  postProration,
  prorationSetup,
  setPayeeRatio,
  upsertProrationSetting,
} from '../../proration/proration.js'
import { postAllowance } from '../../closing/allowance.js'
import { postConsumptionAccrual } from '../../closing/consumptionTax.js'
import { setClosingCheck } from '../../closing/checks.js'
import { closingStatus } from '../../closing/status.js'
import { postStock } from '../../closing/stock.js'
import {
  isOpeningBalanceProvisional,
  listOpeningBalances,
  listBalanceSheetAccounts,
  listBalanceSheetSubAccounts,
  openingBalanceTotals,
  upsertOpeningBalance,
  deleteOpeningBalance,
  shiftOpening,
  type UpsertOpeningBalanceInput,
} from '../../closing/openingBalances.js'
import { previewCapitalTransfer } from '../../closing/capitalTransfer.js'
import {
  executeRollover,
  openingEdits,
  reopenFiscalYear,
  rolloverPrecheck,
} from '../../closing/rollover.js'
import { bookHelpers, intParam } from '../helpers.js'

/**
 * 決算のルート（決算の手順・棚卸・貸倒引当金・消費税の未払計上・家事按分・開始残高・元入金振替・年度の締め）。
 */
export function closingRoutes(router: DbRouter): Hono<{ Variables: BookVariables }> {
  const app = new Hono<{ Variables: BookVariables }>()
  const { dbOf, withYearOrNull, requireYear, requireOpenYear } = bookHelpers(router)

  // 決算の手順（どこまで済んだか）。
  app.get('/closing/status', (c) =>
    c.json({ status: withYearOrNull(c, (db, fyId) => closingStatus(db, fyId)) }),
  )
  // 帳簿からは判断できない項目に、確かめた印を付ける・外す。
  app.post('/closing/checks', async (c) => {
    const body = (await c.req.json().catch(() => null)) as {
      check?: ClosingCheck
      done?: boolean
    } | null
    if (!body?.check || typeof body.done !== 'boolean')
      return c.json({ error: 'check と done が必要' }, 400)
    const { db, fyId } = requireOpenYear(c)
    setClosingCheck(db, fyId, body.check, body.done)
    return c.json({ ok: true })
  })
  // 棚卸。期末に数えた在庫の額から、期首・期末の棚卸高の仕訳を入れ替える。
  app.post('/closing/stock', async (c) => {
    const body = (await c.req.json().catch(() => null)) as {
      items?: { accountId: number; amount: number }[]
    } | null
    if (!Array.isArray(body?.items)) return c.json({ error: 'items が必要' }, 400)
    const { db, fyId } = requireOpenYear(c)
    const stock = postStock(db, fyId, body.items)
    // 期首も期末も0円なら仕訳は残らないので、数えたことを印で残す。
    setClosingCheck(db, fyId, 'stock', true)
    return c.json({ stock })
  })
  // 貸倒引当金。去年の分を収入に戻し、provide なら今年の分を経費にする。
  app.post('/closing/allowance', async (c) => {
    const body = (await c.req.json().catch(() => null)) as { provide?: boolean } | null
    if (typeof body?.provide !== 'boolean') return c.json({ error: 'provide が必要' }, 400)
    const { db, fyId } = requireOpenYear(c)
    postAllowance(db, fyId, body.provide)
    return c.json({ ok: true })
  })
  // 消費税を未払に計上して、今年の経費にする（accrue=false で取り消す）。
  app.post('/closing/consumption-tax', async (c) => {
    const body = (await c.req.json().catch(() => null)) as { accrue?: boolean } | null
    if (typeof body?.accrue !== 'boolean') return c.json({ error: 'accrue が必要' }, 400)
    const { db, fyId } = requireOpenYear(c)
    postConsumptionAccrual(db, fyId, body.accrue)
    return c.json({ ok: true })
  })

  // 家事按分。
  app.get('/proration', (c) =>
    c.json({ proration: withYearOrNull(c, (db, fyId) => prorationSetup(db, fyId)) }),
  )
  app.post('/proration/settings', async (c) => {
    const body = (await c.req.json().catch(() => null)) as UpsertProrationSetting | null
    if (!body?.accountId) return c.json({ error: 'accountId が必要' }, 400)
    const { db, fyId } = requireOpenYear(c)
    return c.json({ id: upsertProrationSetting(db, { ...body, fiscalYearId: fyId }) })
  })
  app.delete('/proration/settings/:id', (c) => {
    const id = intParam(c)
    if (id == null) return c.json({ error: 'id が不正' }, 400)
    const { db, fyId } = requireOpenYear(c)
    deleteProrationSetting(db, fyId, id)
    return c.json({ ok: true })
  })
  // 支払先だけの割合（businessRatio=null で科目の割合に戻す）。
  app.put('/proration/settings/:id/payee', async (c) => {
    const id = intParam(c)
    const body = (await c.req.json().catch(() => null)) as Partial<SetPayeeRatio> | null
    if (id == null || !body || body.businessRatio === undefined)
      return c.json({ error: 'id と businessRatio が必要' }, 400)
    const { db, fyId } = requireOpenYear(c)
    setPayeeRatio(db, fyId, id, {
      counterpartyId: body.counterpartyId ?? null,
      description: body.description ?? null,
      businessRatio: body.businessRatio,
    })
    return c.json({ ok: true })
  })
  app.post('/proration/copy-prior', (c) => {
    const { db, fyId } = requireOpenYear(c)
    copyPriorProration(db, fyId)
    return c.json({ ok: true })
  })
  app.post('/proration/post', (c) => {
    const { db, fyId } = requireOpenYear(c)
    return c.json({ result: postProration(db, fyId) })
  })

  // --- 決算整理（開始残高・元入金振替。roadmap Phase4・accounting-spec §1.3） ----
  // 開始残高（青色決算書4ページ目 貸借の期首列を実値で駆動）。
  app.get('/opening-balances', (c) => {
    const opening = withYearOrNull(c, (db, fyId) => ({
      balances: listOpeningBalances(db, fyId),
      accounts: listBalanceSheetAccounts(db, fyId),
      subAccounts: listBalanceSheetSubAccounts(db, fyId),
      provisional: isOpeningBalanceProvisional(db, fyId),
    })) ?? { balances: [], accounts: [], subAccounts: [], provisional: false }
    return c.json({
      ...opening,
      totals: openingBalanceTotals(opening.balances),
    } satisfies OpeningBalancesResponse)
  })
  app.post('/opening-balances', async (c) => {
    const body = (await c.req.json().catch(() => null)) as Omit<
      UpsertOpeningBalanceInput,
      'fiscalYearId'
    > | null
    if (!body?.accountId) return c.json({ error: 'accountId が必要' }, 400)
    const { db, fyId } = requireOpenYear(c)
    return c.json({ id: upsertOpeningBalance(db, { ...body, fiscalYearId: fyId }) })
  })
  app.post('/opening-balances/shift', async (c) => {
    const body = (await c.req.json().catch(() => null)) as {
      shifts?: OpeningShift[]
      exact?: boolean
    } | null
    if (!Array.isArray(body?.shifts)) return c.json({ error: 'shifts が必要' }, 400)
    const { db, fyId } = requireOpenYear(c)
    const shifts = body.shifts.map(({ accountId, subAccountId, delta }) => ({
      accountId,
      subAccountId: subAccountId ?? null,
      delta,
    }))
    return c.json({ shifts: shiftOpening(db, fyId, shifts, body.exact === true) })
  })
  app.delete('/opening-balances/:id', (c) => {
    const id = intParam(c)
    if (id == null) return c.json({ error: 'id が不正' }, 400)
    deleteOpeningBalance(dbOf(c), id)
    return c.json({ ok: true })
  })
  // 元入金振替プレビュー（計算のみ・起票しない。legalRisk:high＝税理士サインオフ前）。
  app.get('/closing/capital-transfer/preview', (c) => {
    const { db, fyId } = requireYear(c)
    return c.json({ preview: previewCapitalTransfer(db, fyId) })
  })
  // 繰越前の警告（read-only）。当期に未処理のまま残る取込明細の件数。繰越はブロックしない。
  app.get('/closing/rollover/precheck', (c) => {
    const { db, fyId } = requireYear(c)
    return c.json(rolloverPrecheck(db, fyId))
  })
  // 年度を締める（翌年度の開始残高を確定する。legalRisk:high＝明示確認 {confirm:true} 必須）。
  app.post('/closing/rollover', async (c) => {
    const body = (await c.req.json().catch(() => null)) as { confirm?: boolean } | null
    if (body?.confirm !== true)
      return c.json({ error: 'confirm:true が必要（年度繰越は確定操作）' }, 400)
    const { db, fyId } = requireOpenYear(c)
    return c.json({ result: executeRollover(db, fyId) })
  })
  // 締めを取り消す前の確認。手で直した、翌年度の開始残高（取り消すと元に戻る）。
  app.get('/closing/reopen/:id', (c) => {
    const id = intParam(c)
    if (id == null) return c.json({ error: 'id が不正' }, 400)
    return c.json({ edited: openingEdits(dbOf(c), id) })
  })
  // 締めの取消（翌年度は残り、その開始残高は暫定値に戻る）。
  app.post('/closing/reopen/:id', (c) => {
    const id = intParam(c)
    if (id == null) return c.json({ error: 'id が不正' }, 400)
    reopenFiscalYear(dbOf(c), id)
    return c.json({ ok: true })
  })

  return app
}
