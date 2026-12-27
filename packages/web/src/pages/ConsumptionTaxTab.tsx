import { yen as asYen } from '@kanean/shared'
import {
  api,
  type ByTaxRate,
  type ConsumptionCreditOption,
  type ConsumptionMethod,
  type ConsumptionTaxReturn,
  type TaxSalesSummary,
} from '../api.js'
import { CsvButton } from '../components/CsvButton.js'
import { FormPreview } from '../components/FormPreview.js'
import { yen } from '../lib/format.js'
import { ADJ_LABEL, BUSINESS_CATEGORIES, KIND_LABEL } from '../lib/labels.js'
import { settled, useKept, useQuery } from '../lib/query.js'
import { useWorkspace } from '../lib/workspace.js'
import { formatHash } from '../nav/route.js'
import { ScreenPage } from '../nav/ScreenPage.js'
import { SavedMoney } from '../ui/inputs.js'
import { Callout, Field, Loaded, Loading, Panel, Tabs } from '../ui/layout.js'
import { Money } from '../ui/Money.js'
import { attempt } from '../ui/overlay.js'

type Calc = NonNullable<ConsumptionTaxReturn['calc']>

const METHOD: Record<ConsumptionMethod, string> = {
  simplified: '簡易課税',
  special20: '2割特例',
  special30: '3割特例',
}

/** 消費税の申告。帳簿の課税売上から税額を求め、特例との違いを比べ、申告書の様式で確かめる。 */
export function ConsumptionTaxTab() {
  const { year } = useWorkspace()
  const [view, setView] = useKept<'calc' | 'form'>('consumption/view', 'calc')
  const query = useQuery('consumptionTaxReturn', null, api.consumptionTaxReturn)
  const sales = useQuery('taxSales', null, api.taxSales)
  return (
    <ScreenPage
      lead={`${year.year}年分の消費税と地方消費税。税理士に確認するまでは、参考の数字です。`}
      tabs={
        <Tabs
          label="表示"
          value={view}
          onChange={setView}
          options={[
            { value: 'calc', label: '計算' },
            { value: 'form', label: '申告書' },
          ]}
        />
      }
    >
      {!settled(query, sales) ? (
        <Loading />
      ) : (
        <Loaded query={query}>
          {(r) =>
            r &&
            (view === 'calc' ? (
              <div className="report-with-side">
                <div className="stack">
                  {r.methodProblem && (
                    <Callout
                      kind="warn"
                      actions={
                        <a
                          className="btn btn-sm"
                          href={formatHash({ tab: 'settings', settingsSection: 'business' })}
                        >
                          設定を見る
                        </a>
                      }
                    >
                      {r.methodProblem}。
                    </Callout>
                  )}
                  {r.calc ? (
                    <TaxTable r={r} calc={r.calc} />
                  ) : (
                    !r.methodProblem && <NotCalculated r={r} />
                  )}
                  {r.calc?.method === 'simplified' && r.calc.categories.length > 1 && (
                    <Categories calc={r.calc} />
                  )}
                  {sales.data && sales.data.rows.length > 0 && <SalesByTax sales={sales.data} />}
                </div>
                <Conditions r={r} />
              </div>
            ) : r.calc ? (
              <FormPreview paper="consumption" pages={formPages(r.calc.method)} />
            ) : (
              <NotCalculated r={r} />
            ))
          }
        </Loaded>
      )}
    </ScreenPage>
  )
}

const dayText = (iso: string): string => `${Number(iso.slice(5, 7))}月${Number(iso.slice(8))}日`

const formPages = (method: ConsumptionMethod): string[] => [
  '第一表',
  '第二表',
  ...(method === 'simplified' ? ['付表4-3', '付表5-3（1）', '付表5-3（2）'] : ['付表6']),
]

function NotCalculated({ r }: { r: ConsumptionTaxReturn }) {
  return (
    <Callout
      kind="info"
      actions={
        <a
          className="btn btn-sm"
          href={formatHash({ tab: 'settings', settingsSection: 'business' })}
        >
          設定を見る
        </a>
      }
    >
      {r.note ?? '消費税の申告額を計算できません。'}
    </Callout>
  )
}

const RATE_LABEL = { food: '飲食料品 1%', reduced: '軽減 8%', standard: '標準 10%' } as const

interface Row {
  label: string
  hint?: string
  amounts: ByTaxRate | number
  minus?: boolean
  strong?: boolean
}

