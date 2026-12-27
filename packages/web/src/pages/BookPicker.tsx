import { useState } from 'react'
import { api, type BookInfo } from '../api.js'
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
  const create = () =>
    attempt(async () => {
      const created = await api.createBook(name.trim())
      onCreated(await api.books(), created)
    })

  return (
    <Welcome
      title="どの帳簿を開きますか？"
      lead="開いた帳簿だけが、このあとのすべての操作の対象になります。"
    >
      {books.map((b) => (
        <button key={b.id} type="button" className="choice" onClick={() => onSelect(b.id)}>
          <Icon name="journal" size={22} />
          <strong className="grow">{b.name}</strong>
          {b.id === lastOpenedId && <span className="badge ok">前回開いた帳簿</span>}
          <Icon name="right" />
        </button>
      ))}
      {adding ? (
        <form
          className="row"
          style={{ alignItems: 'flex-end' }}
          onSubmit={(e) => {
            e.preventDefault()
            void create()
          }}
        >
          <Field label="新しい帳簿の名前" style={{ flex: 1 }}>
            <input
              autoFocus
              value={name}
              placeholder="例 青葉システムデザイン"
              onChange={(e) => setName(e.target.value)}
            />
          </Field>
          <button type="submit" className="btn btn-primary" disabled={!name.trim()}>
            作成して開く
          </button>
          <button type="button" className="btn" onClick={() => setAdding(false)}>
            やめる
          </button>
        </form>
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
