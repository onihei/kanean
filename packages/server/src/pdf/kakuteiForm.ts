import type { IncomeTaxReturn } from '@kanean/shared'
import { dependentIncomeLimit, studentIncomeLimit } from '@kanean/core'
import type { DataDb } from '../db/router.js'
import { getBusinessSettings } from '../masters/businessSettings.js'
import { senjuBreakdown } from '../reports/breakdowns.js'
import { buildBlueReturnSummary } from '../taxreturn/blueReturn.js'
import { buildIncomeTaxReturn } from '../taxreturn/incomeTax.js'
import { taxProfile } from '../taxreturn/profile.js'
import { loadOverlay, UnsupportedFormYearError } from './assets.js'
import { FormPage, monthDay, phoneParts, type FormRect } from './formPage.js'
import { KAKUTEI_WIDTH, kakuteiLayout, type KakuteiLayout } from './templates/kakutei.js'

/**
 * 確定申告書 第一表・第二表（官製様式）への記入。欄の位置は年分ごとに templates/kakutei.ts が持つ。
 *
 * 数値は buildIncomeTaxReturn が正で、ここでは計算しない。帳簿から分からない欄
 * （個人番号・生年月日・還付口座・扶養親族の氏名など）は空欄のまま残す。
 *
 * ⚠️ legalRisk:high — 提出可否は税理士サインオフ対象。本 PDF は確認用の参考帳票。
 */
export async function renderKakuteiForm(db: DataDb, fiscalYearId: number): Promise<Uint8Array> {
  const r = buildIncomeTaxReturn(db, fiscalYearId)
  const layout = kakuteiLayout(r.year)
  if (!layout) throw new UnsupportedFormYearError('確定申告書', r.year)
  const { doc, font, pages } = await loadOverlay(layout.template, 'ipaexg.ttf')
  drawPage1(new FormPage(pages[0], font, KAKUTEI_WIDTH), layout, db, fiscalYearId, r)
  drawPage2(new FormPage(pages[1], font, KAKUTEI_WIDTH), layout, db, fiscalYearId, r)
  return doc.save()
}

const center = { align: 'center', size: 11 } as const

function drawPage1(
  page: FormPage,
  layout: KakuteiLayout,
  db: DataDb,
  fiscalYearId: number,
  r: IncomeTaxReturn,
): void {
  const f = layout.page1
  const digits = (rect: FormRect, value: number, zeros = 0): void =>
    page.digits(rect, value, layout.digits, zeros)
  const settings = getBusinessSettings(db)
  const blue = buildBlueReturnSummary(db, fiscalYearId)
  const w = r.worksheet
  const relativeLimit = dependentIncomeLimit(r.year)

  page.text(f.year, String(r.year - 2018), center)
  page.text(f.returnType, '1', center)
  page.text(f.returnTypeText, '確定', center)
  page.text(f.taxOffice, settings.taxOffice, { size: 11 })
  const [zip1, zip2] = (settings.postalCode ?? '').split('-')
  page.text(f.postalLeft, zip1, center)
  page.text(f.postalRight, zip2, center)
  page.text(f.address, settings.address, { size: 11 })
  page.text(f.nameKana, settings.ownerNameKana, { size: 11 })
  page.text(f.name, settings.ownerName, { size: 12 })
  page.text(f.occupation, settings.industry, { size: 10 })
  page.text(f.businessName, settings.businessName, { size: 10 })
  if (taxProfile(db, fiscalYearId).filingType === 'blue') page.text(f.blue, '1', center)
  if (r.losses.lossForm) page.text(f.loss, '1', center)
  phoneParts(settings.phone).forEach((part, i) =>
    page.text(f.phone[i], part, { ...center, size: 10, pad: 2 }),
  )

  page.text(f.bookkeepingType, blue.qualifiedBooks ? '1' : '2', center)
  if (w.widowSingleParent?.status === 'single_parent' && amountOf(r, 'widowSingleParent') > 0) {
    page.text(f.singleParentType, '1', center)
  }
  if (w.spouse && amountOf(r, 'spouse') > 0 && w.spouse.income > relativeLimit) {
    page.text(f.spouseSpecialType, '1', center)
    digits(f.spouseIncome, w.spouse.income)
  }
  if (w.specificRelatives && amountOf(r, 'specificRelatives') > 0) {
    const count = w.specificRelatives.incomes.filter((income) => income > relativeLimit).length
    page.text(f.specificRelativeCount, String(count), center)
  }
  if (w.medical?.selfMedication && amountOf(r, 'medical') > 0)
    page.text(f.selfMedicationType, '1', center)

  digits(f.revenue, r.businessRevenue)
  digits(f.businessIncome, r.businessIncome)
  if (r.salary.slips.length > 0) {
    digits(f.salaryRevenue, r.salary.revenue)
    digits(f.salaryIncome, r.salary.income)
  }
  // 第四表を付ける年は、⑫ と 62 を空けておき、差し引きは第四表に書く（手引き「損失申告用」）。
  if (!r.losses.lossForm) {
    digits(f.totalIncome, r.incomeAfterLosses)
    digits(f.carriedLosses, r.losses.used)
  }
  for (const d of r.deductions) {
    if (d.key === 'other') continue
    const field = f.deductions[d.key]
    digits(field.rect, d.amount, field.zeros)
  }
  digits(f.deductionSubtotal, r.totalDeductions - sumOf(r, ['casualtyLoss', 'medical', 'donation']))
  digits(f.deductionTotal, r.totalDeductions)

  digits(f.taxableIncome, r.taxableIncome, 3)
  digits(f.baseTax, r.baseTax)
  // 税額を超える控除でも、㉟ には控除額をそのまま書く（差引の ㊷ が 0 になる）。
  digits(f.housingLoanCredit, r.inputs.housingLoanCredit, 2)
  digits(f.taxAfterCredits, r.netTax)
  digits(f.netTax, r.netTax)
  digits(f.surtax, r.surtax)
  digits(f.taxWithSurtax, r.taxWithSurtax)
  digits(f.withholding, r.withholding)
  digits(f.declaredTax, r.declaredTax)
  digits(f.estimatedPrepaid, r.estimatedPrepaid)
  digits(f.payable, r.payable, 2)
  digits(f.refund, r.refund)
  digits(f.familySalary, senjuBreakdown(db, fiscalYearId).total + blue.familyDeduction)
  digits(f.blueDeduction, blue.deduction)
  digits(f.unpaidWithholding, r.unpaidWithholding)
}

