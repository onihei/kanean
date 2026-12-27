import type { ImportRun } from '@kanean/shared'
import { api, type LinkedService } from '../../api.js'
import { monthDay } from '../../lib/date.js'
import { dateTime } from '../../lib/history.js'
import { useQuery } from '../../lib/query.js'
import { ask, attempt } from '../../ui/overlay.js'

/** 口座の、これまでの取り込み。別の口座の明細を入れてしまったときに、1回分ごと取り消せる。 */
export function ImportRuns({
  service,
  onUndone,
}: {
  service: LinkedService
  onUndone: (batchId: number) => void
}) {
  const runs =
    useQuery(
      'importRuns',
      { ref: service.accountRef },
      () => api.importRuns(service.accountRef),
      true,
    ).data ?? []
  const undo = async (run: ImportRun) => {
    const { ok } = await ask({
      title: `${dateTime(run.importedAt)} の取り込みを取り消しますか？`,
      body: (
        <div className="stack tight">
          <p>
            取り込んだ{run.count.toLocaleString()}
            件の明細と、そこから作った仕訳を消します。付けた領収書なども消えます。
          </p>
          {run.confirmed > 0 && (
            <p className="warn-text">
              もう確定した仕訳が{run.confirmed.toLocaleString()}件あります。それも消えます。
            </p>
          )}
        </div>
      ),
      okLabel: '取り消す',
      cancelLabel: 'やめる',
      danger: true,
    })
    if (ok && (await attempt(() => api.undoImport(run.id), '取り込みを取り消しました')))
      onUndone(run.id)
  }
  return (
    runs.length > 0 && (
      <details>
        <summary>これまでの取り込み（{runs.length}回）</summary>
        <table className="plain-table">
          <tbody>
            {runs.map((run) => (
              <tr key={run.id}>
                <th scope="row">
                  {dateTime(run.importedAt)}
                  {run.fileName && <div className="small muted">{run.fileName}</div>}
                </th>
                <td className="num">
                  {run.count.toLocaleString()}件
                  <div className="small muted">
                    {monthDay(run.from)}
                    {run.to !== run.from && `〜${monthDay(run.to)}`}
                  </div>
                </td>
                <td className="num">
                  <button
                    type="button"
                    className="btn-link small"
                    aria-label={`${dateTime(run.importedAt)} の取り込みを取り消す`}
                    onClick={() => void undo(run)}
                  >
                    取り消す
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    )
  )
}
