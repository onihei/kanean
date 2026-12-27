import type { DocumentReceipt } from '@kanean/shared'
import { useState, type ReactNode } from 'react'
import { api, type DocumentDetail, type DocumentType } from '../../api.js'
import { slashDate, todayIso } from '../../lib/date.js'
import {
  daysOverdue,
  DOCUMENT_LABELS,
  dueText,
  headline,
  mailText,
  receiptText,
  statusLabel,
} from '../../lib/documents.js'
import { yen } from '../../lib/format.js'
import { findIn, useMasters } from '../../lib/masters.js'
import { useQuery } from '../../lib/query.js'
import { formatHash, navigate } from '../../nav/route.js'
import { Icon, type IconName } from '../../ui/Icon.js'
import { Page, Panel } from '../../ui/layout.js'
import { ask, attempt, Menu, toast, type MenuItem } from '../../ui/overlay.js'
import { PrintFileLink } from '../../ui/print.js'
import { saveFile } from '../../ui/saveFile.js'
import { AttachmentList } from '../Attachments.js'
import { EntryDrawer } from '../EntryDrawer.js'
import { BackToList } from './BackToList.js'
import { Paper } from './Paper.js'
import { PaymentDialog } from './PaymentDialog.js'

/** 発行した書類。左にこれまでとこれからの手順、右に発行したときの紙面を出す。 */
export function IssuedDocument({ slot, doc }: { slot: string; doc: DocumentDetail }) {
  const label = DOCUMENT_LABELS[doc.docType]
  const today = todayIso()
  const status = statusLabel(doc, today)
  const [paying, setPaying] = useState(false)
  const [entryId, setEntryId] = useState<number | null>(null)
  const paper = useQuery(null, null, () => api.documentPaper(doc.id))
  const copy = doc.copies.at(-1)
  const overdue = daysOverdue(doc, today)

  const reopen = async () => {
    const { ok } = await ask({
      title: '下書きに戻しますか？',
      body:
        doc.docType === 'invoice'
          ? '計上した売上と売掛金の仕訳を消します。直したら、もう一度発行してください。発行したときの控えは残ります。'
          : '直したら、もう一度発行してください。発行したときの控えは残ります。',
      okLabel: '下書きに戻す',
    })
    if (ok) await attempt(() => api.reopenDocument(doc.id), '下書きに戻しました')
  }
  const items: MenuItem[] = [
    {
      label: `続きの${label}を作る`,
      icon: 'copy',
      onSelect: () =>
        navigate({ tab: 'invoices', newDocument: { docType: doc.docType, fromId: doc.id } }),
    },
    ...(doc.status === 'issued'
      ? [
          {
            label: '下書きに戻して直す',
            icon: 'undo',
            onSelect: () => void reopen(),
          } satisfies MenuItem,
        ]
      : []),
  ]
  const paperPath = `/api/documents/${doc.id}/paper.pdf`

  return (
    <>
      <BackToList docType={doc.docType} id={doc.id} />
      <Page
        title={
          <>
            {label} {doc.docNo} <span className={`badge ${status.kind}`}>{status.text}</span>
          </>
        }
        lead={[doc.counterpartyName, doc.subject].filter(Boolean).join('　') || '\u00a0'}
        actions={
          <>
            <Menu
              className="btn btn-icon"
              label="この書類の操作"
              align="right"
              button={<Icon name="more" />}
              items={items}
            />
            <PrintFileLink path={paperPath} />
            <button
              type="button"
              className={overdue > 0 ? 'btn' : 'btn btn-primary'}
              data-once
              onClick={() => void saveFile(paperPath, copy?.fileName ?? `${label}.pdf`)}
            >
              <Icon name="download" />
              PDF を保存
            </button>
          </>
        }
      >
        <div className="doc">
          <div className="stack">
            <Panel flush>
              <ul className="steps">
                <Step
                  icon="ok"
                  done
                  title={doc.issueDate ? `${slashDate(doc.issueDate)} 付で発行` : '発行済み'}
                >
                  <p>
                    {yen(headline(doc))}
                    {doc.docType === 'invoice' && 'を売掛金に計上しました'}
                  </p>
                  <div className="row wrap step-links">
                    <CopyMail doc={doc} />
                    {doc.docType === 'invoice' && doc.journalEntryId != null && (
                      <button
                        type="button"
                        className="btn-link small"
                        onClick={() => setEntryId(doc.journalEntryId)}
                      >
                        売上の仕訳を見る
                      </button>
                    )}
                  </div>
                </Step>
                {doc.docType === 'invoice' && (
                  <PaymentStep
                    doc={doc}
                    overdue={overdue}
                    today={today}
                    onPay={() => setPaying(true)}
                    onEntry={() => setEntryId(doc.paymentEntryId)}
                  />
                )}
                <NextDocuments doc={doc} />
              </ul>
            </Panel>
            {doc.memo && (
              <Panel title="メモ">
                <p>{doc.memo}</p>
              </Panel>
            )}
            {doc.copies.length > 1 && (
              <Panel title="以前に発行した控え">
                <AttachmentList items={doc.copies.slice(0, -1)} readOnly what="控え" />
              </Panel>
            )}
          </div>
          <div className="doc-paper">
            <Paper
              slot={slot}
              bytes={paper.data}
              error={paper.error}
              name={`${label} ${doc.docNo ?? ''}`}
            />
          </div>
        </div>
      </Page>
      {paying && <PaymentDialog doc={doc} onClose={() => setPaying(false)} />}
      {entryId != null && (
        <EntryDrawer
          id={entryId}
          ids={[entryId]}
          onMove={setEntryId}
          onClose={() => setEntryId(null)}
        />
      )}
    </>
  )
}

