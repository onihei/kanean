import { describe, it, expect } from 'vitest'
import { yen } from '@kanean/shared'
import type {
  BlueStatementReport,
  ConsumptionTaxReturn,
  DeductionWorksheet,
  DepreciationRow,
  FilingSheetGroup,
  FilingSheetItem,
  FormBox,
  IncomeTaxReturn,
  PersonalPayment,
  TaxReturnInputsView,
} from '@kanean/shared'
import { resolveDeductions } from '../deductions.js'
import { computeConsumptionTax, type TaxableSales } from '../consumptionTax.js'
import { filingDeadline } from '../filing/deadline.js'
import { buildFilingInstructionSheet, type FilingProfile } from '../filing/sheet.js'

/**
 * 入力指示書のテスト。組成の値がそのまま画面の欄に並ぶことを、期待値
 * （マツダ2: 償却439,919・経費219,960・残高1、簡易課税: 国390,000・地方110,000）で固定する。
 */

const mk = (code: string, label: string, box: string | null, amount: number): FormBox => ({
  code,
  label,
  box,
  amount: yen(amount),
})

function depreciationRow(over: Partial<DepreciationRow> = {}): DepreciationRow {
  return {
    fixedAssetId: 1,
    managementNo: null,
    name: 'マツダ2',
    kind: 'equipment',
    statementItem: '車両運搬具',
    quantityOrArea: 1,
    acquiredDate: '2023-08-10',
    serviceStart: '2023-08-10',
    acquisitionCost: yen(1_508_300),
    openingBookValue: yen(439_920),
    depreciationMethod: 'straight_line',
    usefulLife: 2,
    basis: yen(1_508_300),
    rateText: '0.500',
    months: 12,
    guaranteeAmount: null,
    stage: null,
    used: true,
    disposal: null,
    note: '中古',
    depreciationAmount: yen(439_919),
    businessUseRatio: 50,
    businessAmount: yen(219_960),
    closingBookValue: yen(1),
    specialDepreciation: null,
    ...over,
  }
}

function blueStatement(): BlueStatementReport {
  return {
    period: { from: '2026-01-01', to: '2026-12-31' },
    pl: {
      sales: mk('AOIRO.PL.SALES', '売上（収入）金額', '①', 11_000_000),
      openStock: mk('AOIRO.PL.OPEN_STOCK', '期首商品（製品）棚卸高', '②', 0),
      purchase: mk('AOIRO.PL.PURCHASE', '仕入金額', '③', 0),
      subtotalCost: mk('AOIRO.PL.SUBTOTAL_COST', '小計', '④', 0),
      closeStock: mk('AOIRO.PL.CLOSE_STOCK', '期末商品（製品）棚卸高', '⑤', 0),
      costOfSales: mk('AOIRO.PL.COST', '差引原価', '⑥', 0),
      grossProfit: mk('AOIRO.PL.GROSS', '差引金額（売上総利益）', '⑦', 11_000_000),
      expenses: [
        mk('AOIRO.PL.EXP_TAX', '租税公課', '⑧', 0),
        mk('AOIRO.PL.EXP_UTIL', '水道光熱費', '⑩', 120_000),
        mk('AOIRO.PL.EXP_DEP', '減価償却費', '⑱', 219_960),
        mk('AOIRO.PL.EXP_RENT', '地代家賃', '㉓', 240_000),
        mk('AOIRO.PL.EXP_BLANK_1', '車両費', '㉕', 55_000),
        mk('AOIRO.PL.EXP_BLANK_2', '支払報酬', '㉖', 110_000),
      ],
      expenseTotal: mk('AOIRO.PL.EXP_TOTAL', '経費計', '㉜', 744_960),
      netBeforeAdjust: mk('AOIRO.PL.NET_BEFORE_ADJ', '差引金額', '㉝', 10_255_040),
      reserveBack: mk('AOIRO.PL.RESERVE_BACK', '貸倒引当金 繰戻額', '㉞', 0),
      reserveIn: mk('AOIRO.PL.RESERVE_IN', '貸倒引当金 繰入額', '㊴', 0),
      senju: mk('AOIRO.PL.SENJU', '専従者給与', '㊳', 0),
      incomeBeforeDeduction: mk(
        'AOIRO.PL.INCOME_BEFORE',
        '青色申告特別控除前の所得金額',
        '㊸',
        10_255_040,
      ),
      blueDeduction: mk('AOIRO.PL.BLUE_DEDUCT', '青色申告特別控除額', '㊹', 650_000),
      income: mk('AOIRO.PL.INCOME', '所得金額', '㊺', 9_605_040),
    },
    balanceSheet: {
      assets: [
        { row: 1, opening: yen(100_000), closing: yen(200_000) }, // 現金（様式に印字のある行）
        { row: 17, label: '敷金', opening: yen(100_000), closing: yen(100_000) },
        { row: 24, opening: yen(0), closing: yen(50_000) }, // 事業主貸
      ],
      liabilities: [
        { row: 22, opening: yen(0), closing: yen(30_000) }, // 事業主借
        { row: 23, opening: yen(639_920), closing: yen(639_920) }, // 元入金
        { row: 24, opening: yen(0), closing: yen(10_255_040) }, // 控除前の所得金額
      ],
      incomeBeforeDeduction: yen(10_255_040),
      assetTotal: { opening: yen(200_000), closing: yen(350_000) },
      liabTotal: { opening: yen(639_920), closing: yen(10_924_960) },
      balanced: false,
    },
    summary: {
      incomeBeforeDeduction: yen(10_255_040),
      deductionLimit: yen(650_000),
      deduction: yen(650_000),
      familyWorkers: { spouse: false, others: 0 },
      familyDeduction: yen(0),
      income: yen(9_605_040),
      filingType: 'blue',
      eTax: true,
      qualifiedBooks: false,
      basis: '複式簿記・e-Tax送信の電子要件を満たす設定',
      upgrade: null,
      paperLimit: yen(550_000),
    },
    monthly: {
      rows: [
        { month: 1, sales: yen(5_000_000), purchases: yen(0) },
        { month: 2, sales: yen(5_900_000), purchases: yen(0) },
      ],
      homeConsumption: yen(0),
      miscIncome: yen(100_000),
      salesTotal: yen(11_000_000),
      purchasesTotal: yen(0),
      reducedSales: yen(0),
      reducedPurchases: yen(0),
    },
    salary: { rows: [], total: yen(0) },
    senju: { rows: [], total: yen(0) },
    rent: {
      rows: [
        {
          counterpartyId: 1,
          name: '大家太郎',
          address: null,
          paid: yen(600_000),
          amount: yen(240_000),
        },
      ],
      total: yen(240_000),
    },
    interest: { rows: [], rest: yen(0), total: yen(0) },
    professionalFees: { rows: [], lines: [] },
    specialNotes: null,
    salesPartners: {
      rows: [
        {
          counterpartyId: 1,
          name: 'クライアントA',
          address: '東京都千代田区1-1',
          invoiceRegNo: 'T1234567890123',
          amount: yen(10_000_000),
        },
      ],
      unassigned: yen(1_000_000),
      total: yen(11_000_000),
    },
    purchasePartners: { rows: [], unassigned: yen(0), total: yen(0) },
    depreciation: { rows: [depreciationRow()], businessAmountTotal: yen(219_960) },
    reserveAllowance: {
      individual: yen(0),
      grossReceivables: yen(0),
      limit: yen(0),
      lumpReserve: yen(0),
      total: yen(0),
      rate: 0.055,
    },
  }
}

const INPUTS = {
  socialInsurance: 800_000,
  smallBusinessMutualAid: 0,
  lifeInsurance: 40_000,
  earthquakeInsurance: 0,
  widowSingleParent: 0,
  studentDisability: 0,
  spouse: 0,
  dependents: 0,
  specificRelatives: 0,
  casualtyLoss: 0,
  medical: 0,
  donation: 0,
  other: 0,
  housingLoanCredit: 0,
  estimatedPrepaid: 0,
} satisfies TaxReturnInputsView

