import { type Yen, yen, applyRate } from '@kanean/shared'
import { incomeTaxBracket } from './incomeTax.js'
import { residentBasicDeduction } from './taxYear.js'

/**
 * 納税予測・期中 what-if シミュレーション（roadmap の差別化機能）の純関数群。
 *
 * 期中実績の年換算（annualizeIncome）と、所得税以外の概算税目（住民税・個人事業税）を持つ。
 * 所得税・復興税は computeIncomeTaxReturn、消費税は computeConsumptionTax を組成層（server）が
 * 本モジュールの年換算結果に適用する。
 *
 * ⚠️ legalRisk:medium — いずれも「参考値・税理士確認前」の概算であり申告値には使わない。
 *    住民税・事業税の税率/控除は自治体・業種・税制改正で変わる（PRD R-3 の外部データ化と同課題）。
 */

/**
 * 期中実績の年換算: actualIncome × months / elapsedMonths（applyRate の整数按分・floor）。
 * months は1年のうち事業をする月数（年の途中で開業した年は、開業した月から12月まで）。
 *
 * 設計判断: elapsedMonths は 1..12 の整数のみ受け付け、0・12超・非整数は RangeError で弾く。
 * 「入力どおり返す」フォールバックは、組成層のバグ（経過0ヶ月・13ヶ月年度など）を黙って通して
 * 予測額を歪めるため採らない（rateFraction の「黙って近似しない」方針と同じ）。
 * elapsedMonths=months は恒等。負の実績（期中赤字）もそのまま年換算する（floor は −∞ 方向）。
 */
export function annualizeIncome(actualIncome: Yen, elapsedMonths: number, months = 12): Yen {
  if (
    !Number.isInteger(elapsedMonths) ||
    elapsedMonths < 1 ||
    elapsedMonths > months ||
    months > 12
  ) {
    throw new RangeError(`elapsedMonths は 1..${months} の整数を要求（got ${elapsedMonths}）`)
  }
  return applyRate(actualIncome, months, elapsedMonths, 'floor')
}

/** 住民税所得割の標準税率（%。市町村民税6%＋道府県民税4%）。 */
export const RESIDENT_TAX_RATE_PERCENT = 10
/** 住民税均等割の概算額（円。均等割4,000円＋森林環境税1,000円。自治体の超過課税は考慮しない）。 */
export const RESIDENT_TAX_PER_CAPITA = yen(5_000)

/** 地方税の、納める額の端数処理（100円未満は切り捨てる）。 */
const floor100 = (amount: number): Yen => yen(Math.floor(amount / 100) * 100)

export interface ResidentTaxInput {
  /** 所得の年分（課税は翌年度）。 */
  year: number
  /** 合計所得金額（前の年からの赤字を引く前）。 */
  totalIncome: Yen
  /** 前の年からの赤字のうち、今年の所得から引く額（所得税と同じだけ引ける）。 */
  carriedLosses?: Yen
  /** 基礎控除と寄附金控除**以外**の所得控除の合計。 */
  otherDeductions: Yen
  /** ふるさと納税。住民税では所得から引かず、税額から引く。 */
  donation?: { amount: Yen; incomeTaxTaxable: Yen }
}

export interface ResidentTaxEstimate {
  /** 課税所得（住民税の基礎控除で計算・千円未満切捨て）。 */
  taxableIncome: Yen
  /** 所得割（ふるさと納税の分を引く前）。 */
  incomeLevy: Yen
  /** 所得割（ふるさと納税の分を引いた後。100円未満切捨て）＋均等割。 */
  total: Yen
}

/**
 * 住民税の概算: 所得割（課税所得 × 10%・floor）＋均等割 5,000円。
 *
 * 基礎控除は所得税と別（43万円）なので、課税所得は住民税の側で計算し直す。所得税の課税所得を
 * 流用すると、所得税の基礎控除が上がった年分で差が 104万−43万＝61万円 × 10% ＝ 約6万円になる。
 * 概算前提: 基礎控除以外の控除額は所得税と同額とみなす（実際は生命保険料・扶養などが数万円ずつ
 * 小さい）。調整控除・非課税限度額の細則は扱わない。課税所得が0なら均等割も含めて0。
 */
