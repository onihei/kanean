import type { ByTaxRate, ConsumptionTaxCalc, ConsumptionTaxReturn } from '@kanean/shared'
import type { BusinessSettingsView } from '@kanean/shared'
import type { DataDb } from '../db/router.js'
import { getBusinessSettings } from '../masters/businessSettings.js'
import { buildConsumptionTaxReturn } from '../taxreturn/consumptionTax.js'
import { loadFormPages, UnsupportedFormYearError, type TemplatePage } from './assets.js'
import { FormPage, phoneParts, type FormRect } from './formPage.js'
import {
  SCHEDULE_HUNDREDS_INSET,
  SCHEDULE_THOUSANDS_INSET,
  SHOHI_WIDTH,
  shohiLayout,
  type AmountField,
  type DateCells,
  type ScheduleHeader,
  type ScheduleRow,
  type ShohiLayout,
} from './templates/shohi.js'

/**
 * 消費税及び地方消費税の確定申告書（官製様式）への記入。欄の位置は年分ごとに templates/shohi.ts が持つ。
 *
 * 申告に使う様式だけを組み合わせる:
 * - 簡易課税 … 第一表（簡易課税用）・第二表・付表4-3・付表5-3
 * - 2割特例・3割特例 … 第一表（簡易課税を選んでいれば簡易課税用、いなければ一般用）・第二表・付表6
 *
 * 数値は buildConsumptionTaxReturn が正で、ここでは計算しない。帳簿から分からない欄
 * （個人番号・還付を受ける金融機関・税理士の欄）は空欄のまま残す。
 *
 * ⚠️ legalRisk:high — 提出可否は税理士サインオフ対象。本 PDF は確認用の参考帳票。
 */
export async function renderShohiForm(db: DataDb, fiscalYearId: number): Promise<Uint8Array> {
  const r = buildConsumptionTaxReturn(db, fiscalYearId)
  if (!r.calc) throw new ConsumptionFormUnavailableError(r.note ?? '消費税の申告額を計算できません')
  const layout = shohiLayout(r.year)
  if (!layout) {
    const changing =
      '飲食料品の税率が変わるため、国税庁が様式を作り直しています。税額の計算は、この年分も使えます'
    throw new UnsupportedFormYearError(
      '消費税申告書',
      r.year,
      r.year >= 2027 ? changing : undefined,
    )
  }

  const settings = getBusinessSettings(db)
  const special = r.calc.method !== 'simplified'
  const simplifiedForm = r.taxMethod === 'simplified'
  const calc = r.calc
  const sheets: { ref: TemplatePage; draw: (page: FormPage) => void }[] = [
    {
      ref: simplifiedForm ? layout.pages.firstSimplified : layout.pages.firstGeneral,
      draw: (page) => {
        drawFirst(page, layout, settings, r, calc)
        if (simplifiedForm) drawSimplifiedNotes(page, layout, r, calc)
        else drawGeneralNotes(page, layout, r)
      },
    },
    { ref: layout.pages.second, draw: (page) => drawSecond(page, layout, settings, r, calc) },
    ...(special
      ? [
          {
            ref: layout.pages.schedule6,
            draw: (page: FormPage) => drawSchedule6(page, layout, settings, r, calc),
          },
        ]
      : [
          {
            ref: layout.pages.schedule43,
            draw: (page: FormPage) => drawSchedule43(page, layout, settings, r, calc),
          },
          {
            ref: layout.pages.schedule53[0],
            draw: (page: FormPage) => drawSchedule53(page, layout, settings, r, calc),
          },
          {
            ref: layout.pages.schedule53[1],
            draw: (page: FormPage) => drawSchedule53Choice(page, layout, calc),
          },
        ]),
  ]

  const { doc, font, pages } = await loadFormPages(
    sheets.map((s) => s.ref),
    'ipaexg.ttf',
  )
  sheets.forEach((sheet, i) => sheet.draw(new FormPage(pages[i], font, SHOHI_WIDTH)))
  return doc.save()
}

