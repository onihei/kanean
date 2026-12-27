import { FILING_METHOD_LABELS, FILING_TAX_KIND_LABELS } from '@kanean/shared'
import { useState } from 'react'
import { api, type FilingMethod, type FilingRecord, type FilingTaxKind } from '../../api.js'
import { slashDate, todayIso } from '../../lib/date.js'
import { needs65Hint } from '../../lib/filing.js'
import { yen } from '../../lib/format.js'
import { paperFilename, PAPERS, type PaperKey } from '../../lib/papers.js'
import { useQuery } from '../../lib/query.js'
import { useWorkspace } from '../../lib/workspace.js'
import { formatHash } from '../../nav/route.js'
import { Icon } from '../../ui/Icon.js'
import { DateInput } from '../../ui/inputs.js'
import { Callout, Empty, Field, Panel } from '../../ui/layout.js'
import { ask, attempt, Dialog } from '../../ui/overlay.js'
import { useProblems } from '../../ui/problems.js'
import { AttachmentList, EvidenceDrop } from '../Attachments.js'

/** 提出した日・受付番号と、そのときの控え。 */
export function Submissions({
  records,
  consumption,
}: {
  records: FilingRecord[]
  consumption: boolean
}) {
  const deduction = useQuery('blueDeduction', null, api.blueDeduction)
  const [adding, setAdding] = useState(false)
  const { year } = useWorkspace()
  /** 申告書を出せるのは、年が明けてから。 */
  const early = todayIso() <= year.endDate
  return (
    <>
      {needs65Hint(records, deduction.data ?? null) && (
        <Callout
          kind="warn"
          actions={
            <a className="btn btn-sm" href={formatHash({ tab: 'statement' })}>
              設定を見る
            </a>
          }
        >
          e-Tax で提出した記録がありますが、青色申告特別控除は e-Tax
          を使わない設定で計算しています。
        </Callout>
      )}
      <Panel
        title="提出の記録"
        actions={
          !early && (
            <button
              type="button"
              className={records.length === 0 ? 'btn btn-sm btn-primary' : 'btn btn-sm'}
              onClick={() => setAdding(true)}
            >
              <Icon name="plus" />
              提出を記録する
            </button>
          )
        }
        flush
      >
        {records.length === 0 ? (
          <Empty icon="send" title="まだ記録がありません">
            <p>
              {early ? `${year.year}年分の申告書を出せるのは、${year.year + 1}年1月からです。` : ''}
              提出したら、日付と受付番号を残します。そのときの申告書の PDF
              も、控えとして一緒に残せます。
            </p>
          </Empty>
        ) : (
          <ul className="steps">
            {records.map((r) => (
              <Submission key={r.id} record={r} />
            ))}
          </ul>
        )}
      </Panel>
      <p className="note">
        出したことの覚え書きです。受け付けられたかどうかは、e-Tax の受信通知で確かめてください。
      </p>
      {adding && (
        <RecordDialog
          records={records}
          consumption={consumption}
          white={deduction.data?.filingType === 'white'}
          onClose={() => setAdding(false)}
        />
      )}
    </>
  )
}

function Submission({ record: r }: { record: FilingRecord }) {
  const [busy, setBusy] = useState(false)
  const remove = async () => {
    const files = r.attachments.length
    const { ok } = await ask({
      title: 'この記録を削除しますか？',
      body: `${slashDate(r.submittedOn)}に提出した${FILING_TAX_KIND_LABELS[r.taxKind]}の記録です。${files > 0 ? `控え${files}件も一緒に消え、元に戻せません。` : ''}`,
      okLabel: '削除',
      danger: true,
    })
    if (ok) await attempt(() => api.deleteFilingRecord(r.id), '記録を削除しました')
  }
  const upload = async (files: File[]) => {
    setBusy(true)
    await attempt(async () => {
      for (const f of files) await api.uploadFilingAttachment(r.id, f)
    }, '控えを保存しました')
    setBusy(false)
  }
  return (
    <li className="done submission">
      <Icon name="ok" size={18} />
      <div className="grow">
        <b>
          {FILING_TAX_KIND_LABELS[r.taxKind]}
          {'　'}
          {slashDate(r.submittedOn)}
        </b>
        <p>
          {[
            FILING_METHOD_LABELS[r.method],
            r.receiptNumber && `受付番号 ${r.receiptNumber}`,
            r.amount !== null &&
              (r.amount < 0 ? `戻る税金 ${yen(-r.amount)}` : `納める税金 ${yen(r.amount)}`),
          ]
            .filter(Boolean)
            .join('・')}
        </p>
        {r.memo && <p>{r.memo}</p>}
        <AttachmentList items={r.attachments} readOnly={false} what="控え" />
        <EvidenceDrop label="受信通知などの控えを足す" busy={busy} onFiles={upload} />
      </div>
      <button
        type="button"
        className="btn btn-icon btn-sm btn-ghost"
        aria-label="この記録を削除"
        onClick={() => void remove()}
      >
        <Icon name="trash" size={14} />
      </button>
    </li>
  )
}

