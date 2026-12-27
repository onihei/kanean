import { useState, type ReactNode } from 'react'
import type { BlueStatementReport, FamilyWorkers } from '@kanean/shared'
import { api, type BlueReturnSummary } from '../api.js'
import { FormPreview } from '../components/FormPreview.js'
import { QualifiedBooksDialog } from '../components/tax/QualifiedBooksDialog.js'
import { payeeGaps, statementBlanks } from '../lib/blanks.js'
import { yen } from '../lib/format.js'
import { useOpenUnnamed } from '../lib/journal.js'
import { accountKey, useMasters } from '../lib/masters.js'
import { useQuery } from '../lib/query.js'
import { useWorkspace } from '../lib/workspace.js'
import { formatHash } from '../nav/route.js'
import { ScreenPage } from '../nav/ScreenPage.js'
import { SavedMoney } from '../ui/inputs.js'
import { Callout, Loaded, Panel } from '../ui/layout.js'
import { Money } from '../ui/Money.js'
import { attempt } from '../ui/overlay.js'
import { SavedCheck, SavedField } from '../ui/SavedField.js'

const PAGES = ['1 損益計算書', '2 月別の売上・給料', '3 減価償却・地代家賃', '4 貸借対照表']

/** 決算書。控除の条件を選び、提出する様式のまま確かめる。白色申告の収支内訳書は、様式を持っていないので控除だけ。 */
export function StatementTab() {
  const { year } = useWorkspace()
  const query = useQuery('blueStatement', null, api.blueStatement)
  return (
    <ScreenPage
      lead={`${year.year}年分の${query.data?.summary.filingType === 'white' ? '収支内訳書' : '青色申告決算書'}（一般用）。税理士に確認するまでは、参考の数字です。`}
    >
      <Loaded query={query}>
        {(report) =>
          report && (
            <div className="stack">
              {report.summary.filingType === 'blue' ? (
                <>
                  <BlueDeduction summary={report.summary} />
                  <SpecialNotes value={report.specialNotes} />
                  <PayeeHints report={report} />
                  <FormPreview paper="statement" pages={PAGES} blanks={statementBlanks(report)} />
                </>
              ) : (
                <>
                  <FamilyDeduction summary={report.summary} />
                  <SpecialNotes value={report.specialNotes} />
                  <PayeeHints report={report} />
                  <Callout
                    kind="info"
                    actions={
                      <a className="btn btn-sm" href={formatHash({ tab: 'filing' })}>
                        確定申告へ
                      </a>
                    }
                  >
                    白色申告で出すのは「収支内訳書」です。様式の PDF
                    は作れませんが、作成コーナーに入れる値は、確定申告の画面に順に出ます。
                  </Callout>
                </>
              )}
            </div>
          )
        }
      </Loaded>
    </ScreenPage>
  )
}

/** 控除を引いて、所得金額になるまで。 */
function Subtraction({
  before,
  name,
  amount,
  after,
  children,
}: {
  before: number
  name: string
  amount: number
  after: number
  children: ReactNode
}) {
  const cell = (label: string, value: number) => (
    <div>
      <dt>{label}</dt>
      <dd>
        <Money v={value} zero="0" />
      </dd>
    </div>
  )
  return (
    <div className="deduction">
      <dl className="balance-check">
        {cell('控除前の所得', before)}
        <span>−</span>
        {cell(name, amount)}
        <span>=</span>
        {cell('所得金額', after)}
      </dl>
      <div className="stack">{children}</div>
    </div>
  )
}

function BlueDeduction({ summary }: { summary: BlueReturnSummary }) {
  const { readOnly } = useWorkspace()
  const [explaining, setExplaining] = useState(false)
  // 満たすと控除が増える条件を、その条件の説明に出す（案内の行を足すと、下の紙面が上下に動いてしまう）。
  const { upgrade } = summary
  const next = upgrade ? (summary.eTax ? 'qualifiedBooks' : 'eTax') : null
  const check = (
    key: 'eTax' | 'qualifiedBooks',
    setting: 'blueDeductionETax' | 'blueQualifiedBooks',
    label: string,
    hint: string,
    more?: ReactNode,
  ) => (
    <div>
      <label className="check option-check">
        <SavedCheck
          disabled={readOnly}
          checked={summary[key]}
          onSave={(checked) => attempt(() => api.updateTaxProfile({ [setting]: checked }))}
        />
        <span>
          {label}
          <span className={next === key ? 'ok-text small' : 'muted small'}>
            {next === key && upgrade
              ? `当てはまれば、控除の上限が${yen(upgrade.limit)}に上がります`
              : hint}
          </span>
        </span>
      </label>
      {more}
    </div>
  )
  return (
    <Panel title="青色申告特別控除" note={summary.basis}>
      <Subtraction
        before={summary.incomeBeforeDeduction}
        name="特別控除"
        amount={summary.deduction}
        after={summary.income}
      >
        {check(
          'eTax',
          'blueDeductionETax',
          '期限までに e-Tax で提出する',
          summary.paperLimit < summary.deductionLimit
            ? `紙で出すと、控除の上限が${yen(summary.paperLimit)}に下がります`
            : '紙で出しても、控除は同じです',
        )}
        {check(
          'qualifiedBooks',
          'blueQualifiedBooks',
          '優良な電子帳簿の条件を満たし、届出を出している',
          '帳簿のつけ方と保存のしかたに条件があります',
          <button
            type="button"
            className="btn-link small check-more"
            onClick={() => setExplaining(true)}
          >
            条件を確かめる
          </button>,
        )}
      </Subtraction>
      {explaining && <QualifiedBooksDialog onClose={() => setExplaining(false)} />}
    </Panel>
  )
}