/** 第一表の計算を、税率ごとに上から順に。 */
function TaxTable({ r, calc }: { r: ConsumptionTaxReturn; calc: Calc }) {
  // 標準税率のほかの税率は、売上があるときだけ列にする。
  const rates = (['food', 'reduced', 'standard'] as const).filter(
    (key) => key === 'standard' || calc.taxableSales[key] !== 0,
  )
  const split = rates.length > 1
  // 控除の割合は様式の計算結果から出す（事業区分が混ざると、みなし仕入率のとおりにはならない）。飲食料品の 1% は全額を引く。
  const deemed = (v: ByTaxRate) => v.total - v.food
  const percent =
    deemed(calc.creditBase) > 0
      ? `${Math.round((deemed(calc.purchaseCredit) / deemed(calc.creditBase)) * 1000) / 10}%`
      : '—'
  const share =
    calc.taxableSales.food !== 0
      ? `1%は全額、ほかは${percent}`
      : `${calc.method === 'simplified' ? 'みなし仕入率' : METHOD[calc.method]} ${percent}`
  const optional = (row: Row): Row[] =>
    (typeof row.amounts === 'number' ? row.amounts : row.amounts.total) === 0 ? [] : [row]
  const rows: Row[] = [
    { label: '課税売上', hint: '税抜', amounts: calc.taxableSales },
    { label: '課税標準額', hint: '千円未満は切捨て', amounts: calc.taxBase },
    { label: '売上の消費税', hint: '国の分', amounts: calc.salesTax },
    ...optional({ label: '貸倒れを回収した分', amounts: calc.recoveredTax }),
    { label: '仕入れの分として引く税', hint: share, amounts: calc.purchaseCredit, minus: true },
    ...optional({ label: '返品・値引きした分', amounts: calc.returnTax, minus: true }),
    ...optional({ label: '貸倒れになった分', amounts: calc.badDebtTax, minus: true }),
    {
      label: '国に納める消費税',
      hint: '百円未満は切捨て',
      amounts: calc.nationalTax - calc.nationalRefund,
      strong: true,
    },
    {
      label: '地方消費税',
      hint: '国の分の22/78',
      amounts: calc.localTax - calc.localRefund,
      strong: true,
    },
    ...optional({
      label: 'すでに納めた中間納付',
      amounts: calc.interim.national + calc.interim.local,
      minus: true,
    }),
  ]
  const cell = (row: Row, key: keyof ByTaxRate) => {
    if (typeof row.amounts === 'number')
      return key === 'total' ? <Money v={row.amounts} less={row.minus} zero="0" /> : null
    return (
      <Money
        v={row.amounts[key]}
        less={row.minus}
        zero={key === 'food' || key === 'reduced' ? '—' : '0'}
      />
    )
  }
  return (
    <Panel
      title={r.taxableFrom ? `税額の計算（${dayText(r.taxableFrom)}からの売上）` : '税額の計算'}
      note={
        calc.method === 'simplified' && calc.categories.length === 1
          ? `${KIND_LABEL[calc.categories[0].category]}（${BUSINESS_CATEGORIES[calc.categories[0].category]}）`
          : METHOD[calc.method]
      }
      flush
    >
      <div className="tbl-wrap">
        <table className="tbl tax-calc">
          <thead>
            <tr>
              <th />
              {split &&
                rates.map((key) => (
                  <th key={key} className="num">
                    {RATE_LABEL[key]}
                  </th>
                ))}
              <th className="num">{split ? '合計' : RATE_LABEL.standard}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.label} className={row.strong ? 'subtotal' : undefined}>
                <td>
                  {row.label}
                  {row.hint && <span className="muted small">{row.hint}</span>}
                </td>
                {split &&
                  rates.map((key) => (
                    <td key={key} className="num">
                      {cell(row, key)}
                    </td>
                  ))}
                <td className="num">{cell(row, 'total')}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="total">
              <td colSpan={split ? rates.length + 1 : 1}>
                {calc.payable < 0 ? '戻ってくる税金' : '納める税金'}
              </td>
              <td className="num">
                <Money v={Math.abs(calc.payable)} zero="0" />
              </td>
            </tr>
          </tfoot>
        </table>
      </div>
      {!r.businessCategorySet && r.taxMethod === 'simplified' && (
        <p className="panel-note warn-text">
          事業区分が決まっていないので、第5種（サービス業など）で計算しています。
          <a href={formatHash({ tab: 'settings', settingsSection: 'business' })}>設定で選ぶ</a>
        </p>
      )}
      {r.note && <p className="panel-note muted">{r.note}</p>}
    </Panel>
  )
}

