import { useDeferredValue, useState } from 'react'
import { api, type TaxForecast } from '../../api.js'
import { deadlineText } from '../../lib/date.js'
import { yen } from '../../lib/format.js'
import { useQuery } from '../../lib/query.js'
import { MoneyInput } from '../../ui/inputs.js'
import { Panel } from '../../ui/layout.js'
import { Money } from '../../ui/Money.js'

/** 個人事業税のかかる業種の一覧（東京都主税局。業種は全国共通）。 */
const BUSINESS_TYPES = 'https://www.tax.metro.tokyo.lg.jp/kazei/work/kojin_ji'

/** 消費税を計算できない計算方法。 */
const GENERAL = '計算できません（一般課税）'

/** 1年分の税金の見込みと、納める時期。経費や控除を増やしたときの違いも試せる。 */
export function TaxForecastPanel({ forecast, year }: { forecast: TaxForecast; year: number }) {
  const { projected, prepaid, atFiling, elapsedMonths, months, lastMonth } = forecast
  const { incomeTax, consumption } = atFiling
  const whenOf = ({ amount, due, filed }: TaxForecast['atFiling']['incomeTax']) =>
    filed ? '申告ずみ' : amount < 0 ? '申告すると戻る額' : `${deadlineText(due)}まで`
  const taxes = [
    { name: '所得税', amount: incomeTax.amount, when: whenOf(incomeTax), filed: incomeTax.filed },
    {
      name: '消費税',
      amount: forecast.consumptionNote ? null : consumption.amount,
      when: forecast.consumptionNote ?? whenOf(consumption),
      filed: consumption.filed,
    },
    {
      name: '住民税',
      amount: projected.residentTax,
      when: `${year + 1}年6月から4回`,
      filed: false,
    },
    {
      name: '個人事業税',
      amount: projected.businessTax,
      when: `${year + 1}年8月と11月`,
      filed: false,
    },
  ]
  // 戻る税金は、別の税金を納める額からは差し引けない（それぞれの申告で戻り、それぞれの期限に納める）。申告を済ませた税金は、これからの分に数えない。
  const coming = taxes.filter((t) => !t.filed)
  const toPay = coming.reduce((sum, t) => sum + Math.max(0, t.amount ?? 0), 0)
  const refunds = coming.filter((t) => t.amount !== null && t.amount < 0)
  const toReturn = refunds.reduce((sum, t) => sum - t.amount!, 0)
  const yearly = taxes.reduce((sum, t) => sum + (t.amount ?? 0), 0) + prepaid
  const assumed = forecast.assumed
    .map((a) => ({ depreciation: '減価償却', proration: '家事按分' })[a])
    .join('と')
  /** 見込む期間。開業した年は、開業した月から12月まで。 */
  const span = months === 12 ? '1年分' : `${months}か月分`
  // 今月の分がまだなのは、ふつうのこと。先月より前で止まっていたら、少なめに出ていることを言う。
  const behind = lastMonth !== null && lastMonth + 1 < 12 - months + elapsedMonths
  const basis = behind
    ? `${lastMonth}月までの記帳からの概算（残りの月を入れると変わります）`
    : elapsedMonths < months
      ? `${elapsedMonths}か月分の記帳を${span}に延ばした概算`
      : `${span}の記帳からの概算`
  return (
    <Panel title="税金の見込み" note={basis}>
      <div className="forecast">
        <div className="forecast-total">
          <span className="sub small">
            {toPay === 0 && toReturn > 0 ? 'これから戻る見込み' : 'これから納める見込み'}
          </span>
          <Money v={toPay || toReturn} unit zero="0" />
          {toPay > 0 && toReturn > 0 && (
            <span className="small">
              ほかに、{refunds.map((t) => t.name).join('と')}が{yen(toReturn)}戻る見込みです
            </span>
          )}
          {forecast.consumptionNote === GENERAL && (
            <span className="small">消費税は入っていません</span>
          )}
          {prepaid > 0 && (
            <span className="muted small">
              {span}は{yen(yearly)}。うち{yen(prepaid)}は、源泉徴収などで先に納める分です
            </span>
          )}
        </div>
        <table className="plain-table">
          <tbody>
            {taxes.map((t) => (
              <tr key={t.name}>
                <th>{t.name}</th>
                <td className="num">{t.amount === null ? '—' : <Money v={t.amount} zero="0" />}</td>
                <td className="muted when">{t.when}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <WhatIf base={yearly} span={span} />
      {(projected.donationLimit > 0 || forecast.nextYearPrepayment > 0) && (
        <dl className="forecast-hints">
          {projected.donationLimit > 0 && (
            <div>
              <dt>ふるさと納税の目安</dt>
              <dd>
                {yen(projected.donationLimit)}まで
                <span className="muted">（自己負担が2,000円で済む見込みの額）</span>
              </dd>
            </div>
          )}
          {forecast.nextYearPrepayment > 0 && (
            <div>
              <dt>次の年分の前払い</dt>
              <dd>
                {yen(forecast.nextYearPrepayment)}ずつ
                <span className="muted">（{year + 1}年7月と11月の予定納税）</span>
              </dd>
            </div>
          )}
        </dl>
      )}
      <p className="muted small">
        {assumed && `${assumed}は、いまの登録から計算した額で見込んでいます。`}
        国民健康保険料は入っていません。
        {projected.businessTax > 0 && (
          <>
            個人事業税は、
            <a href={BUSINESS_TYPES} target="_blank" rel="noreferrer">
              法律で決まった業種
            </a>
            にかかります。
          </>
        )}
        {forecast.disclaimer}
      </p>
    </Panel>
  )
}

function WhatIf({ base, span }: { base: number; span: string }) {
  const [expense, setExpense] = useState<number | null>(null)
  const [deduction, setDeduction] = useState<number | null>(null)
  const params = useDeferredValue({
    extraExpense: Math.max(0, expense ?? 0),
    extraDeduction: Math.max(0, deduction ?? 0),
  })
  const asked = params.extraExpense > 0 || params.extraDeduction > 0
  const query = useQuery('whatIf', params, () =>
    asked ? api.taxForecast(params) : Promise.resolve(null),
  )
  const change = asked ? query.data?.whatIf?.delta : undefined
  return (
    <div className="what-if">
      <div className="row wrap">
        <strong>もし</strong>
        <label>
          経費を
          <MoneyInput value={expense} onChange={setExpense} placeholder="0" />円
        </label>
        <label>
          所得控除を
          <MoneyInput value={deduction} onChange={setDeduction} placeholder="0" />円
        </label>
        <strong>増やすと</strong>
      </div>
      <output>
        {query.error ? (
          <span className="error-text">{query.error}</span>
        ) : change === undefined ? (
          <span className="muted">
            金額を入れると、税金の違いを計算します（小規模企業共済や iDeCo は所得控除へ）
          </span>
        ) : (
          <>
            税金は
            <b className="num">
              {change === 0
                ? '変わりません'
                : ` ${yen(Math.abs(change))}${change < 0 ? '減ります' : '増えます'}`}
            </b>
            <span className="muted">
              （{span} {yen(base + change)}）
            </span>
          </>
        )}
      </output>
    </div>
  )
}
