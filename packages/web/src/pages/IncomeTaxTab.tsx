import type { ReactNode } from 'react'
import type { FamilyOverlap } from '@kanean/shared'
import { api, type IncomeTaxReturn } from '../api.js'
import { FormPreview } from '../components/FormPreview.js'
import { BookedAmount, Deductions } from '../components/tax/Deductions.js'
import { Incomes, LossNotice } from '../components/tax/Incomes.js'
import { UnbookedNote } from '../components/tax/UnbookedNote.js'
import { Withheld } from '../components/tax/Withheld.js'
import { incomeTaxBlanks } from '../lib/blanks.js'
import { deadlineText } from '../lib/date.js'
import { yen } from '../lib/format.js'
import { useKept, useQuery } from '../lib/query.js'
import { useWorkspace } from '../lib/workspace.js'
import { ScreenPage } from '../nav/ScreenPage.js'
import { SavedMoney } from '../ui/inputs.js'
import { Callout, Loaded, Panel, Tabs } from '../ui/layout.js'
import { Money } from '../ui/Money.js'
import { attempt, toast } from '../ui/overlay.js'

const PAGES = ['第一表', '第二表']

/** 所得税の確定申告。所得と控除を入れると、右の税額がその場で変わる。 */
export function IncomeTaxTab() {
  const { year, readOnly } = useWorkspace()
  const [view, setView] = useKept<'calc' | 'form'>('incomeTax/view', 'calc')
  const query = useQuery('incomeTaxReturn', null, api.incomeTaxReturn)
  const blue = useQuery('blueDeduction', null, api.blueDeduction).data?.filingType !== 'white'
  return (
    <ScreenPage
      lead={`${year.year}年分の所得税を、事業と給与の所得から計算します。税理士に確認するまでは、参考の数字です。`}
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
      {view === 'form' ? (
        <div className="stack">
          {query.data?.losses.lossForm && (
            <Callout kind="info">
              第四表（損失申告用）は、ここには含まれていません。確定申告書等作成コーナーでは、入力した額から自動で作られます。
            </Callout>
          )}
          <FormPreview
            paper="incomeTax"
            pages={PAGES}
            blanks={query.data ? incomeTaxBlanks(query.data) : []}
          />
        </div>
      ) : (
        <Loaded query={query}>
          {(report) =>
            report && (
              <div className="report-with-side">
                <div className="stack">
                  <LossNotice report={report} blue={blue} />
                  <Panel title="所得" flush>
                    <Incomes report={report} />
                  </Panel>
                  {report.familyOverlap && (
                    <FamilyNotice overlap={report.familyOverlap} blue={blue} />
                  )}
                  <Panel
                    title="所得から引くもの（所得控除）"
                    note={readOnly ? undefined : '欄を開いて、証明書や領収書の額を入れます'}
                    flush
                  >
                    <Deductions report={report} />
                  </Panel>
                  <Credits report={report} />
                  <Withheld report={report} />
                </div>
                <TaxPanel report={report} />
              </div>
            )
          }
        </Loaded>
      )}
    </ScreenPage>
  )
}

/** 事業専従者にした家族を、配偶者や扶養の控除にも入れていないか。続柄は帳簿に無いので、本人に確かめてもらう。 */
function FamilyNotice({
  overlap: { deductions, certain, confirmed },
  blue,
}: {
  overlap: FamilyOverlap
  blue: boolean
}) {
  const { readOnly } = useWorkspace()
  if (confirmed && !certain) return null
  const names = deductions.join('・')
  const confirm = async () => {
    if (await attempt(() => api.setClosingCheck('family', true)))
      toast('別の人として、控除を残しました', {
        label: '元に戻す',
        onSelect: () => void attempt(() => api.setClosingCheck('family', false)),
      })
  }
  const action = certain ? (
    <button
      type="button"
      className="btn btn-sm"
      onClick={() =>
        void attempt(
          () => api.setTaxReturnInputs({ spouse: 0, worksheet: { spouse: null } }),
          `${names}を外しました`,
        )
      }
    >
      控除を外す
    </button>
  ) : (
    <button type="button" className="btn btn-sm" onClick={() => void confirm()}>
      別の人です
    </button>
  )
  return (
    <Callout kind="warn" actions={!readOnly && action}>
      {certain
        ? '事業専従者にした配偶者'
        : blue
          ? '専従者給与を払った家族'
          : '事業専従者にした家族'}
      は、{names}の対象になりません。
      {!certain && '同じ人が入っていれば、下の控除を外してください。'}
    </Callout>
  )
}

