import { useState } from 'react'
import { api } from '../api.js'
import { slashDate } from '../lib/date.js'
import { ACTION_LABEL, amountOf, dateTime, describeChange } from '../lib/history.js'
import { useNames } from '../lib/masters.js'
import { useQuery } from '../lib/query.js'
import { useWorkspace } from '../lib/workspace.js'
import { Empty, Loaded, Pager } from '../ui/layout.js'
import { Money } from '../ui/Money.js'
import { Dialog } from '../ui/overlay.js'

const PAGE_SIZE = 50

/** 年度の、仕訳の訂正と削除の記録。消した仕訳も、消す前の内容で残っている。 */
export function HistoryDialog({ onClose }: { onClose: () => void }) {
  const { year } = useWorkspace()
  const [offset, setOffset] = useState(0)
  const query = useQuery('auditLogs', { offset }, () => api.auditLogs({ offset, limit: PAGE_SIZE }))
  const names = useNames()
  return (
    <Dialog
      title={`${year.year}年度の変更の履歴`}
      variant="modal wide"
      onClose={onClose}
      foot={
        <button type="button" className="btn" onClick={onClose}>
          閉じる
        </button>
      }
    >
      <Loaded query={query}>
        {({ logs, total }) =>
          total === 0 ? (
            <Empty icon="journal" title="直した仕訳も、消した仕訳もありません">
              仕訳を直したり消したりすると、日時と、変える前の内容が自動で残ります。
            </Empty>
          ) : (
            <>
              <div className="row between list-summary">
                <span className="muted">
                  直した仕訳と消した仕訳の、日時と前の内容が自動で残ります。ここでは変えられません。
                </span>
                <Pager offset={offset} limit={PAGE_SIZE} total={total} onMove={setOffset} />
              </div>
              <table className="tbl changes">
                <colgroup>
                  <col style={{ width: 132 }} />
                  <col style={{ width: 104 }} />
                  <col style={{ width: 60 }} />
                  <col style={{ width: 88 }} />
                  <col />
                  <col style={{ width: 104 }} />
                </colgroup>
                <thead>
                  <tr>
                    <th>日時</th>
                    <th>変更</th>
                    <th className="num">No.</th>
                    <th>取引日</th>
                    <th>変える前の内容</th>
                    <th className="num">金額</th>
                  </tr>
                </thead>
                <tbody>
                  {logs.map((l) => {
                    const changes = describeChange(l, names)
                    return (
                      <tr key={l.id}>
                        <td className="muted">{dateTime(l.at)}</td>
                        <td>{ACTION_LABEL[l.action]}</td>
                        <td className="num muted">{l.before?.entry.slipNo ?? l.targetId}</td>
                        <td>{l.before && slashDate(l.before.entry.entryDate)}</td>
                        <td className="wrap">
                          {l.before?.entry.description ?? '（摘要なし）'}
                          {changes.map((c) => (
                            <div key={c} className="small sub">
                              {c}
                            </div>
                          ))}
                          {l.note && <div className="small muted">理由: {l.note}</div>}
                        </td>
                        <td className="num">{l.before && <Money v={amountOf(l.before)} />}</td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </>
          )
        }
      </Loaded>
    </Dialog>
  )
}