function incomeTax(): IncomeTaxReturn {
  return {
    year: 2026,
    openedOn: null,
    businessRevenue: yen(11_000_000),
    businessIncome: yen(9_605_040),
    salary: {
      slips: [],
      revenue: yen(0),
      income: yen(0),
      withholding: yen(0),
      socialInsurance: yen(0),
    },
    otherIncome: false,
    totalIncome: yen(9_605_040),
    losses: { years: [], used: yen(0), next: yen(0), lossForm: false },
    incomeAfterLosses: yen(9_605_040),
    dependentIncomeLimit: 620_000,
    inputs: INPUTS,
    payments: [],
    worksheet: {},
    deductions: resolveDeductions({ year: 2026, totalIncome: yen(9_605_040), manual: INPUTS }),
    familyOverlap: null,
    totalDeductions: yen(1_460_000),
    taxableIncome: yen(8_145_000),
    baseTax: yen(1_237_350),
    taxCredit: yen(0),
    netTax: yen(1_237_350),
    surtax: yen(25_984),
    surtaxLabel: '復興特別所得税',
    taxWithSurtax: yen(1_263_334),
    withholding: yen(500_000),
    unpaidWithholding: yen(0),
    priorWithholding: yen(0),
    laterWithholding: yen(0),
    expectedWithholding: [],
    unmarkedWithholding: [],
    estimatedPrepaid: yen(0),
    declaredTax: yen(763_300),
    balance: yen(763_300),
    payable: yen(763_300),
    refund: yen(0),
    incomeDetail: [
      {
        counterpartyId: 1,
        payerName: 'クライアントA',
        payerAddress: null,
        revenue: yen(11_000_000),
        withholding: yen(500_000),
      },
    ],
  }
}

const taxable = (over: Partial<TaxableSales> = {}): TaxableSales => ({
  sales: [{ rate: 10, category: 5, gross: yen(11_000_000) }],
  assetSales: [],
  returns: [],
  badDebts: {},
  exports: yen(0),
  exportReturns: yen(0),
  nonTaxable: yen(0),
  outOfScope: yen(0),
  ...over,
})

/** 簡易課税: 税抜1,000万円・第5種 → 国390,000・地方110,000・合計500,000。 */
function consumption(over: Partial<ConsumptionTaxReturn> = {}): ConsumptionTaxReturn {
  return {
    year: 2026,
    taxMethod: 'simplified',
    taxableFrom: null,
    calc: computeConsumptionTax({ method: 'simplified', ...taxable() }),
    note: null,
    methodProblem: null,
    businessCategory: 5,
    businessCategorySet: true,
    specialRelief: { rate: 20, applied: false, withinSalesLimit: true },
    alternative: null,
    basePeriod: { year: 2024, sales: yen(9_000_000), source: 'input', untaxed: null },
    nextYearInterimCount: 0,
    inputs: {
      specialRelief: false,
      basePeriodSales: yen(9_000_000),
      interimNational: yen(0),
      interimLocal: yen(0),
    },
    ...over,
  }
}

const PROFILE: FilingProfile = {
  ownerName: '青葉 みのり',
  ownerNameKana: 'アオバ ミノリ',
  postalCode: '220-0011',
  address: '神奈川県横浜市西区高島1-1',
  phone: null,
  businessName: null,
  industry: 'ソフトウェア開発',
  taxOffice: '横浜中',
  invoiceRegNo: 'T1234567890123',
}

interface Over {
  statement?: Partial<BlueStatementReport>
  incomeTax?: Partial<IncomeTaxReturn>
  consumption?: ConsumptionTaxReturn
  taxableSales?: TaxableSales
}

const build = (over: Over = {}) =>
  buildFilingInstructionSheet({
    fiscalYearId: 1,
    year: 2026,
    blueStatement: { ...blueStatement(), ...over.statement },
    incomeTax: { ...incomeTax(), ...over.incomeTax },
    consumption: over.consumption ?? consumption(),
    taxableSales: over.taxableSales ?? taxable(),
    profile: PROFILE,
  })

function groupOf(sheet: ReturnType<typeof build>, id: string): FilingSheetGroup {
  const group = sheet.groups.find((g) => g.id === id)
  expect(group, id).toBeDefined()
  return group!
}
const itemsOf = (sheet: ReturnType<typeof build>, id: string): FilingSheetItem[] =>
  groupOf(sheet, id).items

function find(items: readonly FilingSheetItem[], field: string): FilingSheetItem {
  const item = items.find((i) => i.field === field)
  expect(item, `${field}（${items.map((i) => i.field).join(' / ')}）`).toBeDefined()
  return item!
}

/** 種別・欄・値だけの短い形。 */
const brief = (items: readonly FilingSheetItem[]) =>
  items.map(
    (i) =>
      `${{ input: '入', select: '選', ask: '聞', verify: '確' }[i.kind]} ${i.field}: ${i.value}`,
  )

describe('画面の並び', () => {
  it('決算書・所得税・消費税の順に、実際に開く画面だけを並べる', () => {
    expect(build().groups.map((g) => g.id)).toEqual([
      'statement/start',
      'statement/sales',
      'statement/sales-partners',
      'statement/asset/1',
      'statement/rent',
      'statement/pl',
      'statement/deduction',
      'statement/balance',
      'statement/income',
      'statement/owner',
      'income_tax/handover',
      'income_tax/start',
      'income_tax/business',
      'income_tax/deductions-1',
      'income_tax/deductions-2',
      'income_tax/result',
      'income_tax/payment',
      'income_tax/resident',
      'income_tax/profile',
      'income_tax/send',
      'consumption/start',
      'consumption/kinds',
      'consumption/sales/5',
      'consumption/method',
      'consumption/interim',
      'consumption/result',
      'consumption/owner',
    ])
  })

  it('消費税を計算できない設定では、消費税の画面を出さず、検算も0にする', () => {
    const sheet = build({ consumption: consumption({ calc: null, taxMethod: 'general' }) })
    expect(sheet.consumptionApplicable).toBe(false)
    expect(sheet.groups.some((g) => g.part === 'consumption')).toBe(false)
    expect(sheet.checksum).toMatchObject({
      consumptionNational: 0,
      consumptionLocal: 0,
      consumptionTotal: 0,
    })
  })

  it('同じ画面の中で、欄の名前も、表の位置も重ならない', () => {
    const rows = ['A', 'B', 'C'].map((name, i) => ({
      counterpartyId: i,
      name,
      address: null,
      paid: yen(1),
      amount: yen(1),
    }))
    for (const g of build({ statement: { rent: { rows, total: yen(3) } } }).groups) {
      const fields = g.items.map((i) => i.field)
      expect(new Set(fields).size, g.id).toBe(fields.length)
      const cells = g.items.flatMap((i) => (i.cell ? [JSON.stringify(i.cell)] : []))
      expect(new Set(cells).size, g.id).toBe(cells.length)
    }
  })
})

describe('決算書: 売上と仕入', () => {
  it('月別の額に、家事消費等と雑収入を分けて並べ、合計は見比べる欄にする', () => {
    const items = itemsOf(build(), 'statement/sales')
    expect(find(items, '1月 売上（収入）金額')).toMatchObject({
      kind: 'input',
      amount: 5_000_000,
      cell: { table: '月別の入力', row: '1月', column: '売上（収入）金額' },
    })
    expect(find(items, '雑収入 売上（収入）金額').amount).toBe(100_000)
    const typed = items.filter(
      (i) =>
        i.kind === 'input' &&
        i.cell?.column === '売上（収入）金額' &&
        i.cell.row !== 'うち軽減税率対象',
    )
    expect(typed.reduce((sum, i) => sum + i.amount!, 0)).toBe(
      find(items, '合計 売上（収入）金額').amount,
    )
  })

  it('売上先は3件まで。登録番号は T を除いた13桁、名前と所在地は全角で出す', () => {
    expect(brief(itemsOf(build(), 'statement/sales-partners'))).toEqual([
      '入 クライアントA 登録番号又は法人番号: 1234567890123',
      '入 クライアントA 売上先名: クライアントＡ',
      '入 クライアントA 所在地: 東京都千代田区１－１',
      '入 クライアントA 売上（収入）金額: 10000000',
      '入 上記以外の売上先の計: 1000000',
    ])
  })
})

