import { useState } from 'react'
import type { DocumentStatus } from '@kanean/shared'
import { api, type DocumentType, type DocumentView } from '../../api.js'
import { slashDate, todayIso } from '../../lib/date.js'
import {
  DATE_NAMES,
  daysOverdue,
  DOCUMENT_LABELS,
  documentsInYear,
  headline,
  statusLabel,
} from '../../lib/documents.js'
import { matcher, searchTarget } from '../../lib/kana.js'
import { useKept, useQuery } from '../../lib/query.js'
import { useWorkspace } from '../../lib/workspace.js'
import { formatHash, navigate } from '../../nav/route.js'
import { TextCol, YenCol } from '../../ui/cols.js'
import { Icon } from '../../ui/Icon.js'
import { Kpi } from '../../ui/Kpi.js'
import { Empty, Loaded, Page, Seg } from '../../ui/layout.js'
import { Money } from '../../ui/Money.js'
import { SearchBox } from '../../ui/SearchBox.js'
import { DueInvoices } from './DueInvoices.js'
import { PaymentDialog } from './PaymentDialog.js'

const ORDER: readonly DocumentType[] = ['invoice', 'quote', 'delivery', 'receipt']

type Filter = 'all' | Exclude<DocumentStatus, 'void'>
const FILTERS: Readonly<Record<'invoice' | 'other', readonly { value: Filter; label: string }[]>> =
  {
    invoice: [
      { value: 'all', label: 'すべて' },
      { value: 'draft', label: '下書き' },
      { value: 'issued', label: '入金待ち' },
      { value: 'collected', label: '入金済み' },
    ],
    other: [
      { value: 'all', label: 'すべて' },
      { value: 'draft', label: '下書き' },
      { value: 'issued', label: '発行済み' },
    ],
  }

/** 書類の一覧。 */
export function DocumentList({ docType }: { docType: DocumentType }) {
  const { year, years, readOnly } = useWorkspace()
  const label = DOCUMENT_LABELS[docType]
  const query = useQuery(`documents/${docType}`, null, () => api.documents(docType), true)
  return (
    <Page
      title={label}
      actions={
        !readOnly && (
          <a
            className="btn btn-primary"
            href={formatHash({ tab: 'invoices', newDocument: { docType } })}
          >
            <Icon name="plus" />
            {label}を作る
          </a>
        )
      }
      tabs={
        <nav className="tabs" aria-label="書類の種類">
          {ORDER.map((t) => (
            <a
              key={t}
              href={formatHash({ tab: 'invoices', documentType: t })}
              className={t === docType ? 'tab active' : 'tab'}
              aria-current={t === docType ? 'page' : undefined}
            >
              {DOCUMENT_LABELS[t]}
            </a>
          ))}
        </nav>
      }
    >
      <Loaded query={query}>
        {(all) => (
          <Documents key={docType} docType={docType} docs={documentsInYear(all, year, years)} />
        )}
      </Loaded>
    </Page>
  )
}