/** 申告額を計算できない設定（免税・一般課税）なので、申告書を作れない。理由を画面に出す。 */
export class ConsumptionFormUnavailableError extends Error {}

const center = { align: 'center', size: 11, pad: 2 } as const
/** 還付になる欄の記号。様式の指示（マイナス「－」を付す）に合わせる。 */
const MINUS = '－'

function drawDate(
  page: FormPage,
  cells: DateCells,
  year: number,
  month: number,
  day: number,
): void {
  const values = ['令和', year - 2018, month, day]
  cells.forEach((cell, i) =>
    page.text(cell, String(values[i]), { ...center, size: i === 0 ? 9 : 11 }),
  )
}

function drawPeriod(page: FormPage, f: { from: DateCells; to: DateCells }, year: number): void {
  drawDate(page, f.from, year, 1, 1)
  drawDate(page, f.to, year, 12, 31)
}

/** 第一表・第二表に共通の、納税地・氏名・課税期間・申告の種類。 */
function drawIdentity(
  page: FormPage,
  f: ShohiLayout['first']['header'] | ShohiLayout['second'],
  settings: BusinessSettingsView,
  year: number,
): void {
  const [zip1, zip2] = (settings.postalCode ?? '').split('-')
  page.text(f.postalLeft, zip1, center)
  page.text(f.postalRight, zip2, center)
  page.text(f.address, settings.address, { size: 11, pad: 20 })
  phoneParts(settings.phone).forEach((part, i) => page.text(f.phone[i], part, center))
  page.text(f.businessName, settings.businessName, { size: 11, pad: 20 })
  page.text(f.nameKana, settings.ownerNameKana, { size: 10, pad: 20 })
  page.text(f.name, settings.ownerName, { size: 12, pad: 20 })
  drawPeriod(page, f, year)
  page.text(f.returnTypeText, '確定', { align: 'center', size: 12 })
  page.text(f.returnType, '1', center)
}

function drawFirst(
  page: FormPage,
  layout: ShohiLayout,
  settings: BusinessSettingsView,
  r: ConsumptionTaxReturn,
  calc: ConsumptionTaxCalc,
): void {
  const { header, amounts, total, notes } = layout.first
  page.text(header.taxOffice, settings.taxOffice, center)
  drawIdentity(page, header, settings, r.year)

  const put = (field: AmountField, value: number): void =>
    page.amount(field.rect, value, { size: 12, zeros: field.zeros })
  put(amounts.taxBase, calc.taxBase.total)
  put(amounts.salesTax, calc.salesTax.total)
  put(amounts.recoveredTax, calc.recoveredTax.total)
  put(amounts.purchaseCredit, calc.purchaseCredit.total)
  put(amounts.returnTax, calc.returnTax.total)
  put(amounts.badDebtTax, calc.badDebtTax.total)
  put(amounts.creditTotal, calc.creditTotal.total)
  put(amounts.nationalRefund, calc.nationalRefund)
  put(amounts.nationalTax, calc.nationalTax)
  put(amounts.interimNational, calc.interim.national)
  put(amounts.nationalPayable, calc.nationalPayable)
  put(amounts.nationalInterimRefund, calc.nationalInterimRefund)
  put(amounts.localBaseRefund, calc.nationalRefund)
  put(amounts.localBase, calc.nationalTax)
  put(amounts.localRefund, calc.localRefund)
  put(amounts.localTax, calc.localTax)
  put(amounts.interimLocal, calc.interim.local)
  put(amounts.localPayable, calc.localPayable)
  put(amounts.localInterimRefund, calc.localInterimRefund)
  page.amount(total, calc.payable, { size: 12, minus: MINUS })
  // 割賦基準・延払基準・工事進行基準・現金主義会計は、どれも本システムの記帳では使わない。
  for (const rect of notes) page.text(rect, '2', center)
}