describe('白色申告の収支内訳書', () => {
  const white = (
    statement: Partial<BlueStatementReport> = {},
    summary: Partial<BlueStatementReport['summary']> = {},
  ) =>
    build({
      statement: {
        ...statement,
        summary: {
          ...blueStatement().summary,
          filingType: 'white',
          deductionLimit: yen(0),
          deduction: yen(0),
          ...summary,
        },
      },
    })

  it('収支内訳書の画面だけを並べる。青色申告特別控除と貸借対照表は無い', () => {
    const sheet = white()
    expect(sheet.groups.filter((g) => g.part === 'statement').map((g) => g.id)).toEqual([
      'statement/start',
      'statement/sales',
      'statement/asset/1',
      'statement/rent',
      'statement/pl',
      'statement/income',
      'statement/owner',
    ])
    expect(find(itemsOf(sheet, 'statement/start'), '作成する決算書・収支内訳書').value).toBe(
      '収支内訳書',
    )
    expect(find(itemsOf(sheet, 'statement/start'), '提出方法').kind).toBe('ask')
    expect(groupOf(sheet, 'statement/asset/1').guide).toContain('13 減価償却費')
  })

  it('売上は月別ではなく売上先ごとに入れ、雑収入は「その他の収入」に分ける', () => {
    const salesPartners = {
      ...blueStatement().salesPartners,
      unassigned: yen(900_000),
      total: yen(10_900_000),
    }
    expect(brief(itemsOf(white({ salesPartners }), 'statement/sales'))).toEqual([
      '入 クライアントA 登録番号又は法人番号: 1234567890123',
      '入 クライアントA 売上先名: クライアントＡ',
      '入 クライアントA 所在地: 東京都千代田区１－１',
      '入 クライアントA 売上（収入）金額: 10000000',
      '入 上記以外の売上先の計: 900000',
      '確 売上（収入）金額の合計: 10900000',
      '入 売上（収入）金額の合計のうち軽減税率対象: 0',
      '入 家事消費: 0',
      '入 その他の収入: 100000',
    ])
  })

  it('棚卸は、仕入の画面に入れる', () => {
    const { pl } = blueStatement()
    const stock = {
      openStock: { ...pl.openStock, amount: yen(30_000) },
      purchase: { ...pl.purchase, amount: yen(500_000) },
      closeStock: { ...pl.closeStock, amount: yen(80_000) },
    }
    expect(brief(itemsOf(white({ pl: { ...pl, ...stock } }), 'statement/purchases'))).toEqual([
      '入 期首商品（製品）棚卸高: 30000',
      '入 上記以外の仕入先の計: 500000',
      '確 仕入金額の合計: 500000',
      '入 仕入金額の合計のうち軽減税率対象: 0',
      '入 期末商品（製品）棚卸高: 80000',
    ])
  })

  it('経費は収支内訳書の番号と並びで出し、書ききれない科目は雑費に含める', () => {
    const { pl } = blueStatement()
    const blanks = ['車両費', '支払手数料', '新聞図書費', '会議費', '研修費', 'リース料'].map(
      (label, i) => mk(`AOIRO.PL.EXP_BLANK_${i + 1}`, label, '㉕', 1_000),
    )
    const expenses = [
      ...pl.expenses.filter((e) => !e.code.includes('BLANK')),
      ...blanks,
      mk('AOIRO.PL.EXP_MISC', '雑費', '㉛', 500),
    ]
    const items = itemsOf(
      white({
        pl: { ...pl, expenses, expenseTotal: { ...pl.expenseTotal, amount: yen(586_460) } },
      }),
      'statement/pl',
    )
    expect(brief(items)).toEqual([
      '選 期間: 1月1日から12月31日まで',
      '確 ④ 収入金額の合計: 11000000',
      '確 ⑬ 減価償却費: 219960',
      '確 ⑮ 地代家賃: 240000',
      '入 ハ 水道光熱費: 120000',
      '入 車両費: 1000',
      '入 支払手数料: 1000',
      '入 新聞図書費: 1000',
      '入 会議費: 1000',
      '入 研修費: 1000',
      '入 レ 雑費: 1500',
      '確 ⑰ その他の経費の小計: 126500',
      '確 ⑱ 経費計: 586460',
      '確 ⑲ 専従者控除前の所得金額: 10255040',
      '聞 事業専従者の氏名等: ',
      '確 ㉑ 所得金額: 9605040',
    ])
    expect(find(items, 'レ 雑費').note).toBe('書ききれないリース料を含む')
  })

  it('貸倒引当金の戻入は「その他の収入」に、繰入は経費に入れて、所得まで足し引きが合う', () => {
    const { pl, summary } = blueStatement()
    const sheet = white(
      {
        pl: {
          ...pl,
          reserveBack: { ...pl.reserveBack, amount: yen(110_000) },
          reserveIn: { ...pl.reserveIn, amount: yen(40_000) },
          income: { ...pl.income, amount: yen(9_465_040) },
        },
      },
      {
        ...summary,
        filingType: 'white',
        familyWorkers: { spouse: true, others: 0 },
        familyDeduction: yen(860_000),
      },
    )
    expect(find(itemsOf(sheet, 'statement/sales'), 'その他の収入')).toMatchObject({
      amount: 210_000,
      note: '貸倒引当金の戻入（110,000円）を含む',
    })
    const amounts = itemsOf(sheet, 'statement/pl').flatMap((i) =>
      /^[④⑱⑲⑳㉑]|繰入/.test(i.field) ? [[i.field, i.amount]] : [],
    )
    expect(amounts).toEqual([
      ['④ 収入金額の合計', 11_110_000],
      ['貸倒引当金繰入額', 40_000],
      ['⑱ 経費計', 784_960],
      ['⑲ 専従者控除前の所得金額', 11_110_000 - 784_960],
      ['⑳ 専従者控除', 860_000],
      ['㉑ 所得金額', 11_110_000 - 784_960 - 860_000],
    ])
    expect(find(itemsOf(sheet, 'statement/income'), '専従者控除前の所得金額').amount).toBe(
      10_325_040,
    )
  })

  it('事業専従者がいれば、氏名などを聞き、控除の額はコーナーの計算と見比べる', () => {
    const sheet = white(
      {},
      { familyWorkers: { spouse: true, others: 2 }, familyDeduction: yen(1_860_000) },
    )
    expect(brief(itemsOf(sheet, 'statement/family'))).toEqual([
      '聞 配偶者 氏名・続柄・生年月日・従事月数: ',
      '聞 そのほかの家族 1人目 氏名・続柄・生年月日・従事月数: ',
      '聞 そのほかの家族 2人目 氏名・続柄・生年月日・従事月数: ',
    ])
    expect(brief(itemsOf(sheet, 'statement/pl')).slice(-3)).toEqual([
      '確 ⑲ 専従者控除前の所得金額: 10255040',
      '確 ⑳ 専従者控除: 1860000',
      '確 ㉑ 所得金額: 9605040',
    ])
    expect(find(itemsOf(sheet, 'statement/income'), '専従者控除').amount).toBe(1_860_000)
    expect(find(itemsOf(sheet, 'income_tax/handover'), '専従者控除額の合計額').amount).toBe(
      1_860_000,
    )
  })
})