/** 税額から引くもの。源泉徴収は帳簿から、ほかは入力。 */
function Credits({ report }: { report: IncomeTaxReturn }) {
  const { readOnly } = useWorkspace()
  const { inputs } = report
  const prepaid = report.payments.find((p) => p.box === 'estimatedPrepaid')
  const row = (label: string, detail: string, control: ReactNode) => (
    <li>
      <div className="deduction-head">
        <span className="grow">
          {label}
          <span className="small muted">{detail}</span>
        </span>
        {control}
      </div>
    </li>
  )
  return (
    <Panel title="税額から引くもの" flush>
      <ul className="deductions no-box">
        {row(
          '予定納税',
          prepaid && inputs.estimatedPrepaid === null
            ? `帳簿から（${prepaid.count}回の支払い）。税務署の通知書の額と違えば直してください`
            : '6月に届く通知書の、第1期分と第2期分の合計。まだ納めていなくても入れます',
          <span className="with-suffix">
            <BookedAmount
              aria-label="予定納税額"
              name="estimatedPrepaid"
              report={report}
              disabled={readOnly}
            />
            円
          </span>,
        )}
        {row(
          '住宅ローン控除',
          '住宅借入金等特別控除の額。2年目からは、税務署の証明書で計算した額',
          <span className="with-suffix">
            <SavedMoney
              aria-label="住宅ローン控除の額"
              disabled={readOnly}
              placeholder="0"
              value={inputs.housingLoanCredit || null}
              onSave={(v) => attempt(() => api.setTaxReturnInputs({ housingLoanCredit: v ?? 0 }))}
            />
            円
          </span>,
        )}
        {row(
          '源泉徴収された所得税',
          report.salary.withholding > 0
            ? `下の「源泉徴収された売上」と、給与の源泉徴収 ${yen(report.salary.withholding)}`
            : '下の「源泉徴収された売上」の合計',
          <Money v={report.withholding} zero="—" />,
        )}
      </ul>
    </Panel>
  )
}

/** 所得税の定額減税があった年分。 */
const FLAT_CUT_YEAR = 2024

/** 右に出し続ける税額の計算。第一表の順に、上から引き算でたどれる。 */
function TaxPanel({ report: r }: { report: IncomeTaxReturn }) {
  const due = useQuery('closingStatus', null, api.closingStatus).data?.filing.incomeTax
  const rows: {
    label: ReactNode
    amount: number
    kind?: 'head' | 'total'
    minus?: boolean
    skipZero?: boolean
  }[] = [
    { label: '事業の所得', amount: r.businessIncome },
    { label: '給与の所得', amount: r.salary.income, skipZero: true },
    { label: '前の年からの赤字', amount: r.losses.used, minus: true, skipZero: true },
    { label: '所得控除', amount: r.totalDeductions, minus: true },
    { label: '税金のかかる所得', amount: r.taxableIncome, kind: 'total' },
    { label: '所得税', amount: r.baseTax },
    { label: '住宅ローン控除', amount: r.taxCredit, minus: true, skipZero: true },
    { label: r.surtaxLabel, amount: r.surtax },
    { label: '1年分の税金', amount: r.taxWithSurtax, kind: 'total' },
    { label: '源泉徴収', amount: r.withholding, minus: true, skipZero: true },
    { label: '予定納税', amount: r.estimatedPrepaid, minus: true, skipZero: true },
  ]
  const refund = r.refund > 0
  const notes = [
    r.losses.next > 0 && <p key="loss">翌年へ繰り越す赤字 {yen(r.losses.next)}</p>,
    refund && r.unpaidWithholding > 0 && (
      <p key="unpaid">
        源泉徴収のうち{yen(r.unpaidWithholding)}
        は、入金がまだの売上の分です。戻るのは、入金されたあとに「源泉徴収税額の納付届出書」を出してからです
      </p>
    ),
    r.otherIncome && (
      <p key="other" className="warn-text">
        事業と給与のほかの所得は入っていません
      </p>
    ),
    r.year === FLAT_CUT_YEAR && (
      <p key="cut" className="warn-text">
        {FLAT_CUT_YEAR}年分だけの定額減税（本人と扶養する家族、1人3万円）は引いていません
      </p>
    ),
  ].filter(Boolean)
  return (
    <aside className="sticky-side on-paper">
      <Panel title="税額の計算" flush>
        <ul className="amounts">
          {rows
            .filter((row) => !(row.skipZero && row.amount === 0))
            .map((row, i) => (
              <li key={i} className={row.kind}>
                <span className="grow">{row.label}</span>
                <Money v={row.amount} less={row.minus} zero="0" />
              </li>
            ))}
        </ul>
        <div className="tax-result" aria-live="polite">
          <span>{refund ? '戻ってくる税金' : '納める税金'}</span>
          <Money v={refund ? r.refund : r.payable} unit />
          {due && !refund && <span className="muted small">{deadlineText(due.due)}まで</span>}
        </div>
        {notes.length > 0 && <div className="panel-note small">{notes}</div>}
      </Panel>
      <UnbookedNote />
    </aside>
  )
}
