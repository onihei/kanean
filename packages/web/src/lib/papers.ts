/** 国税庁の様式に記入して作る書類（PDF はサーバが作る）。 */
export const PAPERS = {
  statement: { path: '/api/tax-return/blue-statement.pdf', name: '青色申告決算書' },
  incomeTax: { path: '/api/tax-return/income-tax.pdf', name: '確定申告書' },
  consumption: { path: '/api/tax-return/consumption.pdf', name: '消費税申告書' },
} as const

export type PaperKey = keyof typeof PAPERS

export const paperFilename = (paper: PaperKey, year: number): string =>
  `${PAPERS[paper].name}_${year}年分.pdf`
