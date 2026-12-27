import { api, type JournalImportView } from '../../api.js'
import { slashDate } from '../../lib/date.js'
import { dateTime } from '../../lib/history.js'
import { useQuery } from '../../lib/query.js'
import { useWorkspace } from '../../lib/workspace.js'
import { Panel } from '../../ui/layout.js'
import { ask, attempt, toast } from '../../ui/overlay.js'
import { JournalDrop } from '../journalImport/JournalDrop.js'

/** ほかの会計ソフトの仕訳帳を取り込むところと、これまでの取り込み。 */
export function JournalImportPanel() {
  const { reloadYears } = useWorkspace()
  const imports = useQuery('journalImports', null, api.journalImports, true).data ?? []
  return (
    <Panel title="ほかの会計ソフトの仕訳帳を取り込む">
      <div className="stack">
        <p className="sub">
          ほかの会計ソフトで書き出した仕訳帳（CSV）を、いま開いている帳簿に入れます。科目の入れ先は、取り込む前に見比べて直せます。
        </p>
        <JournalDrop onImported={() => void reloadYears()} />
        {imports.length > 0 && <Imports imports={imports} />}
      </div>
    </Panel>
  )
}

function Imports({ imports }: { imports: readonly JournalImportView[] }) {
  const { reloadYears } = useWorkspace()
  const undo = async (i: JournalImportView) => {
    const { ok } = await ask({
      title: '仕訳帳の取り込みを取り消しますか？',
      body: (
        <div className="stack">
          <p>
            「{i.fileName}」から取り込んだ{i.count.toLocaleString()}
            件の仕訳を消します。このために作った年度・科目・取引先も、ほかで使っていなければ消します。開始残高を手で入れた年度は残します。
          </p>
          {i.edited > 0 && (
            <p className="warn-text">
              取り込んだあとに直した仕訳が{i.edited.toLocaleString()}件あります。それも消えます。
            </p>
          )}
        </div>
      ),
      okLabel: '取り消す',
      cancelLabel: 'やめる',
      danger: true,
    })
    if (!ok) return
    await attempt(async () => {
      const { removed, kept } = await api.undoJournalImport(i.id)
      toast(
        `${removed.toLocaleString()}件の仕訳を消しました${kept > 0 ? `。領収書などを付けた${kept}件は残しました` : ''}`,
      )
      await reloadYears()
    })
  }
  return (
    <div className="tbl-wrap">
      <table className="tbl fixed">
        <colgroup>
          <col />
          <col style={{ width: 140 }} />
          <col style={{ width: 84 }} />
          <col style={{ width: 200 }} />
          <col style={{ width: 96 }} />
        </colgroup>
        <thead>
          <tr>
            <th>取り込んだファイル</th>
            <th>取り込んだ日時</th>
            <th className="num">仕訳</th>
            <th>期間</th>
            <th aria-label="操作" />
          </tr>
        </thead>
        <tbody>
          {imports.map((i) => (
            <tr key={i.id}>
              <td title={i.fileName}>{i.fileName}</td>
              <td>{dateTime(i.importedAt)}</td>
              <td className="num">{i.count.toLocaleString()}件</td>
              <td>{i.from && i.to && `${slashDate(i.from)} 〜 ${slashDate(i.to)}`}</td>
              <td className="row-actions">
                {i.closed ? (
                  <span className="muted small" title="締めた年度の仕訳があるので、取り消せません">
                    締め済み
                  </span>
                ) : (
                  <button
                    type="button"
                    className="btn btn-sm"
                    aria-label={`「${i.fileName}」の取り込みを取り消す`}
                    onClick={() => void undo(i)}
                  >
                    取り消す
                  </button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
