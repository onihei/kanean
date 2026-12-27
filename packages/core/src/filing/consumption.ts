import {
  yen,
  type BusinessCategory,
  type ConsumptionTaxCalc,
  type ConsumptionTaxReturn,
  type FilingSheetGroup,
  type FilingSheetItem,
  type TaxRate,
  type Yen,
} from '@kanean/shared'
import type { ConsumptionSalesLine, TaxableSales } from '../consumptionTax.js'
import { ask, CHECKSUM_NOTE, known, money, screen, text } from './items.js'
import type { FilingProfile } from './sheet.js'

/** 作成コーナーでの税率の書き方（国税分）。 */
const RATE_LABEL: Readonly<Record<TaxRate, string>> = {
  10: '税率7.8％適用分',
  8: '税率6.24％（軽減税率）適用分',
  1: '税率0.78％（飲食料品）適用分',
}
const LOWER_RATES: readonly TaxRate[] = [8, 1]

const grossOf = (
  lines: readonly ConsumptionSalesLine[],
  match: (l: ConsumptionSalesLine) => boolean = () => true,
): Yen => yen(lines.filter(match).reduce((sum, l) => sum + l.gross, 0))

export function consumptionGroups(
  calc: ConsumptionTaxCalc,
  ct: ConsumptionTaxReturn,
  taxable: TaxableSales,
  profile: FilingProfile,
): FilingSheetGroup[] {
  const special = calc.method !== 'simplified'
  // 事業区分を選ぶのは簡易課税だけ。特例と、税率 1% の飲食料品は事業区分を問わない。
  const used = special ? [] : categoriesOf(taxable, ct.businessCategory)
  const rows = special ? [null] : used
  const assetSales = grossOf(taxable.assetSales)
  return [
    screen(
      'consumption',
      'start',
      '一般課税・簡易課税の条件判定等',
      conditionItems(ct, special, profile),
      {
        guide:
          '「作成する申告書等の選択」で「消費税」を選び、［データを読み込まずに…作成開始］から進む',
      },
    ),
    screen('consumption', 'kinds', special ? '所得区分の選択' : '所得区分・事業区分の選択', [
      text('select', '事業所得（営業等）がある', 'チェックする'),
      ...used.map((c) => text('select', `第${c}種事業`, 'チェックする')),
      ...(assetSales !== 0
        ? [
            text(
              'select',
              '業務用固定資産等の譲渡所得がある',
              'チェックする',
              '事業で使っていた固定資産を売った年',
            ),
          ]
        : []),
    ]),
    ...rows.map((category, i) =>
      screen(
        'consumption',
        category === null ? 'sales' : `sales/${category}`,
        '事業所得（営業等）の売上（収入）金額等の入力',
        salesItems(taxable, category, i === 0, ct),
        {
          subject: category === null ? null : `第${category}種事業`,
          guide: '「売上（収入）金額等の入力」の一覧で、区分の［＞］を押して開く',
        },
      ),
    ),
    ...(assetSales !== 0
      ? [
          screen(
            'consumption',
            'asset-sales',
            '業務用固定資産等の譲渡の金額の入力',
            [
              money(
                'input',
                '売上（収入）金額',
                assetSales,
                special
                  ? '事業に使っていた割合の分だけ'
                  : '事業に使っていた割合の分だけ。事業区分を聞かれたら第4種',
              ),
              ...lowerRateItems(taxable.assetSales),
            ],
            { guide: '「売上（収入）金額等の入力」の一覧で［＞］を押して開く' },
          ),
        ]
      : []),
    ...(ct.specialRelief && ct.specialRelief.withinSalesLimit !== false
      ? [
          screen('consumption', 'method', '仕入税額控除の控除方式の選択', [
            text(
              'select',
              '控除方式',
              special ? `${ct.specialRelief.rate / 10}割特例` : '簡易課税',
              '提出した後では、もう一方に変えられない',
            ),
          ]),
        ]
      : []),
    screen('consumption', 'interim', '中間納付税額等の入力', [
      money(
        'input',
        '中間納付税額',
        calc.interim.national,
        calc.interim.national === 0 ? '中間申告をしていなければ0' : null,
      ),
      money('input', '中間納付譲渡割額', calc.interim.local),
    ]),
    screen('consumption', 'result', '計算結果の確認', [
      money('verify', '課税標準額', calc.taxBase.total),
      money('verify', '消費税額', calc.salesTax.total),
      money('verify', '控除対象仕入税額', calc.purchaseCredit.total),
      money('verify', '差引税額', calc.nationalTax),
      money('verify', '地方消費税の納税額', calc.localTax),
      money('verify', '消費税及び地方消費税の合計税額', calc.payable, CHECKSUM_NOTE),
    ]),
    screen('consumption', 'owner', '納税地等入力', [
      ask('納付方法', '振替納税・ダイレクト納付・クレジットカード・コンビニなど'),
      known('納税地', profile.address, '設定の「事業者」に入れると、ここに入る'),
      known('提出先税務署', profile.taxOffice, '設定の「事業者」に入れると、ここに入る'),
      known('氏名', profile.ownerName, '設定の「事業者」に入れると、ここに入る'),
      ask('マイナンバーの入力と送信', '本人が行う'),
    ]),
  ]
}

