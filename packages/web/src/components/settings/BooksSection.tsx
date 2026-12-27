import { useState } from 'react'
import { api, ApiError, type AppMode, type BookInfo } from '../../api.js'
import { APP_MODE_CHOICES } from '../../lib/labels.js'
import { useQuery } from '../../lib/query.js'
import { useWorkspace } from '../../lib/workspace.js'
import { Icon } from '../../ui/Icon.js'
import { isPlainEnter } from '../../ui/inputs.js'
import { Callout, Loaded, Panel } from '../../ui/layout.js'
import { ask, attempt, Menu, toast, toastError } from '../../ui/overlay.js'
import { SavedName } from '../../ui/SavedField.js'
import { Section } from './layout.js'

/** 帳簿の一覧と、アプリの使い方（じぶんの帳簿・事務所）。帳簿は消せず、使わないものはアーカイブ（一覧から下げるだけ）にする。 */
export function BooksSection() {
  const query = useQuery('books', null, () => api.books(true), true)
  return (
    <Section
      title="帳簿"
      lead="帳簿ごとに、仕訳・取引先・領収書などをまるごと分けて持ちます。名前は、押すとその場で直せます。"
    >
      <Loaded query={query}>{(books) => <Books books={books} />}</Loaded>
      <Mode />
    </Section>
  )
}

function Books({ books }: { books: readonly BookInfo[] }) {
  const { mode, book: current, onBooksChanged } = useWorkspace()
  const [name, setName] = useState('')
  const office = mode === 'office'
  const active = books.filter((b) => b.archivedAt === null)
  const archived = books.filter((b) => b.archivedAt !== null)
  /** 変えたあと、開ける帳簿の一覧をアプリ全体に伝える。 */
  const change = async (work: () => Promise<unknown>, done?: string) =>
    (await attempt(work, done)) && attempt(async () => onBooksChanged(await api.books()))

  const create = async () => {
    if (
      name.trim() &&
      (await change(() => api.createBook(name.trim()), `「${name.trim()}」を作りました`))
    )
      setName('')
  }
  const archive = async (b: BookInfo) => {
    const { ok } = await ask({
      title: `「${b.name}」をアーカイブしますか？`,
      body:
        b.id === current.id
          ? 'いま開いている帳簿なので、アーカイブすると閉じます。データは残り、この画面からいつでも戻せます。'
          : '帳簿の一覧から外れます。データは残り、この画面からいつでも戻せます。',
      okLabel: 'アーカイブ',
    })
    if (ok) await change(() => api.archiveBook(b.id), `「${b.name}」をアーカイブしました`)
  }
  return (
    <>
      <Panel title="使っている帳簿" flush>
        <ul className="name-list">
          {active.map((b) => (
            <li key={b.id}>
              <SavedName
                value={b.name}
                label="帳簿の名前"
                onSave={async (to) => (
                  await api.renameBook(b.id, to),
                  onBooksChanged(await api.books())
                )}
              />
              {b.id === current.id && active.length > 1 && (
                <span className="badge ok">開いている帳簿</span>
              )}
              {active.length > 1 && (
                <Menu
                  button={<Icon name="more" />}
                  className="btn btn-icon btn-sm btn-ghost"
                  label={`${b.name}の操作`}
                  align="right"
                  items={[{ label: 'アーカイブする', onSelect: () => void archive(b) }]}
                />
              )}
            </li>
          ))}
        </ul>
        {office && (
          <div className="add-row">
            <input
              value={name}
              placeholder="新しい帳簿の名前"
              aria-label="新しい帳簿の名前"
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => {
                if (isPlainEnter(e)) void create()
              }}
            />
            <button
              type="button"
              className="btn"
              disabled={!name.trim()}
              onClick={() => void create()}
            >
              帳簿を追加
            </button>
          </div>
        )}
      </Panel>
      {archived.length > 0 && (
        <Panel
          title="アーカイブした帳簿"
          note={
            office
              ? undefined
              : 'もう一度使うには、下で「複数の事業者の帳簿を預かる」に切り替えます'
          }
          flush
        >
          <ul className="name-list">
            {archived.map((b) => (
              <li key={b.id}>
                <span className="grow muted">{b.name}</span>
                {office && (
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() =>
                      void change(() => api.unarchiveBook(b.id), `「${b.name}」を戻しました`)
                    }
                  >
                    戻す
                  </button>
                )}
              </li>
            ))}
          </ul>
        </Panel>
      )}
    </>
  )
}

function Mode() {
  const { mode, onModeChanged } = useWorkspace()
  const [blocked, setBlocked] = useState(false)
  const change = async (to: AppMode) => {
    setBlocked(false)
    try {
      onModeChanged(await api.setAppMode(to))
      toast('使い方を切り替えました')
    } catch (e) {
      if (e instanceof ApiError && e.code === 'books_not_single') setBlocked(true)
      else toastError(e)
    }
  }
  return (
    <Panel title="使い方" note="帳簿の中身や計算は変わりません">
      <div className="methods">
        {APP_MODE_CHOICES.map((c) => (
          <label key={c.mode}>
            <input
              type="radio"
              name="appMode"
              checked={c.mode === mode}
              onChange={() => void change(c.mode)}
            />
            <span>
              {c.action}
              <span className="small muted">{c.detail}</span>
            </span>
          </label>
        ))}
      </div>
      {blocked && (
        <Callout kind="warn">
          「自分の帳簿をつける」にするには、使う帳簿を1冊だけ残して、ほかをアーカイブしてください。
        </Callout>
      )}
    </Panel>
  )
}