describe('決算書: 減価償却費の入力', () => {
  const asset = (over: Partial<DepreciationRow>) =>
    itemsOf(
      build({
        statement: { depreciation: { rows: [depreciationRow(over)], businessAmountTotal: yen(0) } },
      }),
      'statement/asset/1',
    )

  it('定額法の中古車（マツダ2: 償却439,919・経費219,960・残高1）', () => {
    const sheet = build()
    expect(groupOf(sheet, 'statement/asset/1')).toMatchObject({
      screen: '減価償却費の入力',
      subject: 'マツダ2',
    })
    expect(brief(itemsOf(sheet, 'statement/asset/1'))).toEqual([
      '選 減価償却資産の種類等: 建物・車両・機械・備品等（定額法）',
      '選 減価償却資産の細目: 車両及び運搬具',
      '入 減価償却資産の名称: マツダ２',
      '入 面積又は数量: １',
      '入 取得年月: 令和5年8月',
      '入 取得価額: 1508300',
      '入 前年末未償却残高: 439920',
      '入 耐用年数: 2',
      '選 本年中の償却期間: 12月',
      '入 事業専用割合: 50',
      '入 摘要: 中古',
      '確 本年の減価償却費: 219960',
      '確 未償却残高: 1',
    ])
  })

  it('今年買った資産には、前年末未償却残高の欄が無い', () => {
    expect(
      asset({ acquiredDate: '2026-05-02', serviceStart: '2026-05-02', used: false }).map(
        (i) => i.field,
      ),
    ).not.toContain('前年末未償却残高')
  })

  it('家で使っていた物を事業に回した年は、使い始めたときの残高を前年末の欄に入れる', () => {
    expect(
      find(
        asset({
          acquiredDate: '2024-03-01',
          serviceStart: '2026-04-01',
          openingBookValue: yen(300_000),
          months: 9,
        }),
        '前年末未償却残高',
      ),
    ).toMatchObject({ amount: 300_000, note: '事業に使い始めたときの未償却残高' })
  })

  it('改定償却に入った定率法は、コーナーが計算する改定取得価額を見比べる', () => {
    const items = asset({
      depreciationMethod: 'declining_balance',
      stage: '改定償却',
      basis: yen(262_144),
    })
    expect(items[0].value).toBe('建物・車両・機械・備品等（定率法）')
    expect(find(items, '改定取得価額')).toMatchObject({ kind: 'verify', amount: 262_144 })
  })

  it('年の途中で売った資産は、除却等にチェックを入れて、摘要に月日と事由を書く', () => {
    const items = asset({ disposal: { date: '2026-09-15', kind: 'sale' }, months: 9 })
    expect(find(items, '年の途中で除却等').value).toBe('チェックする')
    // 「中古」と合わせると8文字を超えるので、手放したことだけを書く。
    expect(find(items, '摘要').value).toBe('９月１５日売却')
    expect(items.map((i) => i.field)).not.toContain('未償却残高')
  })

  it('少額特例は、名称・取得した月・取得価額・割合だけを入れる', () => {
    const items = asset({
      name: 'ディスプレイ',
      depreciationMethod: 'minor_special',
      acquiredDate: '2026-02-20',
      serviceStart: '2026-02-20',
      acquisitionCost: yen(198_000),
      businessUseRatio: 100,
      businessAmount: yen(198_000),
      usefulLife: null,
      used: false,
    })
    expect(brief(items)).toEqual([
      '選 減価償却資産の種類等: 中小企業者の特例対象資産',
      '入 減価償却資産の名称: ディスプレイ',
      '入 取得年月: 令和8年2月',
      '入 取得価額: 198000',
      '入 事業専用割合: 100',
      '確 本年の減価償却費: 198000',
    ])
  })

  it('一括償却は、使い始めた年ごとに1件にまとめ、3年目だけ前年末の残高を入れる', () => {
    const lump = (
      id: number,
      name: string,
      start: number,
      cost: number,
      opening: number,
      amount: number,
      ratio = 100,
    ) =>
      depreciationRow({
        fixedAssetId: id,
        name,
        depreciationMethod: 'lump_sum',
        serviceStart: `${start}-06-01`,
        acquiredDate: `${start}-06-01`,
        usefulLife: null,
        used: false,
        acquisitionCost: yen(cost),
        openingBookValue: yen(opening),
        depreciationAmount: yen(amount),
        businessUseRatio: ratio,
        businessAmount: yen((amount * ratio) / 100),
        closingBookValue: yen(opening - amount),
      })
    const rows = [
      lump(1, '椅子', 2024, 150_000, 50_000, 50_000),
      lump(2, '机', 2026, 120_000, 120_000, 40_000),
      lump(3, '棚', 2026, 180_000, 180_000, 60_000, 50),
    ]
    const sheet = build({
      statement: { depreciation: { rows, businessAmountTotal: yen(120_000) } },
    })
    expect(sheet.groups.filter((g) => g.id.startsWith('statement/asset')).map((g) => g.id)).toEqual(
      ['statement/asset/lump-2024', 'statement/asset/lump-2026'],
    )
    expect(brief(itemsOf(sheet, 'statement/asset/lump-2024'))).toEqual([
      '選 減価償却資産の種類等: 一括償却資産',
      '選 減価償却資産の細目: 令和6年取得分',
      '入 取得価額: 150000',
      '入 前年末未償却残高: 50000',
      '入 事業専用割合: 100',
      '確 本年の減価償却費: 50000',
      '確 未償却残高: 0',
    ])
    const second = itemsOf(sheet, 'statement/asset/lump-2026')
    expect(find(second, '取得価額')).toMatchObject({ amount: 300_000, note: '机・棚の合計' })
    expect(find(second, '事業専用割合').value).toBe('70') // (120,000×100 + 180,000×50) ÷ 300,000
    expect(find(second, '本年の減価償却費').amount).toBe(70_000)
  })

  it('礼金・権利金などは「繰延資産」で、償却する年数と月数を入れる', () => {
    const items = asset({
      name: '事務所の礼金',
      kind: 'prepaid',
      statementItem: '長期前払費用',
      depreciationMethod: 'equal',
      acquiredDate: '2026-04-01',
      serviceStart: '2026-04-01',
      acquisitionCost: yen(300_000),
      openingBookValue: yen(300_000),
      depreciationAmount: yen(45_000),
      businessUseRatio: 100,
      businessAmount: yen(45_000),
      closingBookValue: yen(255_000),
      usefulLife: 5,
      months: 9,
      used: false,
    })
    expect(brief(items)).toEqual([
      '選 減価償却資産の種類等: 繰延資産',
      '入 減価償却資産の名称: 事務所の礼金',
      '入 取得年月: 令和8年4月',
      '入 取得価額: 300000',
      '入 耐用年数: 5',
      '選 本年中の償却期間: 9月',
      '入 事業専用割合: 100',
      '確 本年の減価償却費: 45000',
      '確 未償却残高: 255000',
    ])
  })

  it('開業費は任意償却にチェックを入れ、決めた額を入れる', () => {
    const items = asset({
      name: '開業費',
      kind: 'deferred',
      statementItem: '開業費',
      depreciationMethod: 'voluntary',
      acquiredDate: '2025-04-01',
      serviceStart: '2025-04-01',
      acquisitionCost: yen(300_000),
      openingBookValue: yen(200_000),
      depreciationAmount: yen(50_000),
      businessUseRatio: 100,
      businessAmount: yen(50_000),
      closingBookValue: yen(150_000),
      usefulLife: null,
      used: false,
    })
    expect(brief(items)).toEqual([
      '選 減価償却資産の種類等: 繰延資産',
      '入 減価償却資産の名称: 開業費',
      '入 取得年月: 令和7年4月',
      '入 取得価額: 300000',
      '入 前年末未償却残高: 200000',
      '選 任意償却: チェックする',
      '入 本年中の普通償却費: 50000',
      '入 事業専用割合: 100',
      '確 本年の減価償却費: 50000',
      '確 未償却残高: 150000',
    ])
  })

  it('16文字を超える名前は切り詰め、元の名前を添える', () => {
    expect(find(asset({ name: 'MacBook Pro 14インチ 2026' }), '減価償却資産の名称')).toMatchObject({
      value: 'ＭａｃＢｏｏｋ　Ｐｒｏ　１４イン',
      note: '16文字までの欄。元の名前は「MacBook Pro 14インチ 2026」',
    })
  })
})

