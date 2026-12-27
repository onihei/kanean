import type { BookCopy } from '@kanean/shared'
import { api, type BookInfo } from '../api.js'
import { CopyList } from '../components/settings/Backups.js'
import { dateTime } from '../lib/history.js'
import { useQuery } from '../lib/query.js'
import { Panel } from '../ui/layout.js'
import { ask, attempt } from '../ui/overlay.js'
import { Welcome } from '../ui/Welcome.js'

/** 帳簿を開けないとき。帳簿のファイルが壊れていても、控えがあれば、ここから戻せる。 */
export function BrokenBook({
  book,
  reason,
  onRestored,
}: {
  book: BookInfo
  reason: string
  onRestored: () => Promise<void>
}) {
  const copies =
    useQuery('backups', { book: book.id }, () => api.backups(book.id), true).data?.copies ?? []
  const restore = async ({ file, madeAt }: BookCopy) => {
    const { ok } = await ask({
      title: `${dateTime(madeAt)} の控えに戻しますか？`,
      body: '開けなくなったファイルも、消さずに残しておきます。',
      okLabel: '戻す',
    })
    if (ok)
      await attempt(
        () => api.restoreBackup(book.id, file).then(onRestored),
        `${dateTime(madeAt)} の内容に戻しました`,
      )
  }
  return (
    <Welcome title={`「${book.name}」を開けません`} lead={reason}>
      {copies.length > 0 && (
        <Panel title="開き直しても同じなら、控えに戻せます" flush>
          <CopyList copies={copies} restore={restore} />
        </Panel>
      )}
    </Welcome>
  )
}
