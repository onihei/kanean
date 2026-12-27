import type { BlueStatementReport, DeductionKey, IncomeTaxReturn } from '@kanean/shared'

/** 様式の PDF で、帳簿に無いので空けてある欄。紙で出すときは手で書く。当てはまるものだけを返す。 */
const listed = (rows: readonly (readonly [boolean, string])[]): string[] =>
  rows.flatMap(([applies, field]) => (applies ? [field] : []))

export function incomeTaxBlanks({
  deductions,
  worksheet,
  incomeDetail,
  refund,
}: IncomeTaxReturn): string[] {
  const uses = (...keys: DeductionKey[]) =>
    deductions.some((d) => keys.includes(d.key) && d.amount > 0)
  // 控除額だけを入れた控除は、払った額が分からない。
  const typed = (key: DeductionKey) =>
    deductions.some((d) => d.key === key && d.amount > 0 && d.source === 'manual')
  return listed([
    [true, 'マイナンバー・生年月日'],
    [true, '1月1日の住所'],
    [true, '世帯主の氏名と続柄'],
    [uses('spouse'), '配偶者の氏名・生年月日'],
    [uses('dependents', 'specificRelatives'), '扶養する家族の氏名・続柄・生年月日'],
    [typed('lifeInsurance'), '生命保険料の払った額'],
    [typed('earthquakeInsurance'), '地震保険料の払った額'],
    [uses('donation'), worksheet.donation ? '寄附先の所在地と名称' : '寄附先と寄附した額'],
    [uses('casualtyLoss'), '損害の原因・日付・資産の種類'],
    [incomeDetail.length > 0, '源泉徴収された収入の種目（原稿料など）'],
    [refund > 0, '還付金の受取口座'],
  ])
}

/** 帳簿に足せば決算書に入る、支払先の欄。 */
export interface PayeeGaps {
  /** 支払先の分からない地代家賃の額（家事按分の前）。 */
  unnamedRent: number
  /** 住所の入っていない支払先。 */
  noAddress: string[]
}

export function payeeGaps({ rent, interest, professionalFees }: BlueStatementReport): PayeeGaps {
  const payees = [...rent.rows, ...interest.rows, ...professionalFees.rows]
  return {
    unnamedRent: rent.rows.reduce((sum, r) => (r.name === null ? sum + r.paid : sum), 0),
    noAddress: [...new Set(payees.flatMap((r) => (r.name !== null && !r.address ? [r.name] : [])))],
  }
}

export function statementBlanks({
  salary,
  senju,
  rent,
  interest,
  professionalFees,
}: BlueStatementReport): string[] {
  const unnamed = (rows: readonly { name: string | null }[]) => rows.some((r) => r.name === null)
  return listed([
    [
      salary.rows.length > 0,
      `給料賃金の${unnamed(salary.rows) ? '氏名・' : ''}年齢・従事月数・源泉徴収税額`,
    ],
    [
      senju.rows.length > 0,
      `専従者の${unnamed(senju.rows) ? '氏名・' : ''}続柄・年齢・従事月数・源泉徴収税額`,
    ],
    [rent.rows.length > 0, `地代家賃の${unnamed(rent.rows) ? '支払先・' : ''}賃借物件`],
    [interest.rows.some((r) => r.outstanding === null), '借入金の期末の残高'],
    [unnamed(professionalFees.rows), '税理士などの氏名'],
  ])
}