describe('決算書: 経費と内訳', () => {
  it('開業した年の期間は、開業の日から', () => {
    const period = (from: string) =>
      find(
        itemsOf(build({ statement: { period: { from, to: '2026-12-31' } } }), 'statement/pl'),
        '期間',
      )
    expect(period('2026-01-01').value).toBe('1月1日から12月31日まで')
    expect(period('2026-04-15')).toMatchObject({
      value: '4月15日から12月31日まで',
      note: '開業した日から',
    })
  })

  it('開業した年は、事業税の欄に開業した月日を入れる', () => {
    const items = (openedOn: string | null) =>
      itemsOf(build({ incomeTax: { openedOn } }), 'income_tax/resident')
    expect(find(items(null), '事業税に関する事項').kind).toBe('ask')
    expect(find(items('2026-04-15'), '前年中の開（廃）業').value).toBe('開業')
    expect(find(items('2026-04-15'), '開業した月日').value).toBe('4月15日')
  })

  it('専用の画面がある科目は見比べる欄にし、0円の科目は出さない', () => {
    const items = itemsOf(build(), 'statement/pl')
    expect(find(items, '⑱ 減価償却費')).toMatchObject({ kind: 'verify', amount: 219_960 })
    expect(find(items, '㉓ 地代家賃')).toMatchObject({ kind: 'verify', amount: 240_000 })
    expect(find(items, '⑩ 水道光熱費').kind).toBe('input')
    expect(items.some((i) => i.field.includes('租税公課'))).toBe(false)
    expect(find(items, '㉕ 車両費').note).toBe('「任意科目」の行に、名前と金額を入れる')
    expect(find(items, '㉜ 経費計').amount).toBe(744_960)
    expect(find(items, '㊸ 青色申告特別控除前の所得金額').amount).toBe(10_255_040)
  })

  it('地代家賃は2件まで。3件目からは2件目にまとめる', () => {
    const rows = [
      {
        counterpartyId: 1,
        name: '大家太郎',
        address: '横浜市西区1-1',
        paid: yen(1_200_000),
        amount: yen(360_000),
      },
      {
        counterpartyId: 2,
        name: '駐車場センター',
        address: null,
        paid: yen(120_000),
        amount: yen(120_000),
      },
      { counterpartyId: null, name: null, address: null, paid: yen(30_000), amount: yen(30_000) },
    ]
    expect(
      brief(
        itemsOf(build({ statement: { rent: { rows, total: yen(510_000) } } }), 'statement/rent'),
      ),
    ).toEqual([
      '入 大家太郎 支払先の氏名（名称）: 大家太郎',
      '入 大家太郎 支払先の住所: 横浜市西区１－１',
      '聞 大家太郎 賃借物件: ',
      '入 大家太郎 賃借料: 1200000',
      '入 大家太郎 左の賃借料のうち必要経費算入額: 360000',
      '入 駐車場センターほか 支払先の氏名（名称）: 駐車場センターほか',
      '聞 駐車場センターほか 支払先の住所: ',
      '聞 駐車場センターほか 賃借物件: ',
      '入 駐車場センターほか 賃借料: 150000',
      '入 駐車場センターほか 左の賃借料のうち必要経費算入額: 150000',
      '確 地代家賃の合計: 510000',
    ])
  })

  it('給料賃金は4人まで1人ずつ、5人目からは「その他」にまとめる', () => {
    const rows = [1, 2, 3, 4, 5, 6].map((n) => ({ name: `従業員${n}`, amount: yen(n * 100_000) }))
    const items = itemsOf(
      build({ statement: { salary: { rows, total: yen(2_100_000) } } }),
      'statement/salary',
    )
    expect(items.filter((i) => i.field.endsWith('氏名'))).toHaveLength(4)
    expect(find(items, 'その他（2人分）').amount).toBe(1_100_000)
    expect(find(items, '給料賃金の合計')).toMatchObject({ kind: 'verify', amount: 2_100_000 })
  })

  it('専従者の名前が仕訳に無ければ、本人に聞く', () => {
    const rows = [
      { name: '青葉 花子', amount: yen(960_000) },
      { name: null, amount: yen(120_000) },
    ]
    expect(
      brief(
        itemsOf(
          build({ statement: { senju: { rows, total: yen(1_080_000) } } }),
          'statement/family',
        ),
      ),
    ).toEqual([
      '入 青葉 花子 氏名: 青葉　花子',
      '聞 青葉 花子 続柄・生年月日・従事月数: ',
      '入 青葉 花子 給料: 960000',
      '聞 青葉 花子 源泉徴収税額: ',
      '聞 2人目 氏名: ',
      '聞 2人目 続柄・生年月日・従事月数: ',
      '入 2人目 給料: 120000',
      '聞 2人目 源泉徴収税額: ',
      '確 専従者給与の合計: 1080000',
    ])
  })

  it('利子割引料は、金融機関の分を合計で、ほかの借入先を1件ずつ入れる', () => {
    const rows = [
      {
        name: '青葉 一郎',
        address: '横浜市西区1-1',
        outstanding: yen(1_500_000),
        paid: yen(60_000),
        amount: yen(60_000),
      },
      {
        name: '架空リース',
        address: null,
        outstanding: null,
        paid: yen(10_000),
        amount: yen(5_000),
      },
    ]
    expect(
      brief(
        itemsOf(
          build({ statement: { interest: { rows, rest: yen(24_000), total: yen(89_000) } } }),
          'statement/interest',
        ),
      ),
    ).toEqual([
      '入 金融機関に支払った利子割引料: 24000',
      '入 青葉 一郎 支払先の氏名（名称）: 青葉　一郎',
      '入 青葉 一郎 支払先の住所: 横浜市西区１－１',
      '入 青葉 一郎 期末現在の借入金等の金額: 1500000',
      '入 青葉 一郎 本年中の利子割引料: 60000',
      '入 青葉 一郎 左のうち必要経費算入額: 60000',
      '入 架空リース 支払先の氏名（名称）: 架空リース',
      '聞 架空リース 支払先の住所: ',
      '聞 架空リース 期末現在の借入金等の金額: ',
      '入 架空リース 本年中の利子割引料: 10000',
      '入 架空リース 左のうち必要経費算入額: 5000',
      '確 利子割引料の合計: 89000',
    ])
  })

  it('税理士などへの報酬は、入っている科目から抜いて「税理士等の報酬」の行に分ける。経費計は変わらない', () => {
    const { pl } = blueStatement()
    const expenses = [...pl.expenses, mk('AOIRO.PL.EXP_MISC', '雑費', '㉛', 20_000)]
    const professionalFees = {
      rows: [
        {
          name: '架空税理士事務所',
          address: '横浜市中区2-2',
          paid: yen(118_000),
          amount: yen(118_000),
          withholding: yen(10_210),
        },
      ],
      // 支払報酬 110,000円のうち 100,000円と、様式の行に入りきらず雑費に合わせた科目の 18,000円。
      lines: [
        { label: '支払報酬', amount: yen(100_000) },
        { label: '顧問料', amount: yen(18_000) },
      ],
    }
    const sheet = build({
      statement: { pl: { ...pl, expenses }, professionalFees, specialNotes: '5月に事務所を移転' },
    })
    expect(brief(itemsOf(sheet, 'statement/fees'))).toEqual([
      '入 架空税理士事務所 支払先の氏名（名称）: 架空税理士事務所',
      '入 架空税理士事務所 支払先の住所: 横浜市中区２－２',
      '入 架空税理士事務所 本年中の報酬等の金額: 118000',
      '入 架空税理士事務所 左のうち必要経費算入額: 118000',
      '入 架空税理士事務所 源泉徴収税額: 10210',
      '確 報酬の合計: 118000',
    ])
    const items = itemsOf(sheet, 'statement/pl')
    const typed = items.map((i) => `${i.field}: ${i.value}`)
    expect(typed.slice(typed.indexOf('㉓ 地代家賃: 240000') + 1)).toEqual([
      '税理士等の報酬: 118000',
      '㉕ 車両費: 55000',
      '㉖ 支払報酬: 10000',
      '㉛ 雑費: 2000',
      '㉜ 経費計: 744960',
      '㉝ 差引金額: 10255040',
      '㊸ 青色申告特別控除前の所得金額: 10255040',
      '本年中における特殊事情: 5月に事務所を移転',
    ])
  })
})

