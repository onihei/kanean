/** 和暦の年。申告書の様式と作成コーナーは、年分や取得年月を和暦で書く。 */
export interface EraYear {
  era: '令和' | '平成' | '昭和'
  year: number
}

/** 日付（YYYY-MM-DD）の和暦。改元の日で分ける。 */
export function eraOf(date: string): EraYear {
  const year = Number(date.slice(0, 4))
  if (date >= '2019-05-01') return { era: '令和', year: year - 2018 }
  if (date >= '1989-01-08') return { era: '平成', year: year - 1988 }
  return { era: '昭和', year: year - 1925 }
}

const eraText = ({ era, year }: EraYear): string => `${era}${year === 1 ? '元' : year}年`

/** 「令和8年」。年分の呼び方なので、その年の終わりの元号で呼ぶ（2019年分は令和元年分）。 */
export const eraYearText = (year: number): string => eraText(eraOf(`${year}-12-31`))

/** 「令和6年8月」。 */
export const eraMonthText = (date: string): string =>
  `${eraText(eraOf(date))}${Number(date.slice(5, 7))}月`
