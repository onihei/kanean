import { useState } from 'react'
import { api, type BookInfo } from '../api.js'
import { bookNoteText, useBookNotes } from '../lib/bookNotes.js'
import { Icon } from '../ui/Icon.js'
import { Field } from '../ui/layout.js'
import { attempt } from '../ui/overlay.js'
import { Welcome } from '../ui/Welcome.js'

/**
 * 帳簿（顧問先）の選択（web-app spec「帳簿選択画面」）。事務所モードの起点。
 *
 * **前回の帳簿を自動では開かない。** 黙って開くと、別の顧問先の帳簿に気づかず仕訳を打つ事故が
 * 起きる。前回の帳簿には印を付けるだけにして、1冊しかなくても必ず選んでから始める。
 */
export function BookPicker({
  books,
  lastOpenedId,
  onSelect,
  onCreated,
}: {
  /** アクティブな帳簿のみ。 */
  books: BookInfo[]
  lastOpenedId: string | null
  onSelect: (id: string) => void
  onCreated: (books: BookInfo[], created: BookInfo) => void
}) {
  const [name, setName] = useState('')
  const [adding, setAdding] = useState(false)
  const notes = useBookNotes(books)
  /** 入れただけで、まだ何も始めていない帳簿。預かる最初の事業者の名前を付けて、そのまま使う（空の帳簿を残さない）。 */
  const unused = books.length === 1 && notes[books[0].id]?.years.length === 0 ? books[0] : null
  const create = () =>
    attempt(async () => {
      const id = unused
        ? (await api.renameBook(unused.id, name.trim()), unused.id)
        : (await api.createBook(name.trim())).id
      const list = await api.books()
      onCreated(
        list,
        list.find((b) => b.id === id)!,
      )
    })
  // 帳簿が1冊だけのときは、始めているかどうかが分かってから出す（一覧が出てすぐ入れ替わらないように）。
  if (books.length === 1 && notes[books[0].id] === undefined) return null
  const form = (label: string, action: string) => (
    <form
      className="row"
      style={{ alignItems: 'flex-end' }}
      onSubmit={(e) => {
        e.preventDefault()
        void create()
      }}
    >
      <Field label={label} style={{ flex: 1 }}>
        <input
          autoFocus
          value={name}
          placeholder="例 青葉システムデザイン"
          onChange={(e) => setName(e.target.value)}
        />
      </Field>
      <button type="submit" className="btn btn-primary" disabled={!name.trim()}>
        {action}
      </button>
      {!unused && (
        <button type="button" className="btn" onClick={() => setAdding(false)}>
          キャンセル
        </button>
      )}
    </form>
  )
  if (unused) {
    return (
      <Welcome
        title="はじめに預かる事業者の帳簿を作ります"
        lead="事業者ごとに帳簿を分けます。ほかの事業者の帳簿は、あとから追加できます。"
      >
        {form('事業者の名前（屋号か氏名）', '作って開く')}
      </Welcome>
    )
  }

  return (
    <Welcome title="どの帳簿を開きますか？" lead="入力や取り込みは、開いた帳簿にだけ入ります。">
      {books.map((b) => (
        <button key={b.id} type="button" className="choice" onClick={() => onSelect(b.id)}>
          <Icon name="journal" size={22} />
          <span className="grow">
            <strong>{b.name}</strong>
            <span className="sub small">
              {notes[b.id] === undefined ? '\u00a0' : bookNoteText(notes[b.id])}
            </span>
          </span>
          {b.id === lastOpenedId && <span className="badge ok">前回開いた帳簿</span>}
          <Icon name="right" />
        </button>
      ))}
      {adding ? (
        form('新しい帳簿の名前', '作って開く')
      ) : (
        <button
          type="button"
          className="btn"
          style={{ alignSelf: 'flex-start' }}
          onClick={() => setAdding(true)}
        >
          <Icon name="plus" />
          帳簿を追加
        </button>
      )}
    </Welcome>
  )
}