export function estimateResidentTax(input: ResidentTaxInput): ResidentTaxEstimate {
  const deductions = input.otherDeductions + residentBasicDeduction(input.year, input.totalIncome)
  const taxable =
    Math.floor(Math.max(0, input.totalIncome - (input.carriedLosses ?? 0) - deductions) / 1000) *
    1000
  if (taxable <= 0) return { taxableIncome: yen(0), incomeLevy: yen(0), total: yen(0) }
  const incomeLevy = applyRate(yen(taxable), RESIDENT_TAX_RATE_PERCENT, 100, 'floor')
  const credit = input.donation ? residentDonationCredit(incomeLevy, input.donation) : 0
  return {
    taxableIncome: yen(taxable),
    incomeLevy,
    total: yen(floor100(incomeLevy - credit) + RESIDENT_TAX_PER_CAPITA),
  }
}

/** 所得税で戻る分を除いた割合（90% − 所得税の限界税率 × 1.021）。整数にするため 100,000 倍で返す。 */
const donationShare = (taxableIncome: Yen): number =>
  90_000 - Math.round(incomeTaxBracket(taxableIncome).rate * 100) * 1_021

/**
 * ふるさと納税で住民税から引かれる額。
 *   基本分 = (寄附額 − 2,000円) × 10%
 *   特例分 = (寄附額 − 2,000円) × (90% − 所得税の限界税率 × 1.021)。所得割の 20% まで
 */
function residentDonationCredit(
  incomeLevy: Yen,
  { amount, incomeTaxTaxable }: { amount: Yen; incomeTaxTaxable: Yen },
): Yen {
  const base = Math.max(0, amount - 2_000)
  const special = Math.min(
    Math.floor((base * donationShare(incomeTaxTaxable)) / 100_000),
    Math.floor(incomeLevy / 5),
  )
  return yen(Math.min(incomeLevy, Math.floor(base / 10) + special))
}

/**
 * ふるさと納税の上限の目安（自己負担が 2,000円で済む寄附額）。
 *   所得割 × 20% ÷ (90% − 所得税の限界税率 × 1.021) ＋ 2,000円
 * 千円未満は切り捨てる（上限を超えると超過分が自己負担になるため、小さい側に寄せる）。
 */
export function estimateDonationLimit(incomeLevy: Yen, taxableIncome: Yen): Yen {
  if (incomeLevy <= 0) return yen(0)
  const base = Math.floor((incomeLevy * 20_000) / donationShare(taxableIncome))
  return yen(Math.floor((base + 2_000) / 1000) * 1000)
}

/** 予定納税がいる基準額（前年分の申告納税額がこの額以上）。 */
export const PREPAYMENT_THRESHOLD = yen(150_000)

/**
 * 翌年の予定納税の1回分（7月と11月の2回）。要らなければ 0。
 * assessed は、その年分の所得税から源泉徴収された分を引いた額（予定納税を引く前）。3分の1ずつで、100円未満は切り捨てる。
 */
export function nextYearPrepayment(assessed: Yen): Yen {
  return assessed < PREPAYMENT_THRESHOLD ? yen(0) : yen(Math.floor(assessed / 300) * 100)
}

/** 個人事業税の事業主控除（年額290万円）。 */
export const BUSINESS_TAX_OWNER_DEDUCTION = yen(2_900_000)
/** 個人事業税の標準税率（%。第1種事業ほか大半の業種＝5%）。 */
export const BUSINESS_TAX_RATE_PERCENT = 5

/**
 * 個人事業税の概算: max(0, 事業所得 − 事業主控除290万円) × 5%（100円未満切捨て）。マイナスは0。
 *
 * 概算前提:
 * - businessIncome は**青色申告特別控除前**の事業所得（㊸相当）を渡す（事業税に青色控除の適用はない）。
 * - 税率は5%（畜産業等は4%、あん摩・マッサージ等は3%。かからない業種もある）。
 * - 年の途中で開業した年は、事業主控除が月割りになる（千円未満の端数は切上げ）。
 */
export function estimateBusinessTax(businessIncome: Yen, monthsOfBusiness = 12): Yen {
  const deduction = Math.ceil((BUSINESS_TAX_OWNER_DEDUCTION * monthsOfBusiness) / 12_000) * 1_000
  return floor100(
    applyRate(
      yen(Math.max(0, businessIncome - deduction)),
      BUSINESS_TAX_RATE_PERCENT,
      100,
      'floor',
    ),
  )
}
