import { FILING_TAX_KIND_LABELS, eraYearText } from '@kanean/shared'
import {
  api,
  type FilingDue,
  type FilingRecord,
  type FilingTaxKind,
  type HomeFiling,
} from '../api.js'
import { CornerSheet } from '../components/filing/CornerSheet.js'
import { Submissions } from '../components/filing/Submissions.js'
import { UnbookedNote } from '../components/tax/UnbookedNote.js'
import { closingSteps, isPending } from '../lib/closing.js'
import { daysBetween, deadlineText, slashDate, todayIso } from '../lib/date.js'
import { amendmentAdvice, checkRows, type CheckRow } from '../lib/filing.js'
import { yen } from '../lib/format.js'
import { paperFilename, PAPERS, type PaperKey } from '../lib/papers.js'
import { settled, useKept, useQuery } from '../lib/query.js'
import { useWorkspace } from '../lib/workspace.js'
import { formatHash, type Route } from '../nav/route.js'
import { ScreenPage } from '../nav/ScreenPage.js'
import { Icon } from '../ui/Icon.js'
import { Kpi } from '../ui/Kpi.js'
import { Callout, Loaded, Loading, Panel, Tabs } from '../ui/layout.js'
import { saveFile } from '../ui/saveFile.js'

/**
 * 確定申告。申告書の数字を確かめ、国税庁の作成コーナーに入れて出し、出したことを記録する。
 * 「提出できる」とは言わない（判定は、いつも本人と税理士の側にある）。
 */

type Step = 'check' | 'input' | 'records'

export function FilingTab() {
  const { year } = useWorkspace()
  return year.filedElsewhere ? <FiledElsewhere /> : <Filing />
}

/** 前の会計ソフトで申告した年度。出すものは無いので、様式で見比べられるようにだけしておく。 */
function FiledElsewhere() {
  const { year } = useWorkspace()
  const sheet = useQuery('filingSheet', null, api.filingSheet)
  const deduction = useQuery('blueDeduction', null, api.blueDeduction)
  return (
    <ScreenPage lead={`${year.year}年分（${eraYearText(year.year)}分）`}>
      {!settled(sheet, deduction) ? (
        <Loading />
      ) : (
        <div className="stack">
          <Callout
            kind="info"
            actions={
              <a className="btn btn-sm" href={formatHash({ tab: 'closing' })}>
                決算整理へ
              </a>
            }
          >
            {year.year}
            年分は、前の会計ソフトで申告ずみです。ここの書類は、この帳簿の数字で計算し直した参考のものです。
          </Callout>
          <Papers
            title="計算し直した書類"
            blue={deduction.data?.filingType !== 'white'}
            consumption={sheet.data?.consumptionApplicable ?? false}
          />
        </div>
      )}
    </ScreenPage>
  )
}

function Filing() {
  const { year, readOnly } = useWorkspace()
  const [step, setStep] = useKept<Step>('filing/step', 'check')
  const status = useQuery('closingStatus', null, api.closingStatus)
  const precheck = useQuery('filingPrecheck', null, api.filingPrecheck)
  const sheet = useQuery('filingSheet', null, api.filingSheet)
  const records = useQuery('filingRecords', null, () => api.filingRecords(year.year))
  const deduction = useQuery('blueDeduction', null, api.blueDeduction)
  // 締めた年度の決算はもう進められないので、まとめずにそのまま見せる。
  const steps = status.data && !readOnly ? closingSteps(status.data) : { books: [], entries: [] }
  const checks = checkRows(
    precheck.data?.issues ?? [],
    [...steps.books, ...steps.entries].filter(isPending),
    readOnly,
  )
  return (
    <ScreenPage
      lead={`${year.year}年分（${eraYearText(year.year)}分）。税理士に確認するまでは、参考の数字です。`}
      tabs={
        <Tabs
          label="申告の手順"
          value={step}
          onChange={setStep}
          options={[
            {
              value: 'check',
              label: (
                <>
                  1. 提出前の確認
                  {checks.length > 0 && <span className="count quiet">{checks.length}</span>}
                </>
              ),
            },
            { value: 'input', label: '2. 作成コーナーへの入力' },
            { value: 'records', label: '3. 提出の記録' },
          ]}
        />
      }
    >
      {!settled(status, precheck, sheet, records, deduction) ? (
        <Loading />
      ) : (
        <div className="stack">
          <Loaded query={status}>
            {({ filing }) => <Deadlines filing={filing} records={records.data ?? []} />}
          </Loaded>
          {step === 'check' && (
            <>
              <Loaded query={precheck}>
                {(p) => p && <Checks rows={checks} disclaimer={p.disclaimer} />}
              </Loaded>
              <Papers
                blue={deduction.data?.filingType !== 'white'}
                consumption={sheet.data?.consumptionApplicable ?? false}
              />
            </>
          )}
          {step === 'input' && (
            <Loaded query={sheet}>
              {(s) => s && <CornerSheet sheet={s} onDone={() => setStep('records')} />}
            </Loaded>
          )}
          {step === 'records' && (
            <Loaded query={records}>
              {(r) => (
                <Submissions records={r} consumption={status.data?.filing.consumption != null} />
              )}
            </Loaded>
          )}
        </div>
      )}
    </ScreenPage>
  )
}