/** 欄の右上に印字済みの「円」を避けるための、右の余白（px）。 */
const YEN_MARK_PAD = 30

function drawPage2(
  page: FormPage,
  layout: KakuteiLayout,
  db: DataDb,
  fiscalYearId: number,
  r: IncomeTaxReturn,
): void {
  const f = layout.page2
  const settings = getBusinessSettings(db)
  page.text(f.year, String(r.year - 2018), { align: 'center', size: 11, pad: 0 })
  page.text(f.returnTypeText, '確定', { align: 'center', size: 12, pad: 0 })
  page.text(f.address, settings.address, { size: 9 })
  page.text(f.businessName, settings.businessName, { size: 9 })
  page.text(f.nameKana, settings.ownerNameKana, { size: 7 })
  page.text(f.name, settings.ownerName, { size: 11 })

  const ins = f.insurance
  const row = (cols: readonly number[], rows: readonly number[], i: number): FormRect => ({
    x0: cols[0],
    x1: cols[1],
    y0: rows[i],
    y1: rows[i + 1],
  })
  // 右の「うち年末調整等以外」には、給与から引かれて年末調整が済んでいる分を入れない。
  const insurance = (
    rows: readonly number[],
    i: number,
    amount: number,
    label?: string,
    adjusted = 0,
  ): void => {
    if (amount === 0) return
    page.text(row(ins.label, rows, i), label)
    page.amount(row(ins.paid, rows, i), amount, { pad: YEN_MARK_PAD })
    if (amount > adjusted)
      page.amount(row(ins.outsideYearEnd, rows, i), amount - adjusted, { pad: YEN_MARK_PAD })
  }
  socialRows(r, ins.social.length - 1).forEach(({ name, amount, adjusted }, i) =>
    insurance(ins.social, i, amount, name, adjusted),
  )

  const w = r.worksheet
  const life = w.lifeInsurance
  if (life) {
    const paid = [
      life.newGeneral,
      life.oldGeneral,
      life.newPension,
      life.oldPension,
      life.medicalCare,
    ]
    paid.forEach((amount, i) => insurance(ins.life, i, amount))
  }
  if (w.earthquakeInsurance) {
    insurance(ins.earthquake, 0, w.earthquakeInsurance.earthquake)
    insurance(ins.earthquake, 1, w.earthquakeInsurance.oldLongTerm)
  }
  // 所得制限などで控除を受けられないときは、□も付けない。
  if (w.widowSingleParent && amountOf(r, 'widowSingleParent') > 0) {
    page.check(w.widowSingleParent.status === 'widow' ? f.self.widow : f.self.singleParent)
  }
  if (w.studentDisability?.student && r.totalIncome <= studentIncomeLimit(r.year))
    page.check(f.self.student)
  if (w.casualtyLoss) {
    page.amount(f.casualty.loss, w.casualtyLoss.loss, { pad: YEN_MARK_PAD })
    page.amount(f.casualty.reimbursed, w.casualtyLoss.reimbursed, { pad: YEN_MARK_PAD })
    page.amount(f.casualty.disasterRelated, w.casualtyLoss.disasterRelated, { pad: YEN_MARK_PAD })
  }
  if (w.donation) {
    page.amount(f.donation, w.donation.furusato + w.donation.other)
    page.amount(f.furusato, w.donation.furusato)
  }
  if (r.openedOn !== null) {
    page.text(f.opened, '1', center)
    monthDay(page, f.openedDay, r.openedOn)
  }

  // 所得の内訳: 4行に入らない分は、最後の行に「ほか N 件」としてまとめる（合計は常に全件）。
  const t = f.income
  const slots = t.rows.length - 1
  const detail = [
    ...r.salary.slips.map((s) => ({
      kind: '給与',
      item: '給料',
      payerName: s.payer,
      payerAddress: s.payerAddress,
      revenue: s.revenue,
      withholding: s.withholding,
    })),
    // 種目（原稿料・デザイン料など）は帳簿に無いので、空けておく。
    ...r.incomeDetail.map((d) => ({ ...d, kind: '事業（営業等）', item: null })),
  ]
  const shown = detail.length <= slots ? detail : detail.slice(0, slots - 1)
  const rest = detail.slice(shown.length)
  const lines = [
    ...shown,
    ...(rest.length > 0
      ? [
          {
            ...rest[0],
            payerName: `ほか${rest.length}件`,
            payerAddress: null,
            revenue: rest.reduce((s, d) => s + d.revenue, 0),
            withholding: rest.reduce((s, d) => s + d.withholding, 0),
          },
        ]
      : []),
  ]
  lines.forEach((d, i) => {
    page.text(row(t.kind, t.rows, i), d.kind, { size: 8 })
    page.text(row(t.item, t.rows, i), d.item, { size: 8 })
    page.text(row(t.payer, t.rows, i), d.payerName, { size: 8 })
    page.text(row(t.payerAddress, t.rows, i), d.payerAddress, { size: 8 })
    page.amount(row(t.revenue, t.rows, i), d.revenue)
    page.amount(row(t.withholding, t.rows, i), d.withholding)
  })
  page.amount(t.total, r.withholding)

  const family = f.family
  senjuBreakdown(db, fiscalYearId)
    .rows.slice(0, family.rows.length - 1)
    .forEach((person, i) => {
      page.text(row(family.name, family.rows, i), person.name)
      page.amount(row(family.amount, family.rows, i), person.amount)
    })
}

