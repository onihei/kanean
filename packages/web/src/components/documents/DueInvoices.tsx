import { useState } from 'react'
import { api, type DueInvoice } from '../../api.js'
import { slashDate } from '../../lib/date.js'
import { useDueInvoices } from '../../lib/dueInvoices.js'
import { YenCol } from '../../ui/cols.js'
import { Callout } from '../../ui/layout.js'
import { Money } from '../../ui/Money.js'
import { attempt, Dialog, toast } from '../../ui/overlay.js'

/** 毎月など決まって請求している相手の、まだ作っていない請求書。まとめて下書きにする。 */
export function DueInvoices({ onMade }: { onMade: () => void }) {
  const { due, skip } = useDueInvoices()
  const [open, setOpen] = useState<readonly DueInvoice[] | null>(null)
  const names = [...new Set(due.map((d) => d.counterpartyName))]
  return (
    <>
      {due.length > 0 && (
        <Callout
          kind="info"
          actions={
            <button type="button" className="btn btn-sm" onClick={() => setOpen(due)}>
              下書きを作る
            </button>
          }
        >
          いつもの請求のうち、<b>{due.length}件</b>をまだ作っていません（
          {names.slice(0, 3).join('・')}
          {names.length > 3 && ` ほか${names.length - 3}社`}）
        </Callout>
      )}
      {open && (
        <ContinueDialog due={open} onSkip={skip} onMade={onMade} onClose={() => setOpen(null)} />
      )}
    </>
  )
}

function ContinueDialog({
  due,
  onSkip,
  onMade,
  onClose,
}: {
  due: readonly DueInvoice[]
  onSkip: (fromIds: readonly number[]) => void
  onMade: () => void
  onClose: () => void
}) {
  const [off, setOff] = useState<ReadonlySet<number>>(new Set())
  const [busy, setBusy] = useState(false)
  const chosen = due.filter((d) => !off.has(d.fromId)).map((d) => d.fromId)
  const toggle = (id: number) =>
    setOff((was) => new Set(was.has(id) ? [...was].filter((x) => x !== id) : [...was, id]))

  const make = async () => {
    setBusy(true)
    let made: number[] = []
    const ok = await attempt(async () => {
      if (chosen.length > 0) made = await api.continueInvoices(chosen)
    })
    setBusy(false)
    if (!ok) return
    onSkip([...off])
    onClose()
    if (made.length === 0) return
    onMade()
    toast(`${made.length}件の下書きを作りました`, {
      label: '元に戻す',
      onSelect: () => void attempt(() => Promise.all(made.map((id) => api.voidDocument(id)))),
    })
  }
  return (
    <Dialog
      title="いつもの請求書を作る"
      variant="modal wide"
      onClose={onClose}
      foot={
        <>
          {off.size > 0 && (
            <span className="muted small grow">外したものは、次に請求するまで知らせません</span>
          )}
          <button type="button" className="btn" onClick={onClose}>
            キャンセル
          </button>
          <button
            type="button"
            className="btn btn-primary"
            data-autofocus
            disabled={busy}
            onClick={() => void make()}
          >
            {chosen.length > 0 ? `${chosen.length}件の下書きを作る` : '今回は作らない'}
          </button>
        </>
      }
    >
      <div className="stack">
        <p>
          前回の請求書を写し、請求日と「11月分」のような月を進めます。金額は前回のままなので、発行する前に確かめてください。
        </p>
        <div className="tbl-wrap">
          <table className="tbl fixed">
            <colgroup>
              <col style={{ width: 40 }} />
              <col style={{ width: '32%' }} />
              <col />
              <col className="date" />
              <YenCol values={due.map((d) => d.amount)} />
            </colgroup>
            <thead>
              <tr>
                <th aria-label="作る" />
                <th>取引先</th>
                <th>件名</th>
                <th>請求日</th>
                <th className="num">金額</th>
              </tr>
            </thead>
            <tbody>
              {due.map((d) => (
                <tr
                  key={d.fromId}
                  className={off.has(d.fromId) ? 'clickable inactive' : 'clickable'}
                  onClick={() => toggle(d.fromId)}
                >
                  <td>
                    <input
                      type="checkbox"
                      aria-label={`${d.counterpartyName} ${d.subject ?? ''} を作る`}
                      checked={!off.has(d.fromId)}
                      onClick={(e) => e.stopPropagation()}
                      onChange={() => toggle(d.fromId)}
                    />
                  </td>
                  <td title={d.counterpartyName}>{d.counterpartyName}</td>
                  <td title={d.subject ?? undefined}>{d.subject}</td>
                  <td className="sub">{slashDate(d.issueDate)}</td>
                  <td className="num">
                    <Money v={d.amount} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </Dialog>
  )
}
