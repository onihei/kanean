/**
 * 消費税の税率（accounting-spec §2.3）。
 *
 * 飲食料品は、令和9年4月1日から令和11年3月31日までの2年間だけ 1%（国税 0.78%）になる
 * （令和8年法律第102号）。その前後は軽減税率 8%。新聞の定期購読は、期間中も 8% のまま。
 * 適用する税率は、契約や支払いの日ではなく、売り手が品物を引き渡した日で決まる。
 */

/** 10=標準 / 8=軽減 / 1=飲食料品（期間限定）。 */
export type TaxRate = 10 | 8 | 1

/** 書類の明細の税率。0 は輸出免税（海外の相手への売上）、null は消費税の対象外。 */
export type DocumentTaxRate = TaxRate | 0 | null

const RATE_LABELS: Readonly<Record<TaxRate | 0, string>> = {
  10: '10%',
  8: '8%（軽減）',
  1: '1%（飲食料品）',
  0: '輸出免税',
}
export const taxRateLabel = (rate: DocumentTaxRate): string =>
  rate === null ? '対象外' : RATE_LABELS[rate]

/** 飲食料品の税率が 1% になる期間（両端を含む）。 */
export const FOOD_RATE_CUT = { from: '2027-04-01', to: '2029-03-31' } as const

export const inFoodRateCut = (date: string): boolean =>
  date >= FOOD_RATE_CUT.from && date <= FOOD_RATE_CUT.to

/** その日に引き渡した飲食料品の税率。 */
export const foodTaxRate = (date: string): 8 | 1 => (inFoodRateCut(date) ? 1 : 8)

/** 税率の書き方。1% と 8% は軽減税率の対象（請求書や帳簿では「※」などを付ける）。 */
export const isReducedRate = (rate: number | null | undefined): boolean => rate === 8 || rate === 1

/** 軽減 8% のまま変わらない「定期購読の新聞」を記帳する科目。 */
const NEWSPAPER_ACCOUNT = '新聞図書費'

interface RatedCategory {
  rate: number | null
  direction: string
  adjustment: string
  simplifiedCategory: string | null
}

/**
 * 軽減税率の税区分（8% か 1%）を、取引の日の飲食料品の税率のものに読み替える。
 * 科目の既定・自動仕訳ルール・過去の仕訳から決めた税区分に使う。人が選んだ税区分は読み替えない
 * （経過措置で 8% のままの契約などがある）。返品や値引きは、売り買いしたときの税率で計算するので変えない。
 */
export function categoryOnDate<T extends RatedCategory>(
  all: readonly T[],
  category: T,
  date: string,
  accountName: string,
): T {
  const rate = foodTaxRate(date)
  if (
    !isReducedRate(category.rate) ||
    category.rate === rate ||
    category.adjustment !== 'none' ||
    accountName === NEWSPAPER_ACCOUNT
  )
    return category
  return (
    all.find(
      (t) =>
        t.rate === rate &&
        t.direction === category.direction &&
        t.adjustment === 'none' &&
        t.simplifiedCategory === null,
    ) ?? category
  )
}