function conditionItems(
  ct: ConsumptionTaxReturn,
  special: boolean,
  profile: FilingProfile,
): FilingSheetItem[] {
  const base = `基準期間（${ct.basePeriod.year}年）の課税売上高`
  return [
    ct.basePeriod.sales === null
      ? ask(base, '税抜の額。「消費税」の画面に入れると、ここに入る')
      : money('input', base, ct.basePeriod.sales),
    profile.invoiceRegNo
      ? text('select', 'インボイス（適格請求書）発行事業者ですか', 'はい')
      : ask(
          'インボイス（適格請求書）発行事業者ですか',
          '設定の「事業者」に登録番号を入れると、「はい」になる',
        ),
    ...(ct.specialRelief
      ? [
          text(
            'select',
            '年の途中から新たに課税事業者となりましたか',
            ct.taxableFrom ? 'はい' : 'いいえ',
            ct.taxableFrom
              ? `${dayText(ct.taxableFrom)}から。この後の売上は、この日からの分だけを入れる`
              : '出てこないこともある',
          ),
          text(
            'select',
            `${ct.specialRelief.rate / 10}割特例を適用しますか`,
            special ? 'はい' : 'いいえ',
          ),
        ]
      : []),
    text(
      'select',
      '簡易課税制度を選択していますか',
      ct.taxMethod === 'simplified' ? 'はい' : 'いいえ',
    ),
    text('select', '経理方式', '税込経理'),
  ]
}

const dayText = (date: string): string => `${Number(date.slice(5, 7))}月${Number(date.slice(8))}日`

/** 事業区分を持たない売上（輸出などの免税・非課税・対象外）。 */
const uncategorized = ({ exports, exportReturns, nonTaxable, outOfScope }: TaxableSales): boolean =>
  [exports, exportReturns, nonTaxable, outOfScope].some((v) => v !== 0)

/** 売上か返品のある事業区分。1% の飲食料品や、かからない売上だけのときは、既定の区分に入れる。 */
function categoriesOf(taxable: TaxableSales, fallback: BusinessCategory): BusinessCategory[] {
  const found = new Set([...taxable.sales, ...taxable.returns].map((l) => l.category))
  if (found.size === 0 || uncategorized(taxable)) found.add(fallback)
  return [...found].sort((a, b) => a - b)
}

/** 区分1つ分の売上。税のかからない売上と貸倒れは事業区分を持たないので、既定の区分（無ければ先頭）に入れる。 */
function salesItems(
  taxable: TaxableSales,
  category: BusinessCategory | null,
  first: boolean,
  { businessCategory: fallback, taxableFrom }: ConsumptionTaxReturn,
): FilingSheetItem[] {
  const mine = (l: ConsumptionSalesLine): boolean => category === null || l.category === category
  const sales = taxable.sales.filter(mine)
  const returns = taxable.returns.filter(mine)
  const main =
    category === null ||
    category === fallback ||
    (first && !taxable.sales.some((l) => l.category === fallback))
  const none = yen(0)
  const { exports, exportReturns, nonTaxable, outOfScope } = main
    ? taxable
    : { exports: none, exportReturns: none, nonTaxable: none, outOfScope: none }
  const badDebts = main
    ? ([8, 10, 1] as const).flatMap((rate) =>
        taxable.badDebts[rate] ? [{ rate, gross: taxable.badDebts[rate] }] : [],
      )
    : []
  const byRate = (field: string, amounts: readonly { rate: TaxRate; gross: Yen }[]) =>
    amounts.length === 0
      ? []
      : [
          text('select', `${field}がありますか`, 'はい'),
          ...amounts.map((a) => money('input', `${field}・${RATE_LABEL[a.rate]}`, a.gross)),
        ]
  const returned = ([8, 10, 1] as const)
    .map((rate) => ({ rate, gross: grossOf(returns, (l) => l.rate === rate) }))
    .filter((r) => r.gross !== 0)
  const RETURNS = '売上げに係る対価の返還等の金額'
  const notes = [
    ...(taxableFrom ? [`${dayText(taxableFrom)}からの分だけ`] : []),
    ...(returned.length > 0 || exportReturns !== 0 ? ['返品や値引きを引く前の額'] : []),
    '雑収入や、消費税のかからない収入も含む',
  ]
  return [
    money(
      'input',
      '売上（収入）金額',
      yen(grossOf(sales) + exports + nonTaxable + outOfScope),
      notes.join('。'),
    ),
    ...(exports !== 0
      ? [money('input', '免税取引分', exports, '輸出や、海外の取引先への仕事など')]
      : []),
    ...(nonTaxable !== 0 ? [money('input', '非課税取引分', nonTaxable)] : []),
    ...(outOfScope !== 0 ? [money('input', '不課税取引分', outOfScope)] : []),
    money('verify', '課税取引金額', grossOf(sales)),
    ...lowerRateItems(sales),
    ...(returned.length === 0 && exportReturns !== 0
      ? [text('select', `${RETURNS}がありますか`, 'はい')]
      : []),
    ...byRate(RETURNS, returned),
    ...(exportReturns !== 0
      ? [money('input', `${RETURNS}・免税取引に係るもの`, exportReturns)]
      : []),
    ...byRate('発生した貸倒金', badDebts),
  ]
}

const lowerRateItems = (lines: readonly ConsumptionSalesLine[]): FilingSheetItem[] =>
  LOWER_RATES.flatMap((rate) => {
    const gross = grossOf(lines, (l) => l.rate === rate)
    return gross === 0 ? [] : [money('input', `うち${RATE_LABEL[rate]}`, gross)]
  })
