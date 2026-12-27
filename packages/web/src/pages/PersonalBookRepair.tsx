import { useState } from 'react'
import { api, type BookInfo } from '../api.js'
import { bookNoteText, useBookNotes } from '../lib/bookNotes.js'
import { dateTime } from '../lib/history.js'
import { Icon } from '../ui/Icon.js'
import { ask, toastError } from '../ui/overlay.js'
import { Welcome } from '../ui/Welcome.js'

/**
 * じぶんの帳簿モードなのに、使っている帳簿が2冊以上あるとき（app-mode spec）。
 * バックアップから戻したときなどに起こる。黙ってどれかを開くと、気づかないうちに
 * 別の帳簿へ書き込むことになるので、使う帳簿を選んでもらい、ほかはアーカイブする（消さない）。
 */
export function PersonalBookRepair({ books, onDone }: { books: BookInfo[]; onDone: () => void }) {
  const [busy, setBusy] = useState(false)
  const notes = useBookNotes(books)
  const keep = async (book: BookInfo) => {
    const others = books.filter((b) => b.id !== book.id)
    const { ok } = await ask({
      title: 'この帳簿を使いますか？',
      body: `${dateTime(book.createdAt)} に追加した「${book.name}」${notes[book.id] === undefined ? '' : `（${bookNoteText(notes[book.id])}）`}を開きます。${others.length === 1 ? 'もう1冊' : `ほかの${others.length}冊`}はアーカイブします。データは消えず、設定の「帳簿」から戻せます。`,
      okLabel: 'この帳簿を使う',
    })
    if (!ok) return
    setBusy(true)
    try {
      for (const b of others) await api.archiveBook(b.id)
      onDone()
    } catch (e) {
      toastError(e)
      setBusy(false)
    }
  }
  return (
    <Welcome
      title={`帳簿が${books.length}冊あります`}
      lead="自分の帳簿をつける使い方では、帳簿を1冊だけ使います。使う帳簿を選んでください。"
    >
      {books.map((b) => (
        <button
          key={b.id}
          type="button"
          className="choice"
          disabled={busy}
          onClick={() => void keep(b)}
        >
          <Icon name="journal" size={22} />
          <span className="grow">
            <strong>{b.name}</strong>
            <span className="sub small">
              {notes[b.id] !== undefined && `${bookNoteText(notes[b.id])}　`}
              {dateTime(b.createdAt)} に追加
            </span>
          </span>
          <Icon name="right" />
        </button>
      ))}
    </Welcome>
  )
}
