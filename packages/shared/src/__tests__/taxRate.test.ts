import { describe, expect, it } from 'vitest'
import { categoryOnDate, foodTaxRate, isReducedRate } from '../taxRate.js'

const category = (
  rate: number | null,
  direction: string,
  adjustment = 'none',
  simplifiedCategory: string | null = null,
) => ({ rate, direction, adjustment, simplifiedCategory })
const purchase8 = category(8, 'purchase')
const purchase1 = category(1, 'purchase')
const sale8 = category(8, 'sale')
const sale8Second = category(8, 'sale', 'none', '第2種')
const sale1 = category(1, 'sale')
const purchase10 = category(10, 'purchase')
const purchase8Return = category(8, 'purchase', 'return')
const all = [purchase10, purchase8, purchase1, sale8Second, sale8, sale1, purchase8Return]

describe('foodTaxRate', () => {
  it('令和9年4月1日から令和11年3月31日までの2年間だけ 1%', () => {
    expect(['2027-03-31', '2027-04-01', '2029-03-31', '2029-04-01'].map(foodTaxRate)).toEqual([
      8, 1, 1, 8,
    ])
  })
  it('1% も 8% も、軽減税率の対象として表示する', () => {
    expect([10, 8, 1, 0, null].map(isReducedRate)).toEqual([false, true, true, false, false])
  })
})

describe('categoryOnDate', () => {
  it('期間に入ったら 8% を 1% に、終わったら 8% に読み替える', () => {
    expect(categoryOnDate(all, purchase8, '2027-04-01', '仕入高')).toBe(purchase1)
    expect(categoryOnDate(all, purchase1, '2029-04-01', '仕入高')).toBe(purchase8)
    expect(categoryOnDate(all, sale8Second, '2027-04-01', '仕入高')).toBe(sale1)
    expect(categoryOnDate(all, sale1, '2027-03-31', '仕入高')).toBe(sale8)
  })
  it('標準税率と、返品・値引きは変えない（返品は売ったときの税率で計算する）', () => {
    expect(categoryOnDate(all, purchase10, '2027-04-01', '仕入高')).toBe(purchase10)
    expect(categoryOnDate(all, purchase8Return, '2027-04-01', '仕入高')).toBe(purchase8Return)
  })
  it('新聞の定期購読は 8% のまま', () => {
    expect(categoryOnDate(all, purchase8, '2027-04-01', '新聞図書費')).toBe(purchase8)
  })
  it('1% の税区分がまだ無い帳簿では、そのままにする', () => {
    expect(categoryOnDate([purchase8], purchase8, '2027-04-01', '仕入高')).toBe(purchase8)
  })
})