/** 計算の条件。帳簿からは分からないことと、選べる方法。 */
function Conditions({ r }: { r: ConsumptionTaxReturn }) {
  const { readOnly, year } = useWorkspace()
  const { specialRelief, basePeriod, inputs } = r
  const save = (patch: Partial<ConsumptionTaxReturn['inputs']>) =>
    attempt(() => api.setConsumptionInputs(patch))
  return (
    <aside className="stack">
      {specialRelief && r.taxMethod !== 'exempt' && (
        <Panel title="計算の方法">
          <Methods r={r} disabled={readOnly} onChoose={(on) => save({ specialRelief: on })} />
          <p className="note">
            {specialRelief.rate / 10}
            割特例は、インボイスの登録をしなければ消費税を納めなくてよかった人が使えます。
            {specialRelief.withinSalesLimit === null &&
              `${basePeriod.year}年の課税売上が1,000万円を超えていると使えません。`}
          </p>
        </Panel>
      )}
      {(r.calc || r.taxMethod === 'exempt' || specialRelief) && (
        <Panel title={`${basePeriod.year}年の課税売上`}>
          <Field
            label={basePeriod.untaxed ? '判定に使う額' : '税抜の額'}
            hint={basePeriodHint(basePeriod)}
          >
            <span className="with-suffix">
              <SavedMoney
                disabled={readOnly}
                placeholder={
                  basePeriod.source === 'book' && basePeriod.sales !== null
                    ? basePeriod.sales.toLocaleString()
                    : ''
                }
                value={inputs.basePeriodSales}
                onSave={(v) => save({ basePeriodSales: v })}
              />
              円
            </span>
          </Field>
          <p className="note">
            消費税を納めるか、どの方法を使えるかは、前々年の売上で決まります。
            {!basePeriod.untaxed &&
              `${basePeriod.year}年が免税だったなら、税込のままの額を入れます。`}
          </p>
        </Panel>
      )}
      {r.calc && (
        <Panel title="中間納付">
          <div className="stack">
            <Field label="国の消費税">
              <span className="with-suffix">
                <SavedMoney
                  disabled={readOnly}
                  placeholder="0"
                  value={inputs.interimNational || null}
                  onSave={(v) => save({ interimNational: v ?? asYen(0) })}
                />
                円
              </span>
            </Field>
            <Field label="地方消費税">
              <span className="with-suffix">
                <SavedMoney
                  disabled={readOnly}
                  placeholder="0"
                  value={inputs.interimLocal || null}
                  onSave={(v) => save({ interimLocal: v ?? asYen(0) })}
                />
                円
              </span>
            </Field>
          </div>
          <p className="note">
            {year.year}年のうちに、前もって納めた分があれば入れます。
            {r.nextYearInterimCount > 0 &&
              `${year.year + 1}年は、中間の申告と納付が${r.nextYearInterimCount}回あります。`}
          </p>
        </Panel>
      )}
    </aside>
  )
}

/** 前々年の課税売上の、出どころと数え方。免税だった期間の売上には消費税が入っていないので、税込のまま数える。 */
function basePeriodHint({
  source,
  sales,
  untaxed,
}: ConsumptionTaxReturn['basePeriod']): string | undefined {
  if (source === 'book')
    return `この帳簿の売上から${untaxed === 'all' ? '（免税だった年なので、税込のまま）' : untaxed === 'part' ? '（途中まで免税だったので、その間は税込のまま）' : ''}`
  return sales === null ? 'この帳簿には無い年です。前々年の売上を入れてください' : undefined
}

/** 今の方法と、もう一方の方法。税額を並べて選ぶ。使えないと分かっている特例は選べない。 */
function Methods({
  r: { calc, alternative, taxMethod, specialRelief, basePeriod },
  disabled,
  onChoose,
}: {
  r: ConsumptionTaxReturn
  disabled: boolean
  onChoose: (special: boolean) => void
}) {
  if (!specialRelief) return null
  const special: ConsumptionMethod = specialRelief.rate === 20 ? 'special20' : 'special30'
  const payableOf = (method: ConsumptionMethod): number | null =>
    calc?.method === method
      ? calc.payable
      : alternative?.method === method
        ? alternative.payable
        : null
  const refused =
    specialRelief.withinSalesLimit === false
      ? `${basePeriod.year}年の課税売上が1,000万円を超えているので、使えません`
      : null
  const choices = [
    {
      on: false,
      name:
        taxMethod === 'simplified' ? METHOD.simplified : '一般課税（このアプリでは計算できません）',
      payable: payableOf('simplified'),
      refused: null,
    },
    { on: true, name: METHOD[special], payable: payableOf(special), refused },
  ]
  const least = Math.min(...choices.map((c) => c.payable ?? Infinity))
  const most = Math.max(...choices.map((c) => c.payable ?? -Infinity))
  return (
    <div className="methods" role="radiogroup" aria-label="計算の方法">
      {choices.map((c) => (
        <label key={c.name} className={c.refused ? 'refused' : undefined}>
          <input
            type="radio"
            name="consumption-method"
            disabled={disabled || (c.refused !== null && !specialRelief.applied)}
            checked={specialRelief.applied === c.on}
            onChange={() => onChoose(c.on)}
          />
          <span className="grow">
            {c.name}
            {c.refused ? (
              <span className="small muted">{c.refused}</span>
            ) : (
              c.payable === least &&
              least < most && <span className="small ok-text">{yen(most - least)}少ない</span>
            )}
          </span>
          {c.payable !== null && <Money v={c.payable} unit />}
        </label>
      ))}
    </div>
  )
}

