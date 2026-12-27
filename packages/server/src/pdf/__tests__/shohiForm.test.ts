import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PDFDocument } from 'pdf-lib'
import { DbRouter, type DataDb } from '../../db/router.js'
import { seedDataPlane } from '../../db/data/seed.js'
import { accounts, fiscalYears, taxCategories } from '../../db/data/schema.js'
import { createManualEntry } from '../../journal/manualEntry.js'
import { updateBusinessSettings } from '../../masters/businessSettings.js'
import { saveConsumptionInputs } from '../../taxreturn/consumptionTax.js'
import { ConsumptionFormUnavailableError, renderShohiForm } from '../shohiForm.js'
import { SHOHI_WIDTH, shohiLayout } from '../templates/shohi.js'
import type { FormRect } from '../formPage.js'
import { updateTaxProfile } from '../../taxreturn/profile.js'

let tmp: string

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kanean-shohi-form-'))
  process.env.DATA_DIR = tmp
})
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }))

function setup(year = 2026): { db: DataDb; fyId: number } {
  const db = new DbRouter().bookDb('u_shohi_form')
  seedDataPlane(db)
  updateBusinessSettings(db, { ownerName: '国税 太郎' })
  const fyId = db
    .insert(fiscalYears)
    .values({
      startDate: `${year}-01-01`,
      endDate: `${year}-12-31`,
      status: 'open',
      createdAt: 'x',
    })
    .returning()
    .all()[0].id
  updateTaxProfile(db, fyId, { taxMethod: 'simplified', taxBusinessCategory: 2 })
  const sale = (code: string, amount: number) =>
    createManualEntry(db, {
      fiscalYearId: fyId,
      entryDate: `${year}-06-01`,
      lines: [
        {
          side: 'debit',
          accountId: db
            .select()
            .from(accounts)
            .all()
            .find((a) => a.name === '現金')!.id,
          amount,
        },
        {
          side: 'credit',
          accountId: db
            .select()
            .from(accounts)
            .all()
            .find((a) => a.name === '売上高')!.id,
          amount,
          taxCategoryId: db
            .select()
            .from(taxCategories)
            .all()
            .find((c) => c.code === code)!.id,
        },
      ],
    })
  sale('SALE_8', 10_240_000)
  sale('SALE_10', 7_680_000)
  sale('SALE_10_C4', 280_000)
  return { db, fyId }
}

const pagesOf = async (bytes: Uint8Array): Promise<number> =>
  (await PDFDocument.load(bytes)).getPageCount()

describe('renderShohiForm（消費税申告書の官製様式）', () => {
  it.each([2025, 2026])(
    '%i年分: 簡易課税は 第一表・第二表・付表4-3・付表5-3 の5ページ',
    async (year) => {
      const { db, fyId } = setup(year)
      expect(await pagesOf(await renderShohiForm(db, fyId))).toBe(5)
    },
  )

  it.each(['simplified', 'general'] as const)(
    '2割特例は 第一表・第二表・付表6 の3ページ（%s）',
    async (taxMethod) => {
      const { db, fyId } = setup()
      updateTaxProfile(db, fyId, { taxMethod })
      saveConsumptionInputs(db, fyId, { specialRelief: true })
      expect(await pagesOf(await renderShohiForm(db, fyId))).toBe(3)
    },
  )

  it('計算できない税方式と、様式を持たない年分は、理由を伝えて止める', async () => {
    const { db, fyId } = setup(2022)
    await expect(renderShohiForm(db, fyId)).rejects.toThrow(
      '令和4年分の消費税申告書の様式には対応していません',
    )
    updateTaxProfile(db, fyId, { taxMethod: 'exempt' })
    await expect(renderShohiForm(db, fyId)).rejects.toThrow(ConsumptionFormUnavailableError)
    const next = setup(2027)
    await expect(renderShohiForm(next.db, next.fyId)).rejects.toThrow(
      '国税庁が様式を作り直しています',
    )
  })
})

describe('shohiLayout — 欄の座標', () => {
  /** 入れ子の定義から、欄（FormRect）だけを集める。 */
  function rects(value: unknown, at: string): [string, FormRect][] {
    if (value === null || typeof value !== 'object') return []
    if ('x0' in value && 'y1' in value) return [[at, value as FormRect]]
    return Object.entries(value).flatMap(([k, v]) => rects(v, `${at}.${k}`))
  }

  it('令和9年分からは、飲食料品の税率 1% の欄が加わった別の様式になるので、書き込まない', () => {
    expect(shohiLayout(2027)).toBeNull()
  })

  it('どの欄も用紙の中にあり、上下左右が正しい', () => {
    const all = rects(shohiLayout(2026), 'layout')
    expect(all.length).toBeGreaterThan(200)
    for (const [name, r] of all) {
      expect(r.x1 - r.x0, name).toBeGreaterThan(40)
      expect(r.y1 - r.y0, name).toBeGreaterThan(40)
      expect(r.x0, name).toBeGreaterThan(0)
      expect(r.x1, name).toBeLessThan(SHOHI_WIDTH)
      expect(r.y1, name).toBeLessThan(3508)
    }
  })
})
