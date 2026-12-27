import { useState } from 'react'
import type { BookBackups, BookCopy } from '@kanean/shared'
import { api } from '../../api.js'
import { fmtSize } from '../../lib/format.js'
import { dateTime } from '../../lib/history.js'
import { clearQueryCache, useQuery } from '../../lib/query.js'
import { inDesktop } from '../../lib/shell.js'
import { useWorkspace } from '../../lib/workspace.js'
import { Callout, Loaded, Panel } from '../../ui/layout.js'
import { ask, attempt, toast } from '../../ui/overlay.js'
import { SettingRow } from './layout.js'

/** はじめに出す控えの数。残りは開いて見る。 */
const SHOWN = 5

/** 帳簿の控え。アプリを閉じるたびに自動で取り、どの時点にも戻せる。 */
export function BackupPanel() {
  const { book } = useWorkspace()
  const query = useQuery('backups', { book: book.id }, () => api.backups(book.id), true)
  return (
    <Panel title="帳簿の控え" flush>
      <Loaded query={query}>{(backups) => <Backups backups={backups} />}</Loaded>
    </Panel>
  )
}

function Backups({ backups: { folder, lastAt, failure, copies } }: { backups: BookBackups }) {
  const { book } = useWorkspace()
  const restore = useRestore()
  const [busy, setBusy] = useState(false)
  const during = async (work: () => Promise<unknown>) => {
    setBusy(true)
    await work()
    setBusy(false)
  }
  const copyNow = () =>
    attempt(async () => {
      const before = copies?.[0]?.file
      const made = await api.backupNow(book.id)
      toast(made.copies?.[0]?.file === before ? '前の控えから変わっていません' : '控えを取りました')
    })
  const choose = () =>
    attempt(async () => {
      const { path } = await api.chooseFolder('keep')
      if (path)
        await attempt(
          () => api.setBackupFolder(path),
          '置き場所を変えて、控えを取りました。前の場所の控えも残っています',
        )
    })

  return (
    <>
      {failure && (
        <div className="panel-body">
          <Callout kind="warn">{failure}</Callout>
        </div>
      )}
      <SettingRow
        title="最後の控え"
        note="アプリを閉じるときに、前の控えから変わっていれば自動で取ります。"
      >
        <span className="row">
          <span>{lastAt ? dateTime(lastAt) : 'まだありません'}</span>
          <button
            type="button"
            className="btn"
            disabled={busy}
            onClick={() => void during(copyNow)}
          >
            いま控えを取る
          </button>
        </span>
      </SettingRow>
      <SettingRow
        title="置き場所"
        note={
          folder.chosen
            ? folder.label
            : `${folder.label}にあります。Mac が壊れると帳簿と一緒に無くなるので、iCloud Drive や外付けのディスクに置くと安心です。`
        }
      >
        {inDesktop && (
          <span className="row">
            {copies && copies.length > 0 && (
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => void attempt(api.showBackupFolder)}
              >
                Finder で開く
              </button>
            )}
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={() => void during(choose)}
            >
              置き場所を選ぶ…
            </button>
          </span>
        )}
      </SettingRow>
      {copies === null ? (
        <p className="panel-body sub">
          いまは「{folder.label}」につながりません。つながると、控えの一覧が出ます。
        </p>
      ) : (
        copies.length > 0 && <CopyList copies={copies} restore={restore} />
      )}
    </>
  )
}

/** 控えの一覧。新しい順に並べ、どれにも戻せる。 */
export function CopyList({
  copies,
  restore,
}: {
  copies: readonly BookCopy[]
  restore: (copy: BookCopy) => Promise<void>
}) {
  const [all, setAll] = useState(false)
  const shown = all ? copies : copies.slice(0, SHOWN)
  return (
    <div className="panel-body copies">
      <table className="plain-table">
        <tbody>
          {shown.map((c) => (
            <tr key={c.file}>
              <th scope="row">{dateTime(c.madeAt)}</th>
              <td className="num">仕訳 {c.entryCount.toLocaleString()}件</td>
              <td className="num muted">{fmtSize(c.byteSize)}</td>
              <td className="num">
                <button
                  type="button"
                  className="btn-link"
                  aria-label={`${dateTime(c.madeAt)} の内容に戻す`}
                  onClick={() => void restore(c)}
                >
                  この時点に戻す
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="row between">
        <p className="small muted">
          日ごとに14日分、月ごとに12か月分を残し、古いものから入れ替えます。
        </p>
        {copies.length > SHOWN && (
          <button type="button" className="btn-link small" onClick={() => setAll(!all)}>
            {all ? '最近のものだけ見る' : `${copies.length}件すべてを見る`}
          </button>
        )}
      </div>
    </div>
  )
}

/** 控えの時点に戻す。戻す前の内容も控えてあるので、すぐに取り消せる。 */
function useRestore(): (copy: BookCopy) => Promise<void> {
  const { book, onBooksChanged, reloadYears } = useWorkspace()
  const put = async (file: string) => {
    const result = await api.restoreBackup(book.id, file)
    clearQueryCache()
    onBooksChanged(await api.books())
    await reloadYears()
    return result
  }
  return async ({ file, madeAt }) => {
    const when = dateTime(madeAt)
    const { ok } = await ask({
      title: `${when} の内容に戻しますか？`,
      body: (
        <div className="stack tight">
          <p>そのあとに入れた仕訳・領収書など・設定は、帳簿から無くなります。</p>
          <p className="sub">
            戻す前に、いまの内容も控えます。やはり違ったときは、その控えに戻せます。
          </p>
        </div>
      ),
      okLabel: '戻す',
      careful: true,
    })
    if (!ok) return
    await attempt(async () => {
      const { before } = await put(file)
      if (before === file) toast('いまの内容は、この控えと同じです')
      else
        toast(
          `${when} の内容に戻しました`,
          before
            ? {
                label: '元に戻す',
                onSelect: () => void attempt(() => put(before), '戻す前の内容にしました'),
              }
            : undefined,
        )
    })
  }
}