function Step({
  icon,
  done = false,
  warn = false,
  title,
  action,
  children,
}: {
  icon: IconName
  done?: boolean
  warn?: boolean
  title: ReactNode
  action?: ReactNode
  children?: ReactNode
}) {
  return (
    <li className={done ? 'done' : warn ? 'warn' : 'todo'}>
      <Icon name={icon} size={18} />
      <div className="grow">
        <b>{title}</b>
        {children}
      </div>
      {action}
    </li>
  )
}

/** 入金の記録を取り消したとき、入金の仕訳がどうなるか。 */
const CANCELED: Readonly<Record<DocumentReceipt['from'], string>> = {
  here: '入金の仕訳は消えます。',
  imported: '取り込んだ入金の仕訳は、確認待ちに戻ります。',
  entry: '手で入れた仕訳との結び付きを外すだけで、仕訳は残ります。',
}

function PaymentStep({
  doc,
  overdue,
  today,
  onPay,
  onEntry,
}: {
  doc: DocumentDetail
  overdue: number
  today: string
  onPay: () => void
  onEntry: () => void
}) {
  if (doc.status !== 'collected') {
    return (
      <Step
        icon={overdue > 0 ? 'warn' : 'yen'}
        warn={overdue > 0}
        title={overdue > 0 ? '入金がまだありません' : '入金を待っています'}
        action={
          <button type="button" className={overdue > 0 ? 'btn btn-primary' : 'btn'} onClick={onPay}>
            入金を記録
          </button>
        }
      >
        <p>
          {doc.dueDate
            ? `支払期限 ${slashDate(doc.dueDate)}（${dueText(doc.dueDate, today)}）`
            : '支払期限は決めていません'}
        </p>
        {overdue > 0 && (
          <div className="row wrap step-links">
            <CopyMail doc={doc} overdue />
          </div>
        )}
      </Step>
    )
  }
  const cancel = async () => {
    const { ok } = await ask({
      title: '入金の記録を取り消しますか？',
      body: `請求書を入金待ちに戻します。${CANCELED[doc.received?.from ?? 'here']}`,
      okLabel: '取り消す',
    })
    if (ok) await attempt(() => api.uncollectDocument(doc.id), '入金待ちに戻しました')
  }
  return (
    <Step
      icon="ok"
      done
      title={doc.paymentDate ? `${slashDate(doc.paymentDate)} に入金` : '入金済み'}
    >
      {doc.received && <p>{receiptText(doc.received)}</p>}
      <div className="row wrap step-links">
        <button type="button" className="btn-link small" onClick={onEntry}>
          入金の仕訳を見る
        </button>
        <button type="button" className="btn-link small" onClick={() => void cancel()}>
          入金を取り消す
        </button>
      </div>
    </Step>
  )
}

/** この書類から作れる書類。 */
const NEXT: Readonly<Record<DocumentType, { types: DocumentType[]; hint: string }>> = {
  quote: { types: ['delivery', 'invoice'], hint: '受注したら作れます' },
  delivery: { types: ['invoice'], hint: '納品した日の売上として、この内容で作れます' },
  invoice: { types: ['receipt'], hint: '求められたら、この内容で作れます' },
  receipt: { types: [], hint: '' },
}

function NextDocuments({ doc }: { doc: DocumentDetail }) {
  const { types, hint } = NEXT[doc.docType]
  const missing = types.filter(
    (t) => !doc.linked.some((l) => l.docType === t && l.id !== doc.convertedFromId),
  )
  return (
    <>
      {doc.linked.map((l) => (
        <Step
          key={l.id}
          icon="link"
          done={l.status !== 'draft'}
          title={
            <a
              href={formatHash({ tab: 'invoices', documentId: l.id })}
            >{`${DOCUMENT_LABELS[l.docType]} ${l.docNo ?? ''}`}</a>
          }
        >
          <p>
            {l.id === doc.convertedFromId
              ? 'もとにした書類です'
              : l.status === 'draft'
                ? 'この書類から作りました（下書き）'
                : 'この書類から作りました'}
          </p>
        </Step>
      ))}
      {missing.length > 0 && (
        <Step
          icon="invoice"
          title={missing.map((t) => DOCUMENT_LABELS[t]).join('・')}
          action={missing.map((t) => (
            <a
              key={t}
              className="btn"
              href={formatHash({ tab: 'invoices', newDocument: { docType: t, fromId: doc.id } })}
            >
              {DOCUMENT_LABELS[t]}を作る
            </a>
          ))}
        >
          <p>{hint}</p>
        </Step>
      )}
    </>
  )
}

/** @param overdue 期限を過ぎた入金を確かめる文面にする。 */
function CopyMail({ doc, overdue = false }: { doc: DocumentDetail; overdue?: boolean }) {
  const masters = useMasters()
  const copy = () =>
    attempt(async () => {
      await navigator.clipboard.writeText(
        mailText(
          doc,
          findIn(masters, 'counterparties', doc.counterpartyId),
          await api.businessSettings(),
          overdue,
        ),
      )
      toast(
        overdue
          ? '入金を確かめるメールの文面をコピーしました'
          : 'メールの文面をコピーしました。PDF を添えて送ってください',
      )
    })
  return (
    <button type="button" className="btn-link small" onClick={() => void copy()}>
      {overdue ? '入金を確かめるメールの文面をコピー' : '送るメールの文面をコピー'}
    </button>
  )
}
