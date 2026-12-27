import type { ConsumptionInputsPatch, TaxProfilePatch, WithholdingSaleInput } from '@kanean/shared'
import { Hono } from 'hono'
import type { DbRouter, DataDb } from '../../db/router.js'
import type { BookVariables } from '../../books/middleware.js'
import { renderAoiroForm } from '../../pdf/aoiroForm.js'
import { UnsupportedFormYearError } from '../../pdf/assets.js'
import { renderKakuteiForm } from '../../pdf/kakuteiForm.js'
import { ConsumptionFormUnavailableError, renderShohiForm } from '../../pdf/shohiForm.js'
import { buildConsumptionTaxReturn, saveConsumptionInputs } from '../../taxreturn/consumptionTax.js'
import { buildBlueReturnSummary } from '../../taxreturn/blueReturn.js'
import { buildBlueStatementReport } from '../../taxreturn/blueStatement.js'
import {
  buildIncomeTaxReturn,
  upsertTaxReturnInputs,
  type TaxReturnInputsPatch,
} from '../../taxreturn/incomeTax.js'
import { taxProfile, updateTaxProfile } from '../../taxreturn/profile.js'
import { recordWithheldSale } from '../../taxreturn/withheldSale.js'
import { markExpectedWithholding } from '../../taxreturn/withheldTax.js'
import { bookHelpers, pdfResponse } from '../helpers.js'

/** 税務申告ルート（消費税・青色決算書・確定申告書と、官製様式に記入した PDF）。 */
export function taxReturnRoutes(router: DbRouter): Hono<{ Variables: BookVariables }> {
  const app = new Hono<{ Variables: BookVariables }>()
  const { dbOf, withYearOrNull, requireYear, requireOpenYear } = bookHelpers(router)

  /**
   * 様式 PDF の定型登録: 選んだ年度の内容を官製様式に記入し、inline PDF で返す。
   * 描画失敗は入力起因でない（テンプレート・フォント等）ので 500 を保つ。様式を持たない年分と、
   * 申告額を計算できない設定（免税・一般課税）は 422 で理由を返す。
   */
  const pdfReport = (
    path: string,
    filename: string,
    render: (db: DataDb, fyId: number) => Promise<Uint8Array>,
  ): void => {
    app.get(path, async (c) => {
      const { db, fyId } = requireYear(c)
      try {
        return pdfResponse(c, filename, await render(db, fyId))
      } catch (err) {
        const { message } = err as Error
        const expected =
          err instanceof UnsupportedFormYearError || err instanceof ConsumptionFormUnavailableError
        return expected
          ? c.json({ error: { code: 'form_unavailable', message } }, 422)
          : c.json({ error: message }, 500)
      }
    })
  }

  // 選んだ年度の申告のしかた（青色か白色か・消費税の計算方法など）。
  app.get('/tax-profile', (c) => c.json({ profile: withYearOrNull(c, taxProfile) ?? null }))
  app.put('/tax-profile', async (c) => {
    const body = (await c.req.json().catch(() => null)) as TaxProfilePatch | null
    if (!body || typeof body !== 'object') return c.json({ error: 'JSON body が必要' }, 400)
    const { db, fyId } = requireOpenYear(c)
    return c.json({ profile: updateTaxProfile(db, fyId, body) })
  })
  // 消費税及び地方消費税の申告額（簡易課税・2割特例・3割特例）。
  app.get('/tax-return/consumption', (c) => {
    const report = withYearOrNull(c, (db, fyId) => buildConsumptionTaxReturn(db, fyId))
    return c.json({ report: report ?? null })
  })
  app.post('/tax-return/consumption/inputs', async (c) => {
    const body = (await c.req.json().catch(() => null)) as ConsumptionInputsPatch | null
    if (!body || typeof body !== 'object') return c.json({ error: 'JSON body が必要' }, 400)
    const { db, fyId } = requireOpenYear(c)
    saveConsumptionInputs(db, fyId, body)
    return c.json({ ok: true })
  })
  pdfReport('/tax-return/consumption.pdf', '消費税及び地方消費税の申告書.pdf', renderShohiForm)
  // 青色申告特別控除㊹・所得金額㊺（青色決算書 損益。roadmap Phase4・税理士サインオフ前）。
  app.get('/tax-return/blue-deduction', (c) => {
    const report = withYearOrNull(c, (db, fyId) => buildBlueReturnSummary(db, fyId))
    return c.json({ report: report ?? null })
  })
  // 青色申告決算書（4ページ分のデータ。様式 PDF と同じ集計）。
  app.get('/tax-return/blue-statement', (c) =>
    c.json({ report: withYearOrNull(c, buildBlueStatementReport) ?? null }),
  )
  pdfReport('/tax-return/blue-statement.pdf', '青色申告決算書.pdf', renderAoiroForm)
  // 確定申告書 第一表・第二表（所得税。roadmap Phase4・担当human・税理士サインオフ前）。
  app.get('/tax-return/income-tax', (c) => {
    const report = withYearOrNull(c, (db, fyId) => buildIncomeTaxReturn(db, fyId))
    return c.json({ report: report ?? null })
  })
  pdfReport('/tax-return/income-tax.pdf', '確定申告書.pdf', renderKakuteiForm)
  app.post('/tax-return/income-tax/inputs', async (c) => {
    const body = (await c.req.json().catch(() => null)) as TaxReturnInputsPatch | null
    if (!body || typeof body !== 'object') return c.json({ error: 'JSON body が必要' }, 400)
    const { db, fyId } = requireOpenYear(c)
    upsertTaxReturnInputs(db, fyId, body)
    return c.json({ ok: true })
  })
  // 源泉徴収された売上と入金を記帳する（accounting-spec §5）。
  // 入金を待っている売上の仕訳に、引かれるはずの源泉徴収を入れる（入金より先に申告するとき）。
  app.post('/tax-return/expected-withholding', (c) => {
    const { db, fyId } = requireOpenYear(c)
    return c.json({ logIds: markExpectedWithholding(db, fyId) })
  })

  app.post('/tax-return/withholding-sale', async (c) => {
    const body = (await c.req.json().catch(() => null)) as WithholdingSaleInput | null
    if (!body?.entryDate || typeof body.gross !== 'number')
      return c.json({ error: 'entryDate と gross が必要' }, 400)
    return c.json({ result: recordWithheldSale(dbOf(c), body) })
  })

  return app
}