/** 税目ごとの、納める額と期限。 */
function Deadlines({ filing, records }: { filing: HomeFiling; records: readonly FilingRecord[] }) {
  const sheet = useQuery('filingSheet', null, api.filingSheet).data
  if (!sheet) return null
  const { checksum, consumptionApplicable } = sheet
  const income = checksum.incomeTaxPayable - checksum.incomeTaxRefund
  const taxes: { kind: FilingTaxKind; due: FilingDue; amount: number; href: string }[] = [
    {
      kind: 'income_tax',
      due: filing.incomeTax,
      amount: income,
      href: formatHash({ tab: 'incometax' }),
    },
    ...(filing.consumption && consumptionApplicable
      ? [
          {
            kind: 'consumption' as const,
            due: filing.consumption,
            amount: checksum.consumptionTotal,
            href: formatHash({ tab: 'tax' }),
          },
        ]
      : []),
  ]
  return (
    <>
      <div className="kpis two">
        {taxes.map(({ kind, due, amount, href }) => (
          <Kpi
            key={kind}
            label={`${amount < 0 ? '戻ってくる' : '納める'}${FILING_TAX_KIND_LABELS[kind]}`}
            value={Math.abs(amount)}
            href={href}
          >
            <DueText due={due} submittedOn={records.find((r) => r.taxKind === kind)?.submittedOn} />
            {kind === 'income_tax' && checksum.incomeTaxPartial && (
              <span className="warn-text">{'　'}事業と給与のほかの所得は入っていません</span>
            )}
          </Kpi>
        ))}
      </div>
      <UnbookedNote />
      {taxes.map(
        ({ kind, due }) =>
          due.difference && (
            <Callout key={kind} kind="warn">
              <b>提出した後に、{FILING_TAX_KIND_LABELS[kind]}の計算が変わっています。</b>
              <br />
              提出したとき {yen(due.difference.filed)} → いまの帳簿 {yen(due.difference.now)}。
              {amendmentAdvice(due.difference, due.due, todayIso())}。
            </Callout>
          ),
      )}
    </>
  )
}

function DueText({ due, submittedOn }: { due: FilingDue; submittedOn?: string }) {
  const { readOnly } = useWorkspace()
  if (submittedOn) return <span className="ok-text">{slashDate(submittedOn)}に提出</span>
  const left = daysBetween(todayIso(), due.due)
  const date = deadlineText(due.due)
  // 締めた年度は出し終えているはずなので、期限を過ぎていても急がせない。
  if (readOnly && left < 0) return <>期限は{date}・提出の記録はありません</>
  return left < 0 ? (
    <span className="error-text">期限の{date}を過ぎています</span>
  ) : (
    <>
      申告と納付は{date}まで・あと{left}日
    </>
  )
}

/** 申告前の点検の結果。直すところは、その画面を開いて直す。 */
function Checks({ rows, disclaimer }: { rows: readonly CheckRow[]; disclaimer: string }) {
  return (
    <Panel title="提出前に確かめるところ" flush>
      <ul className="steps">
        {rows.map(({ key, blocking, title, detail, open }) => (
          <li key={key} className={blocking ? 'error' : 'warn'}>
            <Icon name="warn" size={18} />
            <div className="grow">
              <b>{title}</b>
              {detail && <p>{detail}</p>}
            </div>
            {open && (
              <a
                className="btn btn-sm"
                aria-label={`${open.action}: ${title}`}
                href={formatHash(open.route)}
              >
                {open.action}
              </a>
            )}
          </li>
        ))}
        {rows.length === 0 && (
          <li className="done">
            <Icon name="ok" size={18} />
            <div className="grow">
              <b>気になるところは見つかりませんでした</b>
              <p>貸借の一致・口座の残高・決算の仕訳・申告の入力を調べました</p>
            </div>
          </li>
        )}
      </ul>
      <p className="panel-note muted">{disclaimer}</p>
    </Panel>
  )
}

/** 出す書類。様式のまま見て、控えの PDF を保存する。 */
function Papers({
  title = '提出する書類',
  blue,
  consumption,
}: {
  title?: string
  blue: boolean
  consumption: boolean
}) {
  const { year } = useWorkspace()
  const [, setIncomeTaxView] = useKept<'calc' | 'form'>('incomeTax/view', 'calc')
  const [, setConsumptionView] = useKept<'calc' | 'form'>('consumption/view', 'calc')
  const papers: {
    key: PaperKey
    title: string
    detail: string
    tab: Route['tab']
    open?: () => void
  }[] = [
    ...(blue
      ? [
          {
            key: 'statement' as const,
            title: '青色申告決算書（一般用）',
            detail: '損益計算書・月別の売上・減価償却・貸借対照表の4ページ',
            tab: 'statement' as const,
          },
        ]
      : []),
    {
      key: 'incomeTax',
      title: '所得税の確定申告書',
      detail: '第一表・第二表',
      tab: 'incometax',
      open: () => setIncomeTaxView('form'),
    },
    ...(consumption
      ? [
          {
            key: 'consumption' as const,
            title: '消費税の確定申告書',
            detail: '第一表・第二表・付表',
            tab: 'tax' as const,
            open: () => setConsumptionView('form'),
          },
        ]
      : []),
  ]
  return (
    <Panel
      title={title}
      note={
        blue ? '様式に記入した形で確かめられます' : '収支内訳書は、作成コーナーに入力して作ります'
      }
      flush
    >
      <ul className="steps">
        {papers.map((p) => (
          <li key={p.key}>
            <Icon name="invoice" size={18} />
            <div className="grow">
              <b>{p.title}</b>
              <p>{p.detail}</p>
            </div>
            <button
              type="button"
              className="btn btn-sm"
              data-once
              aria-label={`${p.title}の PDF を保存`}
              onClick={() => void saveFile(PAPERS[p.key].path, paperFilename(p.key, year.year))}
            >
              <Icon name="download" />
              PDF を保存
            </button>
            <a
              className="btn btn-sm"
              aria-label={`${p.title}を見る`}
              href={formatHash({ tab: p.tab })}
              onClick={p.open}
            >
              見る
            </a>
          </li>
        ))}
      </ul>
    </Panel>
  )
}