describe('決算書: 青色申告特別控除と貸借対照表', () => {
  it('控除の額と、2つの質問に答える', () => {
    expect(brief(itemsOf(build(), 'statement/deduction'))).toEqual([
      '選 青色申告特別控除額: 65万円',
      '選 優良な電子帳簿の要件を満たし、届出書を出しているか: いいえ',
      '選 引き続き貸借対照表を作成するか: はい',
    ])
  })

  it('事業主貸と事業主借には期首の欄が無く、控除前の所得はコーナーが入れる', () => {
    expect(brief(itemsOf(build(), 'statement/balance'))).toEqual([
      '入 現金 期首: 100000',
      '入 現金 期末: 200000',
      '入 敷金 期首: 100000',
      '入 敷金 期末: 100000',
      '入 事業主貸 期末: 50000',
      '確 資産の部の合計 期首: 200000',
      '確 資産の部の合計 期末: 350000',
      '入 事業主借 期末: 30000',
      '入 元入金 期首: 639920',
      '入 元入金 期末: 639920',
      '確 青色申告特別控除前の所得金額 期末: 10255040',
      '確 負債・資本の部の合計 期首: 639920',
      '確 負債・資本の部の合計 期末: 10924960',
    ])
  })
})

describe('所得税', () => {
  it('決算書から引き継いだ額を、最初に見比べる', () => {
    expect(brief(itemsOf(build(), 'income_tax/handover'))).toEqual([
      '確 営業等の収入金額: 11000000',
      '確 営業等の所得金額: 9605040',
      '確 青色申告特別控除額: 650000',
    ])
  })

  it('帳簿の種類と、源泉徴収された収入の内訳を入れる', () => {
    const sheet = build()
    expect(find(itemsOf(sheet, 'income_tax/start'), '源泉徴収された収入').value).toBe('ある')
    const items = itemsOf(sheet, 'income_tax/business')
    expect(find(items, '帳簿の種類').value).toBe('会計ソフト等で作成した帳簿')
    expect(find(items, 'クライアントA 源泉徴収税額').amount).toBe(500_000)
    expect(find(items, '源泉徴収税額の合計')).toMatchObject({ kind: 'verify', amount: 500_000 })

    // 給与から引かれた分は、給与の画面で入れる。
    const slip = {
      revenue: yen(1_200_000),
      income: yen(550_000),
      withholding: yen(24_000),
      socialInsurance: yen(0),
    }
    const both = build({
      incomeTax: { withholding: yen(524_000), salary: { ...incomeTax().salary, ...slip } },
    })
    expect(find(itemsOf(both, 'income_tax/business'), '源泉徴収税額の合計').amount).toBe(500_000)

    const without = build({ incomeTax: { incomeDetail: [], withholding: yen(0) } })
    expect(find(itemsOf(without, 'income_tax/start'), '源泉徴収された収入').value).toBe('ない')
    expect(brief(itemsOf(without, 'income_tax/business'))).toEqual([
      '選 帳簿の種類: 会計ソフト等で作成した帳簿',
      '確 収入金額: 11000000',
      '確 所得金額: 9605040',
    ])
  })

  it('住宅ローン控除は、税額から引ききれない年も、控除額をそのまま入れる', () => {
    const amount = (over: Partial<IncomeTaxReturn>) =>
      itemsOf(
        build({ incomeTax: { inputs: { ...INPUTS, housingLoanCredit: 50_000 }, ...over } }),
        'income_tax/deductions-2',
      ).find((i) => i.field === '住宅借入金等特別控除')?.amount
    expect([amount({ taxCredit: yen(16_100) }), amount({ taxCredit: yen(0) })]).toEqual([
      50_000, 50_000,
    ])
  })

  it('使っている控除だけを出す。予定納税額は、帳簿に無ければ本人に聞く', () => {
    expect(brief(itemsOf(build(), 'income_tax/deductions-1'))).toEqual([
      '入 社会保険料控除: 800000',
      '入 生命保険料控除: 40000',
    ])
    expect(brief(itemsOf(build(), 'income_tax/deductions-2'))).toEqual(['聞 予定納税額の合計額: '])
    const prepaid = build({ incomeTax: { estimatedPrepaid: yen(120_000) } })
    expect(brief(itemsOf(prepaid, 'income_tax/deductions-2'))).toEqual([
      '入 予定納税額の合計額: 120000',
    ])
    expect(find(itemsOf(prepaid, 'income_tax/result'), '予定納税額').amount).toBe(120_000)
  })

  it('計算欄で決めた控除は支払額を入れ、控除額は見比べる', () => {
    const worksheet: DeductionWorksheet = {
      lifeInsurance: {
        newGeneral: 72_000,
        oldGeneral: 0,
        newPension: 0,
        oldPension: 0,
        medicalCare: 30_000,
        hasChildUnder23: false,
      },
      medical: { paid: 620_000, reimbursed: 50_000, selfMedication: false },
      spouse: { income: 400_000, elderly: false },
      dependents: { general: 1, specific: 2, elderlyCohabiting: 0, elderlyOther: 0 },
    }
    const totalIncome = yen(9_605_040)
    const sheet = build({
      incomeTax: {
        worksheet,
        deductions: resolveDeductions({ year: 2026, totalIncome, manual: INPUTS, worksheet }),
      },
    })
    expect(brief(itemsOf(sheet, 'income_tax/deductions-1'))).toEqual([
      '入 社会保険料控除: 800000',
      '入 新制度・一般の生命保険料: 72000',
      '入 介護医療保険料: 30000',
      '確 生命保険料控除額: 63000',
      '選 適用する医療費の控除: 医療費控除',
      '入 支払った医療費: 620000',
      '入 補てんされる金額: 50000',
      '聞 支払先ごとの内訳: ',
      '確 医療費控除額: 470000',
    ])
    const family = itemsOf(sheet, 'income_tax/deductions-2')
    expect(find(family, '配偶者の合計所得金額').amount).toBe(400_000)
    expect(find(family, '一般の扶養親族（1人）').kind).toBe('ask')
    expect(find(family, '特定扶養親族・19〜22歳（2人）').kind).toBe('ask')
    expect(family.some((i) => i.field.includes('老親'))).toBe(false)
  })

  it('寄附金は、ふるさと納税とそのほかに分けて入れる', () => {
    const worksheet: DeductionWorksheet = { donation: { furusato: 80_000, other: 10_000 } }
    const deductions = resolveDeductions({
      year: 2026,
      totalIncome: yen(9_605_040),
      manual: INPUTS,
      worksheet,
    })
    expect(
      brief(
        itemsOf(build({ incomeTax: { worksheet, deductions } }), 'income_tax/deductions-1'),
      ).slice(-4),
    ).toEqual([
      '入 都道府県・市区町村に対する寄附金（ふるさと納税など）: 80000',
      '入 そのほかの寄附金: 10000',
      '聞 寄附先ごとの内訳: ',
      '確 寄附金控除額: 88000',
    ])
  })

  it('帳簿の支払いから入れた控除は、種類ごとに入れて合計を見比べる', () => {
    const payments: PersonalPayment[] = [
      { name: '国民健康保険', box: 'socialInsurance', count: 10, amount: yen(437_000) },
      { name: '国民年金', box: 'socialInsurance', count: 12, amount: yen(213_400) },
      { name: '生命保険', box: 'lifeInsurance', count: 12, amount: yen(48_000) },
    ]
    const deductions = resolveDeductions({
      year: 2026,
      totalIncome: yen(9_605_040),
      manual: { socialInsurance: 650_400 },
    }).map((d) => (d.key === 'socialInsurance' ? { ...d, source: 'book' as const } : d))
    expect(
      brief(itemsOf(build({ incomeTax: { payments, deductions } }), 'income_tax/deductions-1')),
    ).toEqual([
      '入 社会保険料控除（国民健康保険）: 437000',
      '入 社会保険料控除（国民年金）: 213400',
      '確 社会保険料控除額: 650400',
    ])
  })

  it('計算結果は、納めるときと戻るときで出す欄が変わる', () => {
    const pay = itemsOf(build(), 'income_tax/result')
    expect(find(pay, '課税される所得金額').amount).toBe(8_145_000)
    expect(find(pay, '納める税金')).toMatchObject({
      kind: 'verify',
      amount: 763_300,
      note: '1円まで同じになる。違えば、送らずに入力を見直す',
    })
    expect(groupOf(build(), 'income_tax/payment').screen).toBe('納付方法等の入力')

    const refund = build({
      incomeTax: { balance: yen(-50_000), payable: yen(0), refund: yen(50_000) },
    })
    expect(find(itemsOf(refund, 'income_tax/result'), '還付される税金').amount).toBe(50_000)
    expect(brief(itemsOf(refund, 'income_tax/payment'))).toEqual(['聞 受取口座: '])
  })

  it('還付になる年は、相手がまだ納めていない源泉徴収税額を分けて書く', () => {
    const refund = {
      balance: yen(-50_000),
      declaredTax: yen(-50_000),
      payable: yen(0),
      refund: yen(50_000),
    }
    expect(
      itemsOf(build(), 'income_tax/business').some((i) => i.field === '未納付の源泉徴収税額'),
    ).toBe(false)
    expect(
      find(itemsOf(build({ incomeTax: refund }), 'income_tax/business'), '未納付の源泉徴収税額')
        .kind,
    ).toBe('ask')
    expect(
      find(
        itemsOf(
          build({ incomeTax: { ...refund, unpaidWithholding: yen(30_630) } }),
          'income_tax/business',
        ),
        '未納付の源泉徴収税額',
      ),
    ).toMatchObject({ kind: 'input', amount: 30_630 })
  })

  it('給与は源泉徴収票1枚につき1画面。給与から引かれた社会保険料は、控除の画面で重ねて入れない', () => {
    const slip = {
      payer: '架空商事',
      payerAddress: null,
      revenue: yen(1_000_000),
      withholding: yen(20_000),
      socialInsurance: yen(50_000),
      adjusted: false,
    }
    const slips = [
      slip,
      {
        ...slip,
        payer: '見本学園',
        payerAddress: '札幌市北区1-1',
        socialInsurance: yen(0),
        adjusted: true,
      },
    ]
    const sheet = build({
      incomeTax: {
        salary: {
          slips,
          revenue: yen(2_000_000),
          income: yen(1_260_000),
          withholding: yen(40_000),
          socialInsurance: yen(50_000),
        },
        deductions: resolveDeductions({
          year: 2026,
          totalIncome: yen(9_605_040),
          manual: { ...INPUTS, socialInsurance: 850_000 },
        }),
      },
    })
    const start = itemsOf(sheet, 'income_tax/start')
    expect(find(start, '申告する所得（追加）').value).toBe('給与')
    expect(find(start, '給与所得の源泉徴収票').value).toBe('2枚以上ある')
    expect(find(start, '年金・株式・不動産など、ほかの所得').kind).toBe('ask')
    expect(brief(itemsOf(sheet, 'income_tax/salary/1'))).toEqual([
      '入 支払金額: 1000000',
      '入 源泉徴収税額: 20000',
      '入 社会保険料等の金額: 50000',
      '聞 支払者の住所（居所）又は所在地: ',
      '入 支払者の氏名又は名称: 架空商事',
    ])
    expect(brief(itemsOf(sheet, 'income_tax/salary/2')).slice(-4)).toEqual([
      '聞 年末調整で受けた控除: ',
      '入 支払者の住所（居所）又は所在地: 札幌市北区１－１',
      '入 支払者の氏名又は名称: 見本学園',
      '確 給与所得金額: 1260000',
    ])
    expect(groupOf(sheet, 'income_tax/salary/2').guide).toContain('［入力する（年末調整済み）］')
    expect(brief(itemsOf(sheet, 'income_tax/deductions-1')).slice(0, 2)).toEqual([
      '入 社会保険料控除: 800000',
      '確 社会保険料控除額: 850000',
    ])
  })

  it('前の年からの赤字は年ごとに入れ、引ききれない年は第四表の額を見比べる', () => {
    const year = (from: number, amount: number, used: number) => ({
      year: from,
      amount: yen(amount),
      used: yen(used),
      left: yen(amount - used),
      source: 'book' as const,
      booked: yen(amount),
    })
    const all = build({
      incomeTax: {
        losses: {
          years: [year(2023, 0, 0), year(2025, 2_000_000, 2_000_000)],
          used: yen(2_000_000),
          next: yen(0),
          lossForm: false,
        },
        incomeAfterLosses: yen(7_605_040),
      },
    })
    expect(brief(itemsOf(all, 'income_tax/deductions-2'))[0]).toBe(
      '入 本年分で差し引く繰越損失額（2025年分の赤字）: 2000000',
    )
    expect(brief(itemsOf(all, 'income_tax/result'))[0]).toBe('確 所得金額等の合計: 7605040')

    const left = build({
      incomeTax: {
        losses: {
          years: [year(2025, 20_000_000, 9_605_040)],
          used: yen(9_605_040),
          next: yen(10_394_960),
          lossForm: true,
        },
        incomeAfterLosses: yen(0),
      },
    })
    expect(brief(itemsOf(left, 'income_tax/result'))[0]).toBe(
      '確 翌年以後に繰り越す損失額: 10394960',
    )
  })

  it('帳簿に無い所得があるときは、税額が合わないことを知らせる', () => {
    const sheet = build({ incomeTax: { otherIncome: true } })
    expect(
      find(itemsOf(sheet, 'income_tax/start'), '給与・年金・株式など、ほかの所得').note,
    ).toContain('「ある」と答えている')
    expect(find(itemsOf(sheet, 'income_tax/result'), '納める税金').note).toBe(
      'ほかの所得を足した分だけ、この額と違う',
    )
    expect(sheet.checksum.incomeTaxPartial).toBe(true)
  })

  it('住所と氏名は事業者の設定から出し、足りないものと番号は本人に任せる', () => {
    const items = itemsOf(build(), 'income_tax/profile')
    expect(find(items, '氏名（漢字）').value).toBe('青葉 みのり')
    expect(find(items, '職業').value).toBe('ソフトウェア開発')
    expect(find(items, '電話番号')).toMatchObject({
      kind: 'ask',
      value: '',
      note: '設定の「事業者」に入れると、ここに入る',
    })
    expect(items.some((i) => i.field.includes('屋号'))).toBe(false)
    expect(itemsOf(build(), 'income_tax/send').every((i) => i.kind === 'ask')).toBe(true)
  })
})