function drawSimplifiedNotes(
  page: FormPage,
  layout: ShohiLayout,
  r: ConsumptionTaxReturn,
  calc: ConsumptionTaxCalc,
): void {
  const f = layout.simplified
  page.amount(layout.first.amounts.basePeriodSales.rect, r.basePeriod.sales ?? 0, { size: 12 })
  if (calc.method !== 'simplified') {
    // 2割特例・3割特例では、事業区分・この課税期間の課税売上高の記載は要らない。
    page.text(f.relief, '1', center)
    return
  }
  page.amount(layout.first.amounts.periodSales.rect, calc.periodSales, { size: 12 })
  for (const { category, sales, sharePercent } of calc.categories) {
    page.amount(f.categorySales[category - 1], Math.round(sales.total / 1000), { size: 11 })
    page.text(f.categoryShares[category - 1], sharePercent.toFixed(1), {
      align: 'right',
      size: 11,
      pad: 40,
    })
  }
  const applied = calc.creditOptions[0]?.kind
  page.text(f.ratioSpecial, applied === 'one75' || applied === 'two75' ? '1' : '2', center)
}

function drawGeneralNotes(page: FormPage, layout: ShohiLayout, r: ConsumptionTaxReturn): void {
  page.text(layout.general.creditMethod, '8', center)
  page.amount(layout.general.basePeriodSales, Math.floor((r.basePeriod.sales ?? 0) / 1000), {
    size: 11,
  })
}

function drawSecond(
  page: FormPage,
  layout: ShohiLayout,
  settings: BusinessSettingsView,
  r: ConsumptionTaxReturn,
  calc: ConsumptionTaxCalc,
): void {
  const f = layout.second
  drawIdentity(page, f, settings, r.year)
  const put = (rect: FormRect, value: number): void =>
    page.amount(rect, value, { size: 12, minus: MINUS })
  page.amount(f.taxBase.rect, calc.taxBase.total, { size: 12, zeros: f.taxBase.zeros })
  put(f.salesReduced, calc.taxableSales.reduced)
  put(f.salesStandard, calc.taxableSales.standard)
  put(f.salesTotal, calc.taxableSales.total)
  put(f.taxTotal, calc.salesTax.total)
  put(f.taxReduced, calc.salesTax.reduced)
  put(f.taxStandard, calc.salesTax.standard)
  put(f.returnTotal, calc.returnTax.total)
  put(f.returnSales, calc.returnTax.total)
  const localBase = calc.nationalTax - calc.nationalRefund
  put(f.localBaseTotal, localBase)
  put(f.localBase, localBase)
}

function drawScheduleHeader(
  page: FormPage,
  f: ScheduleHeader,
  settings: BusinessSettingsView,
  year: number,
): void {
  drawPeriod(page, f, year)
  page.text(f.name, settings.ownerName, { size: 11, pad: 20 })
}

const SCHEDULE_AMOUNT = { size: 10, pad: 14 } as const

function drawRow(page: FormPage, row: ScheduleRow, value: ByTaxRate): void {
  for (const column of ['reduced', 'standard', 'total'] as const) {
    const rect = row[column]
    const zeros = row.thousands ? { count: 3, left: rect.x1 - SCHEDULE_THOUSANDS_INSET } : undefined
    page.amount(rect, value[column], { ...SCHEDULE_AMOUNT, zeros })
  }
}

function drawSchedule43(
  page: FormPage,
  layout: ShohiLayout,
  settings: BusinessSettingsView,
  r: ConsumptionTaxReturn,
  calc: ConsumptionTaxCalc,
): void {
  const f = layout.schedule43
  drawScheduleHeader(page, f.header, settings, r.year)
  drawRow(page, f.taxBase, calc.taxBase)
  drawRow(page, f.taxableSales, calc.taxableSales)
  drawRow(page, f.salesTax, calc.salesTax)
  drawRow(page, f.recoveredTax, calc.recoveredTax)
  drawRow(page, f.purchaseCredit, calc.purchaseCredit)
  drawRow(page, f.returnTax, calc.returnTax)
  drawRow(page, f.badDebtTax, calc.badDebtTax)
  drawRow(page, f.creditTotal, calc.creditTotal)
  const hundreds = (rect: FormRect, value: number): void =>
    page.amount(rect, value, {
      ...SCHEDULE_AMOUNT,
      zeros: { count: 2, left: rect.x1 - SCHEDULE_HUNDREDS_INSET },
    })
  page.amount(f.nationalRefund, calc.nationalRefund, SCHEDULE_AMOUNT)
  hundreds(f.nationalTax, calc.nationalTax)
  page.amount(f.localBaseRefund, calc.nationalRefund, SCHEDULE_AMOUNT)
  hundreds(f.localBase, calc.nationalTax)
  page.amount(f.localRefund, calc.localRefund, SCHEDULE_AMOUNT)
  hundreds(f.localTax, calc.localTax)
}

