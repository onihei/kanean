import { useState } from 'react'
import type { FoundBackup, ImportBookResult } from '@kanean/shared'
import { api, ApiError, type AppMode, type ImportConflict, type ImportMode } from '../api.js'
import { dateTime } from '../lib/history.js'
import { inDesktop } from '../lib/shell.js'
import { FileDrop } from '../ui/FileDrop.js'
import { Dialog, toastError } from '../ui/overlay.js'

/** 取り込み方を決めて、取り込む。 */
type Take = (how?: ImportMode) => Promise<ImportBookResult>

/** 帳簿を取り込むところ。「この帳簿を書き出す」で作った zip か、控えのフォルダを渡す。同じ帳簿がもうあるときは、どうするかを尋ねる。 */
export function BookDrop({
  mode,
  onImported,
}: {
  mode: AppMode
  onImported: (result: ImportBookResult) => Promise<void>
}) {
  const [busy, setBusy] = useState(false)
  const [found, setFound] = useState<readonly FoundBackup[] | null>(null)
  const [conflict, setConflict] = useState<(ImportConflict & { take: Take }) | null>(null)

  const run = async (take: Take, how?: ImportMode) => {
    setConflict(null)
    setFound(null)
    setBusy(true)
    try {
      await onImported(await take(how))
    } catch (e) {
      if (e instanceof ApiError && e.conflict) setConflict({ ...e.conflict, take })
      else toastError(e)
    }
    setBusy(false)
  }
  const find = async () => {
    try {
      const { path } = await api.chooseFolder('find')
      if (!path) return
      const books = await api.findBackups(path)
      if (books.length === 0) toastError(new Error('選んだフォルダに、Kanean の控えはありません'))
      else setFound(books)
    } catch (e) {
      toastError(e)
    }
  }
  return (
    <>
      <FileDrop
        kinds="zip ファイル"
        label="zip ファイルを選ぶか、ここに置く"
        accept=".zip,application/zip"
        icon="upload"
        multiple={false}
        className="tall"
        busy={busy}
        busyLabel="取り込んでいます…"
        onFiles={([file]) => void run((how) => api.importBook(file, how))}
      />
      {inDesktop && (
        <p className="sub">
          iCloud Drive や外付けのディスクに控えがあるなら、
          <button type="button" className="btn-link" disabled={busy} onClick={() => void find()}>
            控えのフォルダを選ぶ
          </button>
          だけでも取り込めます。
        </p>
      )}
      {found && (
        <Dialog
          title="どの帳簿を取り込みますか？"
          onClose={() => setFound(null)}
          foot={
            <button type="button" className="btn" onClick={() => setFound(null)}>
              キャンセル
            </button>
          }
        >
          <div className="copies">
            <table className="plain-table">
              <tbody>
                {found.map(({ dir, bookName, copies: [newest] }) => (
                  <tr key={dir}>
                    <th scope="row">
                      {bookName}
                      <div className="small muted">
                        {dateTime(newest.madeAt)} の控え・仕訳 {newest.entryCount.toLocaleString()}
                        件
                      </div>
                    </th>
                    <td className="num">
                      <button
                        type="button"
                        className="btn btn-primary"
                        aria-label={`「${bookName}」を取り込む`}
                        onClick={() =>
                          void run((how) => api.importBackup({ dir, file: newest.file }, how))
                        }
                      >
                        取り込む
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Dialog>
      )}
      {conflict && (
        <Dialog
          title={mode === 'personal' ? 'いまの帳簿と置き換えますか？' : '同じ帳簿がもうあります'}
          onClose={() => setConflict(null)}
          foot={
            <>
              <button type="button" className="btn" onClick={() => setConflict(null)}>
                キャンセル
              </button>
              <button
                type="button"
                className={`btn ${mode === 'personal' ? 'btn-primary' : ''}`}
                onClick={() => void run(conflict.take, 'replace')}
              >
                置き換える
              </button>
              {mode === 'office' && (
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => void run(conflict.take, 'new')}
                >
                  別の帳簿として取り込む
                </button>
              )}
            </>
          }
        >
          <div className="stack tight">
            <p>
              {conflict.exportedAt ? `${dateTime(conflict.exportedAt)} の` : '前に書き出した'}「
              {conflict.incomingName}」です
              {conflict.incomingEntries !== null &&
                `（仕訳 ${conflict.incomingEntries.toLocaleString()}件）`}
              。 置き換えると、そのあとに入れた仕訳や設定は無くなります
              {conflict.existingEntries !== null &&
                `（いまの仕訳は ${conflict.existingEntries.toLocaleString()}件）`}
              。
            </p>
            <p className="sub">
              いまの内容は、先に控えてから置き換えます。設定の「データの保管」で、控えの一覧から戻せます。
            </p>
          </div>
        </Dialog>
      )}
    </>
  )
}
