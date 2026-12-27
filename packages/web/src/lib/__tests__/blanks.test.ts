import { yen, type BlueStatementReport, type IncomeTaxReturn } from '@kanean/shared'
import { describe, expect, it } from 'vitest'
import { incomeTaxBlanks, payeeGaps, statementBlanks } from '../blanks.js'

const incomeTax = (over: object = {}): IncomeTaxReturn =>
  ({
    deductions: [],
    worksheet: {},
    incomeDetail: [],
    refund: yen(0),
    ...over,
  }) as unknown as IncomeTaxReturn
const statement = (over: object = {}): BlueStatementReport =>
  ({
    salary: { rows: [] },
    senju: { rows: [] },
    rent: { rows: [] },
    interest: { rows: [] },
    professionalFees: { rows: [] },
    ...over,
  }) as unknown as BlueStatementReport

describe('様式で空けてある欄', () => {
  it('所得税: 誰でも書く欄のほかは、使った控除の分だけ', () => {
    const always = ['マイナンバー・生年月日', '1月1日の住所', '世帯主の氏名と続柄']
    expect(incomeTaxBlanks(incomeTax())).toEqual(always)
    const deduction = (key: string, source = 'worksheet') => ({ key, amount: yen(10_000), source })
    expect(
      incomeTaxBlanks(
        incomeTax({
          deductions: [
            deduction('spouse'),
            deduction('lifeInsurance', 'manual'),
            { ...deduction('donation'), amount: yen(0) },
          ],
          refund: yen(12_000),
        }),
      ),
    ).toEqual([...always, '配偶者の氏名・生年月日', '生命保険料の払った額', '還付金の受取口座'])
  })

  it('決算書: 給与や専従者がいれば、帳簿に無い欄を挙げる。名前が分からなければ氏名も', () => {
    expect(statementBlanks(statement())).toEqual([])
    expect(
      statementBlanks(
        statement({
          salary: { rows: [{ name: '架空 花子', amount: yen(1) }] },
          senju: { rows: [{ name: null, amount: yen(1) }] },
        }),
      ),
    ).toEqual([
      '給料賃金の年齢・従事月数・源泉徴収税額',
      '専従者の氏名・続柄・年齢・従事月数・源泉徴収税額',
    ])
  })

  it('決算書: 仕訳や取引先に足せば入る支払先を、ほかの空欄と分けて挙げる', () => {
    const rent = {
      rows: [
        { name: '架空不動産', address: null, paid: yen(960_000) },
        { name: null, address: null, paid: yen(120_000) },
      ],
    }
    const professionalFees = {
      rows: [
        { name: '架空税理士事務所', address: '東京都架空区1-1', paid: yen(110_000) },
        { name: null, address: null, paid: yen(5_000) },
      ],
    }
    expect(payeeGaps(statement({ rent, professionalFees }))).toEqual({
      unnamedRent: 120_000,
      noAddress: ['架空不動産'],
    })
    expect(statementBlanks(statement({ rent }))).toEqual(['地代家賃の支払先・賃借物件'])
    expect(payeeGaps(statement())).toEqual({ unnamedRent: 0, noAddress: [] })
  })
})