/**
 * 社会保険料控除と小規模企業共済等掛金控除の行。帳簿の支払いから入れた額は種類ごとに、給与から引かれた分は
 * 「源泉徴収票のとおり」と書く。行が足りなければ、控除ごとの合計にする。
 */
function socialRows(
  r: IncomeTaxReturn,
  slots: number,
): { name: string; amount: number; adjusted: number }[] {
  const { slips } = r.salary
  const adjusted = slips.reduce((sum, s) => (s.adjusted ? sum + s.socialInsurance : sum), 0)
  const onSlips =
    r.salary.socialInsurance === 0
      ? []
      : [{ name: '源泉徴収票のとおり', amount: r.salary.socialInsurance as number, adjusted }]
  const boxes = [
    {
      box: 'socialInsurance',
      name: '社会保険料',
      total: amountOf(r, 'socialInsurance'),
      slip: onSlips,
    },
    {
      box: 'smallBusinessMutualAid',
      name: '小規模企業共済等掛金',
      total: amountOf(r, 'smallBusinessMutualAid'),
      slip: [],
    },
  ] as const
  const kinds = boxes.flatMap(({ box, name, total, slip }) => {
    const own = total - slip.reduce((sum, s) => sum + s.amount, 0)
    const paid =
      r.inputs[box] === null ? r.payments.filter((p) => p.box === box) : [{ name, amount: own }]
    return [
      ...slip,
      ...paid
        .filter((p) => p.amount > 0)
        .map((p) => ({ name: p.name, amount: p.amount, adjusted: 0 })),
    ]
  })
  if (kinds.length <= slots) return kinds
  return boxes
    .filter((b) => b.total > 0)
    .map(({ name, total, slip }) => ({
      name,
      amount: total,
      adjusted: slip.reduce((sum, s) => sum + s.adjusted, 0),
    }))
}

function amountOf(r: IncomeTaxReturn, key: IncomeTaxReturn['deductions'][number]['key']): number {
  return r.deductions.find((d) => d.key === key)?.amount ?? 0
}

function sumOf(r: IncomeTaxReturn, keys: IncomeTaxReturn['deductions'][number]['key'][]): number {
  return keys.reduce((s, k) => s + amountOf(r, k), 0)
}
