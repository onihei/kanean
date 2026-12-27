import {
  yen,
  type BlueStatementReport,
  type BusinessSettingsView,
  type ConsumptionTaxReturn,
  type FilingInstructionSheet,
  type IncomeTaxReturn,
} from '@kanean/shared'
import type { TaxableSales } from '../consumptionTax.js'
import { consumptionGroups } from './consumption.js'
import { incomeTaxGroups } from './incomeTax.js'
import { statementGroups } from './statement.js'

/**
 * 入力指示書の射影（filing spec / docs/filing-corner-mapping.md）。
 *
 * tax-return が組み立てた決算書・所得税・消費税の金額を、確定申告書等作成コーナーの画面の順に並べる。
 * **税額や償却費をここで計算し直さない**。金額は組成の値か、画面の欄に合わせてそれを足し合わせたもの。
 * コーナーが自分で計算する欄は verify にして、転記の誤りをその場で見つけられるようにする。
 */

/** 申告書に書く、申告する人と事業の情報。 */
export type FilingProfile = Pick<
  BusinessSettingsView,
  | 'ownerName'
  | 'ownerNameKana'
  | 'postalCode'
  | 'address'
  | 'phone'
  | 'businessName'
  | 'industry'
  | 'taxOffice'
  | 'invoiceRegNo'
>

export interface FilingProjectionInput {
  fiscalYearId: number
  /** 年分（暦年）。 */
  year: number
  blueStatement: BlueStatementReport
  incomeTax: IncomeTaxReturn
  consumption: ConsumptionTaxReturn
  taxableSales: TaxableSales
  profile: FilingProfile
}

export function buildFilingInstructionSheet({
  fiscalYearId,
  year,
  blueStatement,
  incomeTax,
  consumption,
  taxableSales,
  profile,
}: FilingProjectionInput): FilingInstructionSheet {
  const { calc } = consumption
  return {
    fiscalYearId,
    year,
    groups: [
      ...statementGroups(blueStatement, profile, year),
      ...incomeTaxGroups(incomeTax, blueStatement, profile),
      ...(calc ? consumptionGroups(calc, consumption, taxableSales, profile) : []),
    ],
    checksum: {
      incomeTaxPayable: incomeTax.payable,
      incomeTaxRefund: incomeTax.refund,
      incomeTaxPartial: incomeTax.otherIncome,
      consumptionNational: calc?.nationalTax ?? yen(0),
      consumptionLocal: calc?.localTax ?? yen(0),
      consumptionTotal: calc?.payable ?? yen(0),
    },
    consumptionApplicable: calc != null,
    disclaimer:
      '確定した仕訳から計算した参考値で、提出できるかどうかを判定するものではありません。' +
      '送信する前に作成コーナーの計算結果と見比べ、最終確認は税理士に委ねてください。',
  }
}
