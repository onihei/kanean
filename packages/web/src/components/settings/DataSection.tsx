import { useState } from 'react'
import { api, bookQuery } from '../../api.js'
import { BookDrop } from '../BookDrop.js'
import { useWorkspace } from '../../lib/workspace.js'
import { Icon } from '../../ui/Icon.js'
import { Callout, Panel } from '../../ui/layout.js'
import { ask, toast, toastError } from '../../ui/overlay.js'
import { BackupPanel } from './Backups.js'
import { JournalImportPanel } from './JournalImports.js'
import { Section } from './layout.js'

/** 帳簿の控え・書き出し・取り込みと、取込サービスのログイン状態の消去。 */
export function DataSection() {
  const { book } = useWorkspace()
  return (
    <Section
      title="データの保管"
      lead="仕訳も、添付した領収書なども、すべてこのパソコンの中に保存しています。"
    >
      <BackupPanel />
      <Panel title="書き出す">
        <div className="row between">
          <p className="sub">
            「{book.name}」の仕訳や設定と、添付した領収書などを、1つの zip
            ファイルにします。別のパソコンへ移すときに使います。
          </p>
          {/* 大きくなるので、画面のメモリに載せずにそのまま保存させる */}
          <a className="btn" href={`/api/export${bookQuery()}`} download>
            <Icon name="download" />
            この帳簿を書き出す
          </a>
        </div>
      </Panel>
      <ImportPanel />
      <JournalImportPanel />
      <LoginsPanel />
    </Section>
  )
}

/** 書き出した zip から、帳簿を戻したり、ほかのパソコンから移したりする。 */
function ImportPanel() {
  const { mode, onBooksChanged, reloadYears } = useWorkspace()
  const [done, setDone] = useState('')
  return (
    <Panel title="書き出した帳簿を取り込む">
      <div className="stack">
        <p className="sub">
          「この帳簿を書き出す」で作った zip
          から、帳簿をその時の内容に戻したり、別のパソコンの帳簿を移したりできます。
        </p>
        <BookDrop
          mode={mode}
          onImported={async (r) => {
            const replaced = r.preImportDir !== null
            // 置き換える前の内容は、控えてある。控えられなかったときは、よけておいた場所を伝える。
            const { failure } = replaced ? await api.backups(r.bookId) : { failure: null }
            setDone(
              replaced
                ? `「${r.bookName}」を、書き出した時の内容に戻しました。戻す前の内容は、${failure ? `${r.preImportDir} に残してあります` : '上の控えの一覧から戻せます'}。`
                : `「${r.bookName}」を取り込みました${r.attachmentCount > 0 ? `（添付ファイル${r.attachmentCount.toLocaleString()}件）` : ''}。`,
            )
            onBooksChanged(await api.books())
            await reloadYears()
          }}
        />
        {done && <Callout kind="ok">{done}</Callout>}
      </div>
    </Panel>
  )
}

/** 明細を取りに行くために残しているログイン状態。パスワードに準じる秘密なので、いつでも消せるようにする。 */
function LoginsPanel() {
  const [unavailable, setUnavailable] = useState(false)
  const forget = async () => {
    const { ok } = await ask({
      title: 'ログイン状態を消しますか？',
      body: '次に明細を取り込むとき、銀行・カード・通販サイトへのログインがもう一度必要になります。帳簿のデータは消えません。',
      okLabel: '消す',
      danger: true,
    })
    if (!ok) return
    try {
      await api.forgetAcquisitionLogins()
      toast('ログイン状態を消しました')
    } catch (e) {
      // ブラウザで開いているときは、この操作自体が無い
      if (String(e).includes('404')) setUnavailable(true)
      else toastError(e)
    }
  }
  return (
    <Panel title="取込サービスのログイン">
      <div className="row between">
        <p className="sub">
          明細を取り込むために、銀行・カード・通販サイトにログインした状態を残しています。パスワードは保存していません。書き出した
          zip にも入りません。
        </p>
        <button type="button" className="btn" onClick={() => void forget()}>
          ログイン状態を消す
        </button>
      </div>
      {unavailable && <Callout kind="warn">この操作は Kanean アプリから行ってください。</Callout>}
    </Panel>
  )
}