/** 控えに残す書類。所得税の申告には、青色申告決算書も付ける（白色申告の収支内訳書は、様式の PDF を作れない）。 */
const copiesOf = (tax: FilingTaxKind, white: boolean): PaperKey[] =>
  tax === 'consumption' ? ['consumption'] : white ? ['incomeTax'] : ['incomeTax', 'statement']

function RecordDialog({
  records,
  consumption,
  white,
  onClose,
}: {
  records: FilingRecord[]
  consumption: boolean
  white: boolean
  onClose: () => void
}) {
  const { year } = useWorkspace()
  const kinds: FilingTaxKind[] = consumption ? ['income_tax', 'consumption'] : ['income_tax']
  const [tax, setTax] = useState<FilingTaxKind>(
    kinds.find((k) => !records.some((r) => r.taxKind === k)) ?? 'income_tax',
  )
  const papers = copiesOf(tax, white)
  const [method, setMethod] = useState<FilingMethod>('corner_etax')
  const [date, setDate] = useState(todayIso())
  const [receipt, setReceipt] = useState('')
  const [memo, setMemo] = useState('')
  const [keepCopies, setKeepCopies] = useState(true)
  const [busy, setBusy] = useState(false)
  const again = records.some((r) => r.taxKind === tax)

  const problems = useProblems({ date: !date && '提出した日を入れてください' })
  const save = async () => {
    if (busy || problems.stop()) return
    setBusy(true)
    const ok = await attempt(async () => {
      // 控えを作れない（様式の無い年分など）なら、記録も残さずに理由を出す。
      const copies = keepCopies
        ? await Promise.all(
            papers.map((k) => api.file(PAPERS[k].path, paperFilename(k, year.year))),
          )
        : []
      const record = await api.createFilingRecord({
        taxKind: tax,
        method,
        submittedOn: date,
        receiptNumber: receipt.trim() || null,
        memo: memo.trim() || null,
      })
      for (const f of copies) await api.uploadFilingAttachment(record.id, f)
    }, '提出を記録しました')
    setBusy(false)
    if (ok) onClose()
  }

  return (
    <Dialog
      title="提出を記録する"
      onClose={onClose}
      foot={
        <>
          <button type="button" className="btn" onClick={onClose}>
            キャンセル
          </button>
          <button type="submit" form="filing-record" className="btn btn-primary" disabled={busy}>
            記録する
          </button>
        </>
      }
    >
      <form
        ref={problems.form}
        id="filing-record"
        className="grid-2"
        onSubmit={(e) => {
          e.preventDefault()
          void save()
        }}
      >
        {kinds.length > 1 && (
          <Field label="税目">
            <select value={tax} onChange={(e) => setTax(e.target.value as FilingTaxKind)}>
              {kinds.map((k) => (
                <option key={k} value={k}>
                  {FILING_TAX_KIND_LABELS[k]}
                </option>
              ))}
            </select>
          </Field>
        )}
        <Field label="提出した日" error={problems.of('date')}>
          <DateInput value={date} onChange={setDate} />
        </Field>
        <Field label="提出のしかた">
          <select value={method} onChange={(e) => setMethod(e.target.value as FilingMethod)}>
            {Object.entries(FILING_METHOD_LABELS).map(([k, label]) => (
              <option key={k} value={k}>
                {label}
              </option>
            ))}
          </select>
        </Field>
        <Field label="受付番号" hint="e-Tax の受信通知に載っています">
          <input
            data-autofocus
            value={receipt}
            inputMode="numeric"
            onChange={(e) => setReceipt(e.target.value)}
          />
        </Field>
        <Field label="メモ" style={{ gridColumn: '1 / -1' }}>
          <input
            value={memo}
            placeholder={again ? '例 経費の漏れを直して出し直し' : undefined}
            onChange={(e) => setMemo(e.target.value)}
          />
        </Field>
        <label className="check option-check wide">
          <input
            type="checkbox"
            checked={keepCopies}
            onChange={(e) => setKeepCopies(e.target.checked)}
          />
          <span>
            いまの申告書の PDF を控えに残す
            <span className="muted small">
              {papers.map((k) => PAPERS[k].name).join('・')}
              。後から帳簿を直しても、控えは変わりません
            </span>
          </span>
        </label>
        {again && (
          <p className="note wide">
            {FILING_TAX_KIND_LABELS[tax]}
            はすでに記録があります。訂正や修正で出し直したものとして、別の記録にします。
          </p>
        )}
      </form>
    </Dialog>
  )
}