/** 白色申告の事業専従者控除。人数から、控除できる額を計算する。 */
function FamilyDeduction({ summary }: { summary: BlueReturnSummary }) {
  const { readOnly } = useWorkspace()
  const { familyWorkers: workers } = summary
  const save = (patch: Partial<FamilyWorkers>) =>
    attempt(() => api.setTaxReturnInputs({ familyWorkers: { ...workers, ...patch } }))
  return (
    <Panel
      title="事業専従者控除"
      note="生計を同じくする15歳以上の家族が、6か月を超えて、ほかの仕事をせずに事業を手伝っていれば引けます"
    >
      <Subtraction
        before={summary.incomeBeforeDeduction}
        name="専従者控除"
        amount={summary.familyDeduction}
        after={summary.income}
      >
        <label className="check option-check">
          <SavedCheck
            disabled={readOnly}
            checked={workers.spouse}
            onSave={(spouse) => save({ spouse })}
          />
          <span>
            配偶者が手伝っている
            <span className="muted small">86万円まで</span>
          </span>
        </label>
        <div className="option-check row between">
          <span>
            そのほかの家族
            <span className="muted small">1人50万円まで</span>
          </span>
          <span className="with-suffix people">
            <SavedMoney
              aria-label="手伝っている、そのほかの家族の人数"
              disabled={readOnly}
              placeholder="0"
              value={workers.others || null}
              onSave={(v) => save({ others: v ?? 0 })}
            />
            人
          </span>
        </div>
      </Subtraction>
    </Panel>
  )
}

/** 仕訳や取引先に足せば、支払先の名前と住所の欄に入るもの。 */
function PayeeHints({ report }: { report: BlueStatementReport }) {
  const { readOnly } = useWorkspace()
  const { accounts } = useMasters()
  const { unnamedRent, noAddress } = payeeGaps(report)
  const rent = accounts.find((a) => a.statementItem === '地代家賃')
  const openUnnamed = useOpenUnnamed()
  if (readOnly) return null
  return (
    <>
      {unnamedRent > 0 && rent && (
        <Callout
          kind="info"
          actions={
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => openUnnamed(accountKey({ accountId: rent.id, subAccountId: null }))}
            >
              支払先を入れる
            </button>
          }
        >
          地代家賃のうち{yen(unnamedRent)}
          の支払先が分かりません。仕訳に取引先を付けると、決算書に名前と住所が入ります。
        </Callout>
      )}
      {noAddress.length > 0 && (
        <Callout
          kind="info"
          actions={
            <a
              className="btn btn-sm"
              href={formatHash({ tab: 'settings', settingsSection: 'counterparties' })}
            >
              取引先を開く
            </a>
          }
        >
          {noAddress.join('、')}
          の住所がありません。取引先に入れておくと、決算書の支払先の住所に入ります。
        </Callout>
      )}
    </>
  )
}

/** 決算書の「本年中における特殊事情」。書く人は少ないので、欄だけを置く。 */
function SpecialNotes({ value }: { value: string | null }) {
  const { readOnly } = useWorkspace()
  return (
    <details className="panel fold" open={value !== null}>
      <summary>
        <b>本年中における特殊事情</b>
        <span className="muted small">
          {value === null
            ? '前の年と売上や経費が大きく変わったわけなどを、税務署に伝えたいときだけ書きます'
            : ''}
        </span>
      </summary>
      <SavedField
        label="前の年と売上や経費が大きく変わったわけなど、税務署に伝えたいこと"
        rows={2}
        disabled={readOnly}
        placeholder="例 5月から2か月、病気で休業"
        value={value}
        onSave={async (text) => {
          await api.setTaxReturnInputs({ specialNotes: text })
          return text.trim() || null
        }}
      />
    </details>
  )
}