function Documents({ docType, docs }: { docType: DocumentType; docs: readonly DocumentView[] }) {
  const { year, readOnly } = useWorkspace()
  const [filter, setFilter] = useKept<Filter>(`documents/${docType}/filter`, 'all')
  const [q, setQ] = useKept(`documents/${docType}/q`, '')
  const [paying, setPaying] = useState<DocumentView | null>(null)
  const today = todayIso()
  const label = DOCUMENT_LABELS[docType]
  if (docs.length === 0) {
    if (readOnly) return <Empty icon="invoice" title={`${year.year}年度の${label}はありません`} />
    return (
      <Empty icon="invoice" title={`${year.year}年度の${label}はまだありません`}>
        {docType === 'invoice' && (
          <p>
            発行すると、売上と売掛金の仕訳も一緒にできます。取引先を選ぶと、前回の内容を写します。
          </p>
        )}
        {docType === 'quote' && <p>受注したら、同じ内容で納品書や請求書を作れます。</p>}
      </Empty>
    )
  }
  const hit = matcher(q)
  const found = docs.filter((d) =>
    hit(searchTarget(d.docNo, d.counterpartyName, d.subject, String(headline(d)))),
  )
  const shown = found.filter((d) => filter === 'all' || d.status === filter)
  const names = DATE_NAMES[docType]
  const inYear = (iso: string) => iso >= year.startDate && iso <= year.endDate
  const date = (iso: string | null) =>
    iso ? slashDate(inYear(iso) ? iso.slice(5) : iso) : <span className="muted">—</span>
  return (
    <>
      {docType === 'invoice' && <Summary docs={docs} today={today} />}
      {docType === 'invoice' && <DueInvoices onMade={() => (setFilter('draft'), setQ(''))} />}
      <div className="toolbar">
        <Seg
          label="状態"
          value={filter}
          onChange={setFilter}
          options={FILTERS[docType === 'invoice' ? 'invoice' : 'other'].map((f) => ({
            value: f.value,
            label: (
              <>
                {f.label}
                <span className="seg-count">
                  {f.value === 'all'
                    ? found.length
                    : found.filter((d) => d.status === f.value).length}
                </span>
              </>
            ),
          }))}
        />
        <span className="spacer" />
        <SearchBox
          value={q}
          onChange={setQ}
          placeholder="取引先・件名・番号・金額"
          label={`${label}を検索`}
          width={230}
        />
      </div>
      {shown.length === 0 ? (
        <Empty icon="invoice" title={`条件に合う${label}はありません`}>
          <button type="button" className="btn" onClick={() => (setFilter('all'), setQ(''))}>
            絞り込みを外す
          </button>
        </Empty>
      ) : (
        <div className="tbl-wrap sticky-head">
          <table className="tbl fixed documents">
            <colgroup>
              <col
                className={shown.some((d) => d.issueDate && !inYear(d.issueDate)) ? 'date' : 'day'}
              />
              <TextCol least="76px" texts={shown.map((d) => d.docNo ?? '番号なし')} />
              <col style={{ width: '21%' }} />
              <col />
              <YenCol values={shown.map(headline)} />
              {names.due && <col className="date" />}
              <col style={{ width: 88 }} />
              {docType === 'invoice' && !readOnly && <col style={{ width: 86 }} />}
            </colgroup>
            <thead>
              <tr>
                <th>{names.date}</th>
                <th>番号</th>
                <th>取引先</th>
                <th>{docType === 'receipt' ? '但し書き' : '件名'}</th>
                <th className="num">金額</th>
                {names.due && <th>{names.due}</th>}
                <th>状態</th>
                {docType === 'invoice' && !readOnly && <th aria-label="操作" />}
              </tr>
            </thead>
            <tbody>
              {shown.map((d) => {
                const status = statusLabel(d, today)
                return (
                  <tr
                    key={d.id}
                    className="clickable"
                    onClick={() => navigate({ tab: 'invoices', documentId: d.id })}
                  >
                    <td className="sub">{date(d.issueDate)}</td>
                    <td>
                      <a
                        className="plain"
                        href={formatHash({ tab: 'invoices', documentId: d.id })}
                        onClick={(e) => e.stopPropagation()}
                      >
                        {d.docNo ?? '番号なし'}
                      </a>
                    </td>
                    <td title={d.counterpartyName ?? undefined}>
                      {d.counterpartyName ?? <span className="muted">宛先がありません</span>}
                    </td>
                    <td title={d.subject ?? undefined}>{d.subject}</td>
                    <td className="num">
                      <Money v={headline(d)} />
                    </td>
                    {names.due && <td className="sub">{date(d.dueDate)}</td>}
                    <td>
                      {status.kind === 'ok' ? (
                        <span className="muted">{status.text}</span>
                      ) : (
                        <span className={`badge ${status.kind}`}>{status.text}</span>
                      )}
                    </td>
                    {docType === 'invoice' && !readOnly && (
                      <td className="row-actions">
                        {d.status === 'issued' && (
                          <button
                            type="button"
                            className={daysOverdue(d, today) > 0 ? 'btn-link' : 'btn-link on-row'}
                            aria-label={`${d.docNo ?? '番号のない請求書'} の入金を記録`}
                            onClick={(e) => {
                              e.stopPropagation()
                              setPaying(d)
                            }}
                          >
                            入金を記録
                          </button>
                        )}
                      </td>
                    )}
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
      {paying && <PaymentDialog doc={paying} onClose={() => setPaying(null)} />}
    </>
  )
}

/** 入金の見通し。 */
function Summary({ docs, today }: { docs: readonly DocumentView[]; today: string }) {
  const { year } = useWorkspace()
  const waiting = docs.filter((d) => d.status === 'issued')
  const late = waiting.filter((d) => daysOverdue(d, today) > 0)
  const billed = docs.filter(
    (d) =>
      d.status !== 'draft' &&
      d.issueDate &&
      d.issueDate >= year.startDate &&
      d.issueDate <= year.endDate,
  )
  const sum = (list: readonly DocumentView[]): number => list.reduce((s, d) => s + headline(d), 0)
  const next = waiting
    .map((d) => d.dueDate)
    .filter((d) => d !== null && d >= today)
    .sort()[0]
  return (
    <div className="kpis three">
      <Kpi label="入金待ち" value={sum(waiting)}>
        {waiting.length > 0
          ? `${waiting.length}件${next ? `・次の期限 ${slashDate(next.slice(5))}` : ''}`
          : 'ありません'}
      </Kpi>
      <Kpi label="うち期限を過ぎたもの" value={sum(late)}>
        {late.length > 0 ? <span className="error-text">{late.length}件</span> : 'ありません'}
      </Kpi>
      <Kpi label={`${year.year}年度の請求額`} value={sum(billed)}>
        {billed.length}件
      </Kpi>
    </div>
  )
}
