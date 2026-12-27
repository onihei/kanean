import { type Yen, yen } from '@kanean/shared'

/**
 * 所得税（確定申告書 第一表）の算出（form-mapping §2 / accounting-spec）。
 *
 * ⚠️ 税率・控除額・復興特別所得税率は税制改正で変わる（PRD R-3）→ **外部データ化**。
 *    下記は令和の所得税の速算表を基準値として保持する（要更新・税理士サインオフ対象）。
 *    legalRisk:high — 累進税率・所得税額・申告納税額は税理士サインオフを経るまで確定値としない。
 */

export interface IncomeTaxBracket {
  /** この区分の課税所得上限（円・以下）。null = 上限なし（最高税率）。 */
  upTo: number | null
  /** 税率。 */
  rate: number
  /** 速算表の控除額（円）。 */
  deduction: number
}

/** 所得税の速算表（令和。課税所得は千円未満切捨て済み前提）。 */
export const INCOME_TAX_BRACKETS_REIWA: readonly IncomeTaxBracket[] = [
  { upTo: 1_949_000, rate: 0.05, deduction: 0 },
  { upTo: 3_299_000, rate: 0.1, deduction: 97_500 },
  { upTo: 6_949_000, rate: 0.2, deduction: 427_500 },
  { upTo: 8_999_000, rate: 0.23, deduction: 636_000 },
  { upTo: 17_999_000, rate: 0.33, deduction: 1_536_000 },
  { upTo: 39_999_000, rate: 0.4, deduction: 2_796_000 },
  { upTo: null, rate: 0.45, deduction: 4_796_000 },
]

/**
 * 基準所得税額に上乗せされる税率（2.1%）。
 * 令和9年分からは復興特別所得税 1.1% と防衛特別所得税 1.0% に分かれるが、合計は変わらない。
 */
export const RECONSTRUCTION_SURTAX_RATE = 0.021

/** 課税所得が属する速算表の区分（限界税率を知りたいとき用）。 */
export function incomeTaxBracket(
  taxableIncome: Yen,
  brackets: readonly IncomeTaxBracket[] = INCOME_TAX_BRACKETS_REIWA,
): IncomeTaxBracket {
  return (
    brackets.find((x) => x.upTo == null || taxableIncome <= x.upTo) ?? brackets[brackets.length - 1]
  )
}

/**
 * 課税される所得金額（千円未満切捨て済み前提）に速算表を適用し、基準所得税額を算出する。
 *   税額 = 課税所得 × 税率 − 控除額（0未満は0）
 */
export function incomeTax(
  taxableIncome: Yen,
  brackets: readonly IncomeTaxBracket[] = INCOME_TAX_BRACKETS_REIWA,
): Yen {
  if (taxableIncome <= 0) return yen(0)
  const b = incomeTaxBracket(taxableIncome, brackets)
  return yen(Math.max(0, Math.floor(taxableIncome * b.rate) - b.deduction))
}

/** 復興特別所得税（基準所得税額 × 2.1%・1円未満切捨て）。 */
export function reconstructionSurtax(baseTax: Yen): Yen {
  if (baseTax <= 0) return yen(0)
  return yen(Math.floor(baseTax * RECONSTRUCTION_SURTAX_RATE))
}

// --- 確定申告書 第一表の計算チェーン（form-mapping §2） -----------------------

/** 申告書様式の端数規約: 課税される所得金額は千円未満切捨て。 */
const floor1000 = (n: number): number => Math.floor(n / 1000) * 1000
/** 申告書様式の端数規約: 申告納税額は百円未満切捨て。 */
const floor100 = (n: number): number => Math.floor(n / 100) * 100

export interface IncomeTaxReturnCalcInput {
  /** 所得の合計（前の年からの赤字を引いた後。第一表⑫）。 */
  totalIncome: Yen
  /** 所得控除の合計（resolveDeductions の結果の合計）。 */
  totalDeductions: Yen
  /** 税額控除（住宅借入金等特別控除など）。税額を超える分は切り捨てる。 */
  taxCredit?: Yen
  /** 源泉徴収税額。 */
  withholding: Yen
  /** 予定納税額。 */
  estimatedPrepaid: Yen
  /** 速算表（既定は令和。税制改正の外部データ化 PRD R-3 と整合）。 */
  brackets?: readonly IncomeTaxBracket[]
}

export interface IncomeTaxReturnCalc {
  /** 課税される所得金額（千円未満切捨て）。 */
  taxableIncome: Yen
  /** 課税所得に対する税額（累進税率）。 */
  baseTax: Yen
  /** 実際に引けた税額控除（baseTax が上限）。 */
  taxCredit: Yen
  /** 再差引所得税額（基準所得税額）。 */
  netTax: Yen
  /** 復興特別所得税（×2.1%。令和9年分からは防衛特別所得税を含む合計）。 */
  surtax: Yen
  /** 所得税及び復興特別所得税の額。 */
  taxWithSurtax: Yen
  /** 申告納税額（黒字は百円未満切捨て・赤字は負のまま）。 */
  declaredTax: Yen
  /** 第3期分の税額（申告納税額 − 予定納税額。負＝還付）。描画層はこれを参照し再計算しない。 */
  balance: Yen
  /** 納める税金。還付の場合は0。 */
  payable: Yen
  /** 還付される税金。納付の場合は0。 */
  refund: Yen
}

/**
 * 確定申告書 第一表の数列計算（純関数・form-mapping §2）:
 *   課税所得 = max(0, 所得の合計 − 控除合計)（千円未満切捨て）
 *   → 税額（速算表）→ 税額控除 → 復興特別所得税（×2.1%）
 *   → − 源泉 = 申告納税額（黒字なら百円未満切捨て）→ − 予定納税 = 第3期分（負＝還付）
 *
 * 百円未満の切捨ては予定納税を引く**前**に行う（手引き「申告納税額」欄）。予定納税が上回って
 * 還付になる場合に、切捨ての位置で還付額が変わる。
 * DB 組成（控除入力の load・源泉の帳簿集計）は server 側（taxreturn/incomeTax.ts）の責務。
 * ⚠️ legalRisk:high — 端数規約・納付/還付分岐は税理士サインオフ対象（ゴールデンテストで固定）。
 */
export function computeIncomeTaxReturn(input: IncomeTaxReturnCalcInput): IncomeTaxReturnCalc {
  const taxableIncome = floor1000(Math.max(0, input.totalIncome - input.totalDeductions))

  const baseTax = incomeTax(yen(taxableIncome), input.brackets ?? INCOME_TAX_BRACKETS_REIWA)
  const taxCredit = Math.min(baseTax, Math.max(0, input.taxCredit ?? 0))
  const netTax = baseTax - taxCredit
  const surtax = reconstructionSurtax(yen(netTax))
  const taxWithSurtax = netTax + surtax

  const afterWithholding = taxWithSurtax - input.withholding
  const declaredTax = afterWithholding > 0 ? floor100(afterWithholding) : afterWithholding
  const balance = declaredTax - input.estimatedPrepaid

  return {
    taxableIncome: yen(taxableIncome),
    baseTax,
    taxCredit: yen(taxCredit),
    netTax: yen(netTax),
    surtax,
    taxWithSurtax: yen(taxWithSurtax),
    declaredTax: yen(declaredTax),
    balance: yen(balance),
    payable: yen(Math.max(0, balance)),
    refund: yen(Math.max(0, -balance)),
  }
}