const optionName = ({ kind, categories }: ConsumptionCreditOption): string => {
  const kinds = categories.map((c) => KIND_LABEL[c]).join('と')
  switch (kind) {
    case 'only':
      return `${kinds}だけ`
    case 'principle':
      return '事業ごとに計算（原則）'
    case 'one75':
      return `${kinds}が75%以上の特例`
    case 'two75':
      return `${kinds}で75%以上の特例`
    case 'special':
      return '特例'
  }
}

/** 事業区分が2つ以上あるときの、区分ごとの売上と、選べる計算のしかた。 */
function Categories({ calc }: { calc: Calc }) {
  return (
    <Panel
      title="事業区分ごとの売上"
      note={`引ける額が一番大きい計算のしかたを使っています${calc.taxableSales.food !== 0 ? '。税率1%の売上は、割合に入れません' : ''}`}
      flush
    >
      <div className="tbl-wrap">
        <table className="tbl">
          <thead>
            <tr>
              <th>事業区分</th>
              <th className="num">売上（税抜）</th>
              <th className="num">割合</th>
              <th className="num">消費税（国の分）</th>
            </tr>
          </thead>
          <tbody>
            {calc.categories.map((c) => (
              <tr key={c.category}>
                <td>
                  {KIND_LABEL[c.category]}{' '}
                  <span className="muted">{BUSINESS_CATEGORIES[c.category]}</span>
                </td>
                <td className="num">
                  <Money v={c.sales.total} zero="0" />
                </td>
                <td className="num">{c.sharePercent}%</td>
                <td className="num">
                  <Money v={c.salesTax.total} zero="0" />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {calc.method === 'simplified' && calc.creditOptions.length > 1 && (
        <ul className="amounts credit-options">
          <li className="head">仕入れの分として引ける税</li>
          {calc.creditOptions.map((o, i) => (
            <li key={o.box} className={i === 0 ? 'strong' : 'muted'}>
              <span className="grow">
                {optionName(o)} {i === 0 && <span className="badge ok">使用中</span>}
              </span>
              <Money v={o.credit.total} zero="0" />
            </li>
          ))}
        </ul>
      )}
    </Panel>
  )
}

/** 税区分ごとの売上。年の途中で課税事業者になった年は、その日からの分。 */
function SalesByTax({ sales }: { sales: TaxSalesSummary }) {
  const { year } = useWorkspace()
  return (
    <Panel
      title="税区分ごとの売上"
      actions={
        <CsvButton path="/api/reports/tax-sales.csv" filename={`消費税集計_${year.year}.csv`} />
      }
      flush
    >
      <div className="tbl-wrap">
        <table className="tbl">
          <thead>
            <tr>
              <th>税区分</th>
              <th className="num">件数</th>
              <th className="num">税込</th>
              <th className="num">税抜</th>
              <th className="num">消費税</th>
            </tr>
          </thead>
          <tbody>
            {sales.rows.map((s) => (
              <tr key={s.taxCategoryId}>
                <td>
                  {s.label}{' '}
                  {s.adjustment !== 'none' && (
                    <span className="badge">{ADJ_LABEL[s.adjustment] ?? s.adjustment}</span>
                  )}
                </td>
                <td className="num">{s.count.toLocaleString()}</td>
                <td className="num">
                  <Money v={s.grossAmount} zero="0" />
                </td>
                <td className="num">
                  <Money v={s.netAmount} zero="0" />
                </td>
                <td className="num">
                  <Money v={s.taxAmount} zero="0" />
                </td>
              </tr>
            ))}
          </tbody>
          {sales.rows.length > 1 && (
            <tfoot>
              <tr className="total">
                <td colSpan={2}>合計</td>
                <td className="num">
                  <Money v={sales.totalGross} zero="0" />
                </td>
                <td className="num">
                  <Money v={sales.totalNet} zero="0" />
                </td>
                <td className="num">
                  <Money v={sales.totalTax} zero="0" />
                </td>
              </tr>
            </tfoot>
          )}
        </table>
      </div>
    </Panel>
  )
}