/** 付表5-3 の1枚目。事業が1種類ならⅡ、2種類以上ならⅢに記入する。 */
function drawSchedule53(
  page: FormPage,
  layout: ShohiLayout,
  settings: BusinessSettingsView,
  r: ConsumptionTaxReturn,
  calc: ConsumptionTaxCalc,
): void {
  const f = layout.schedule53
  drawScheduleHeader(page, f.header, settings, r.year)
  drawRow(page, f.salesTax, calc.salesTax)
  drawRow(page, f.recoveredTax, calc.recoveredTax)
  drawRow(page, f.returnTax, calc.returnTax)
  drawRow(page, f.creditBase, calc.creditBase)

  const only = calc.creditOptions.find((o) => o.kind === 'only')
  if (only) {
    page.text(f.onlyCategory, String(only.categories[0]), { ...center, size: 10 })
    drawRow(page, f.onlyCredit, only.credit)
    return
  }
  const total = (pick: (row: ConsumptionTaxCalc['categories'][number]) => ByTaxRate) =>
    calc.categories.map(pick).reduce(
      (a, b) =>
        ({
          reduced: a.reduced + b.reduced,
          standard: a.standard + b.standard,
          total: a.total + b.total,
        }) as ByTaxRate,
    )
  if (calc.categories.length === 0) return
  drawRow(
    page,
    f.salesTotal,
    total((c) => c.sales),
  )
  drawRow(
    page,
    f.salesTaxTotal,
    total((c) => c.salesTax),
  )
  for (const { category, sales, salesTax, sharePercent } of calc.categories) {
    drawRow(page, f.sales[category - 1], sales)
    page.text(f.shares[category - 1], sharePercent.toFixed(1), { align: 'right', size: 9, pad: 8 })
    drawRow(page, f.categoryTax[category - 1], salesTax)
  }
}

/** 付表5-3 の2枚目。使える計算式区分をすべて記入し、控除額の一番大きいものを㊲に写す。 */
function drawSchedule53Choice(page: FormPage, layout: ShohiLayout, calc: ConsumptionTaxCalc): void {
  const f = layout.schedule53b
  for (const option of calc.creditOptions) {
    if (option.kind === 'principle') drawRow(page, f.principle, option.credit)
    if (option.kind === 'one75') {
      page.text(f.one75Category, String(option.categories[0]), { ...center, size: 10 })
      drawRow(page, f.one75, option.credit)
    }
    if (option.kind === 'two75') drawRow(page, f.two75[option.box], option.credit)
  }
  const best = calc.creditOptions[0]
  if (best && best.kind !== 'only') drawRow(page, f.selected, best.credit)
}

function drawSchedule6(
  page: FormPage,
  layout: ShohiLayout,
  settings: BusinessSettingsView,
  r: ConsumptionTaxReturn,
  calc: ConsumptionTaxCalc,
): void {
  const f = layout.schedule6
  drawScheduleHeader(page, f.header, settings, r.year)
  drawRow(page, f.taxableSales, calc.taxableSales)
  drawRow(page, f.taxBase, calc.taxBase)
  drawRow(page, f.salesTax, calc.salesTax)
  drawRow(page, f.recoveredTax, calc.recoveredTax)
  drawRow(page, f.returnTax, calc.returnTax)
  drawRow(page, f.creditBase, calc.creditBase)
  drawRow(page, f.specialCredit, calc.purchaseCredit)
  drawRow(page, f.badDebtTax, calc.badDebtTax)
}