describe('消費税', () => {
  it('簡易課税（国390,000・地方110,000・合計500,000）', () => {
    const sheet = build()
    expect(brief(itemsOf(sheet, 'consumption/start'))).toEqual([
      '入 基準期間（2024年）の課税売上高: 9000000',
      '選 インボイス（適格請求書）発行事業者ですか: はい',
      '選 年の途中から新たに課税事業者となりましたか: いいえ',
      '選 2割特例を適用しますか: いいえ',
      '選 簡易課税制度を選択していますか: はい',
      '選 経理方式: 税込経理',
    ])
    expect(brief(itemsOf(sheet, 'consumption/kinds'))).toEqual([
      '選 事業所得（営業等）がある: チェックする',
      '選 第5種事業: チェックする',
    ])
    expect(brief(itemsOf(sheet, 'consumption/sales/5'))).toEqual([
      '入 売上（収入）金額: 11000000',
      '確 課税取引金額: 11000000',
    ])
    expect(brief(itemsOf(sheet, 'consumption/result'))).toEqual([
      '確 課税標準額: 10000000',
      '確 消費税額: 780000',
      '確 控除対象仕入税額: 390000',
      '確 差引税額: 390000',
      '確 地方消費税の納税額: 110000',
      '確 消費税及び地方消費税の合計税額: 500000',
    ])
    expect(sheet.checksum).toEqual({
      incomeTaxPartial: false,
      incomeTaxPayable: 763_300,
      incomeTaxRefund: 0,
      consumptionNational: 390_000,
      consumptionLocal: 110_000,
      consumptionTotal: 500_000,
    })
  })

  it('事業区分ごとに画面を分け、かからない売上と貸倒れは既定の区分に入れる', () => {
    const sales = taxable({
      sales: [
        { rate: 10, category: 2, gross: yen(7_680_000) },
        { rate: 8, category: 2, gross: yen(10_240_000) },
        { rate: 10, category: 5, gross: yen(280_000) },
      ],
      returns: [{ rate: 10, category: 2, gross: yen(11_000) }],
      badDebts: { 10: yen(22_000) },
      nonTaxable: yen(5_000),
      outOfScope: yen(3_000),
    })
    const sheet = build({ taxableSales: sales })
    expect(brief(itemsOf(sheet, 'consumption/sales/2'))).toEqual([
      '入 売上（収入）金額: 17920000',
      '確 課税取引金額: 17920000',
      '入 うち税率6.24％（軽減税率）適用分: 10240000',
      '選 売上げに係る対価の返還等の金額がありますか: はい',
      '入 売上げに係る対価の返還等の金額・税率7.8％適用分: 11000',
    ])
    expect(brief(itemsOf(sheet, 'consumption/sales/5'))).toEqual([
      '入 売上（収入）金額: 288000',
      '入 非課税取引分: 5000',
      '入 不課税取引分: 3000',
      '確 課税取引金額: 280000',
      '選 発生した貸倒金がありますか: はい',
      '入 発生した貸倒金・税率7.8％適用分: 22000',
    ])
  })

  it('税のかからない売上は、既定の区分に売上が無くても、1つの画面だけに入れる', () => {
    const only1 = {
      sales: [{ rate: 10, category: 1, gross: yen(3_300_000) }],
    } satisfies Partial<TaxableSales>
    const amounts = (over: Partial<TaxableSales>) =>
      build({ taxableSales: taxable({ ...only1, ...over }) })
        .groups.filter((g) => g.id.startsWith('consumption/sales/'))
        .map((g) => [g.id.slice(-1), g.items[0].amount])
    expect(amounts({ exports: yen(1_000_000) })).toEqual([
      ['1', 3_300_000],
      ['5', 1_000_000],
    ])
    expect(amounts({ badDebts: { 10: yen(22_000) } })).toEqual([['1', 3_300_000]])
    expect(
      find(
        itemsOf(
          build({ taxableSales: taxable({ ...only1, badDebts: { 10: yen(22_000) } }) }),
          'consumption/sales/1',
        ),
        '発生した貸倒金・税率7.8％適用分',
      ).amount,
    ).toBe(22_000)
  })

  it('事業で使っていた固定資産を売った代金は、事業の売上と別の画面に入れる', () => {
    const sheet = build({
      taxableSales: taxable({ assetSales: [{ rate: 10, category: 4, gross: yen(300_000) }] }),
    })
    expect(itemsOf(sheet, 'consumption/kinds').map((i) => i.field)).toEqual([
      '事業所得（営業等）がある',
      '第5種事業',
      '業務用固定資産等の譲渡所得がある',
    ])
    expect(itemsOf(sheet, 'consumption/sales/5')[0].amount).toBe(11_000_000)
    expect(itemsOf(sheet, 'consumption/asset-sales')[0].amount).toBe(300_000)
  })

  it('2割特例は、事業区分を分けない', () => {
    const special = consumption({
      calc: computeConsumptionTax({ method: 'special20', ...taxable() }),
      specialRelief: { rate: 20, applied: true, withinSalesLimit: true },
    })
    const sheet = build({ consumption: special })
    expect(find(itemsOf(sheet, 'consumption/start'), '2割特例を適用しますか').value).toBe('はい')
    expect(itemsOf(sheet, 'consumption/kinds')).toHaveLength(1)
    expect(itemsOf(sheet, 'consumption/sales')[0].amount).toBe(11_000_000)
    expect(find(itemsOf(sheet, 'consumption/method'), '控除方式').value).toBe('2割特例')
    expect(sheet.checksum.consumptionTotal).toBe(200_000)
  })

  it('輸出などの免税売上は、売上に含めたうえで「免税取引分」に入れる。返品も免税の分を分ける', () => {
    const sheet = build({
      taxableSales: taxable({ exports: yen(4_100_000), exportReturns: yen(100_000) }),
    })
    expect(brief(itemsOf(sheet, 'consumption/sales/5'))).toEqual([
      '入 売上（収入）金額: 15100000',
      '入 免税取引分: 4100000',
      '確 課税取引金額: 11000000',
      '選 売上げに係る対価の返還等の金額がありますか: はい',
      '入 売上げに係る対価の返還等の金額・免税取引に係るもの: 100000',
    ])
  })

  it('年の途中で課税事業者になった年は、その日からの売上だけを入れる', () => {
    const asked = (over: Partial<ConsumptionTaxReturn>) =>
      find(
        itemsOf(build({ consumption: consumption(over) }), 'consumption/start'),
        '年の途中から新たに課税事業者となりましたか',
      )
    expect(asked({}).value).toBe('いいえ')
    expect(asked({ taxableFrom: '2026-07-01' })).toMatchObject({
      value: 'はい',
      note: expect.stringContaining('7月1日から'),
    })
    expect(
      itemsOf(
        build({ consumption: consumption({ taxableFrom: '2026-07-01' }) }),
        'consumption/sales/5',
      )[0].note,
    ).toMatch(/^7月1日からの分だけ/)
  })

  it('基準期間の課税売上高が分からなければ、本人に聞く', () => {
    const sheet = build({
      consumption: consumption({
        basePeriod: { year: 2024, sales: null, source: null, untaxed: null },
      }),
    })
    expect(find(itemsOf(sheet, 'consumption/start'), '基準期間（2024年）の課税売上高').kind).toBe(
      'ask',
    )
  })
})

describe('申告と納付の期限', () => {
  it('所得税は翌年3月15日、消費税は翌年3月31日', () => {
    expect(filingDeadline(2026, 'income_tax')).toBe('2027-03-15')
    expect(filingDeadline(2026, 'consumption')).toBe('2027-03-31')
  })

  it('土日に当たれば次の月曜', () => {
    expect(filingDeadline(2025, 'income_tax')).toBe('2026-03-16') // 3/15 は日曜
    expect(filingDeadline(2024, 'income_tax')).toBe('2025-03-17') // 3/15 は土曜
    expect(filingDeadline(2023, 'consumption')).toBe('2024-04-01') // 3/31 は日曜
  })
})
