import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { FILING_PART_LABELS } from '@kanean/shared'
import {
  api,
  type FilingInstructionSheet,
  type FilingSheetGroup,
  type FilingSheetItem,
} from '../../api.js'
import {
  aiGuide,
  entryKey,
  groupProgress,
  isBlank,
  markEntered,
  sameText,
  sheetBlocks,
  sheetParts,
  unmarkEntered,
  type Entered,
  type GroupProgress,
  type SheetBlock,
} from '../../lib/filing.js'
import { useQuery } from '../../lib/query.js'
import { useStored } from '../../lib/stored.js'
import { useWorkspace } from '../../lib/workspace.js'
import { formatHash } from '../../nav/route.js'
import { Icon } from '../../ui/Icon.js'
import { Callout } from '../../ui/layout.js'
import { toastError } from '../../ui/overlay.js'

/** 国税庁の確定申告書等作成コーナー。 */
const CORNER_URL = 'https://www.keisan.nta.go.jp/'
/** 済んだ印を見せてから、次の画面を開くまで。 */
const SEEN = 400

/**
 * 作成コーナーに入れる値を、コーナーの画面の順に出す。押すと写せて、どこまで入れたかを覚えておく。
 * 入れた後に帳簿が変わったら、入れ直す欄を知らせる。
 */
export function CornerSheet({
  sheet,
  onDone,
}: {
  sheet: FilingInstructionSheet
  onDone: () => void
}) {
  const { book } = useWorkspace()
  const [entered, setEntered] = useStored<Entered>(`filing/${book.id}/${sheet.year}`, {})
  const progress = new Map(sheet.groups.map((g) => [g.id, groupProgress(entered, g)]))
  const nextOf = (from: number) =>
    sheet.groups.slice(from).find((g) => !progress.get(g.id)!.done)?.id ?? null
  const [open, setOpen] = useState<string | null>(() => nextOf(0))
  const list = useRef<HTMLDivElement>(null)

  /** いま済んだところの画面。印が付いたのを見せてから次へ移る。 */
  const [finished, setFinished] = useState<string | null>(null)
  const moving = useRef<number>(undefined)
  useEffect(() => () => clearTimeout(moving.current), [])

  // 開いていた画面が畳まれると下の画面が上へずれるので、描き直した直後に見る位置を合わせる。
  const settle = useRef<((list: HTMLElement) => void) | null>(null)
  useLayoutEffect(() => {
    if (list.current) settle.current?.(list.current)
    settle.current = null
  })

  /** 押した見出しが、指の下から動かないようにする。 */
  const toggle = (id: string, head: HTMLElement) => {
    const before = head.getBoundingClientRect().top
    settle.current = () => window.scrollBy(0, head.getBoundingClientRect().top - before)
    stay()
    setOpen(open === id ? null : id)
  }
  /** 次の画面へ移るのをやめる（待つあいだに、ほかの画面を開いたとき）。 */
  const stay = () => {
    clearTimeout(moving.current)
    setFinished(null)
  }
  const show = (id: string | null) => {
    // 済んだ行が上に1行残る位置で止める。どこから来たのかが分かる。
    settle.current = (el) => {
      const head = el.querySelector('[aria-expanded="true"]')
      if (head)
        window.scrollTo({
          top: window.scrollY + head.getBoundingClientRect().top - 64,
          behavior: 'smooth',
        })
    }
    setOpen(id)
  }
  /** 済んだら次の画面へ。送信まで進んだところでは、次を開かずに記録の案内を見せる。 */
  const finish = (group: FilingSheetGroup) => {
    setEntered(markEntered(entered, group))
    setFinished(group.id)
    const others = sheet.groups.filter((g) => g.id !== group.id && !progress.get(g.id)!.done)
    const move = () => {
      setFinished(null)
      if (group.part !== 'statement' && !others.some((g) => g.part === group.part)) {
        settle.current = (el) =>
          void el.querySelector(`[data-sent="${group.part}"]`)?.scrollIntoView({ block: 'center' })
        setOpen(null)
        return
      }
      const after = sheet.groups.slice(sheet.groups.indexOf(group) + 1)
      show((others.find((g) => after.includes(g)) ?? others[0])?.id ?? null)
    }
    moving.current = window.setTimeout(move, SEEN)
  }
  const copy = async (group: FilingSheetGroup, item: FilingSheetItem) => {
    try {
      await navigator.clipboard.writeText(item.value)
      setEntered({ ...entered, [entryKey(group, item)]: item.value })
    } catch {
      toastError('クリップボードに写せませんでした')
    }
  }

  const row = (group: FilingSheetGroup, title: string) => {
    const p = progress.get(group.id)!
    const isOpen = open === group.id
    return (
      <li key={group.id}>
        <GroupHead
          title={title}
          progress={p}
          open={isOpen}
          onToggle={(head) => toggle(group.id, head)}
        />
        {isOpen && (
          <div className="corner-body">
            {group.guide && <p className="corner-how">{group.guide}</p>}
            <Changes progress={p} />
            <Blocks group={group} entered={entered} onCopy={(item) => void copy(group, item)} />
            {finished === group.id ? (
              <div className="corner-foot ok-text" role="status">
                <Icon name="ok" size={18} />
                <b>済みました</b>
              </div>
            ) : (
              <div className="corner-foot">
                <button
                  type="button"
                  className={p.done ? 'btn' : 'btn btn-primary'}
                  onClick={() => finish(group)}
                >
                  <Icon name="check" />
                  {p.changed.length > 0 ? '入れ直した' : 'この画面は済んだ'}
                </button>
                {Object.keys(entered).some((key) => key.startsWith(`${group.id}/`)) && (
                  <button
                    type="button"
                    className="btn-link quiet muted small"
                    onClick={() => setEntered(unmarkEntered(entered, group))}
                  >
                    まだの状態に戻す
                  </button>
                )}
              </div>
            )}
          </div>
        )}
      </li>
    )
  }

  const stale = sheet.groups.filter((g) => progress.get(g.id)!.changed.length > 0)
  return (
    <>
      <Guide sheet={sheet} />
      {stale.length > 0 && (
        <Callout
          kind="warn"
          actions={
            <button type="button" className="btn btn-sm" onClick={() => show(stale[0].id)}>
              入れ直す画面を開く
            </button>
          }
        >
          入れた後に帳簿が変わりました。{stale.length}
          つの画面で、コーナーに入れた値が古くなっています。
        </Callout>
      )}
      <ul className="corner-legend">
        <li>
          <span className="corner-value">12,345</span>
          押すと写せる。コーナーの欄に貼り付ける
        </li>
        <li>
          <Pick>定額法</Pick>
          コーナーの選択肢から選ぶ
        </li>
        <li>
          <span className="corner-value auto">12,345</span>
          コーナーが計算する。同じか見比べる
        </li>
      </ul>
      <div className="corner" ref={list}>
        {sheetParts(sheet.groups).map(({ part, groups, screens }) => {
          const done = groups.filter((g) => progress.get(g.id)!.done).length
          return (
            <section key={part}>
              <h2>
                {FILING_PART_LABELS[part]}
                <span className="muted small">
                  {done === groups.length
                    ? 'すべて済み'
                    : `${groups.length}画面${done > 0 ? `のうち${done}つ済み` : ''}`}
                </span>
              </h2>
              <ol className="corner-list">
                {screens.map(({ name, groups: same }) =>
                  same.length === 1 ? (
                    row(same[0], same[0].subject ? `${name} — ${same[0].subject}` : name)
                  ) : (
                    <li key={same[0].id} className="corner-repeat">
                      <p>{name}</p>
                      <ol>{same.map((g) => row(g, g.subject ?? name))}</ol>
                    </li>
                  ),
                )}
              </ol>
              {part !== 'statement' && done === groups.length && (
                <div data-sent={part}>
                  <Callout
                    kind="ok"
                    actions={
                      <button type="button" className="btn btn-primary" onClick={onDone}>
                        提出を記録する
                      </button>
                    }
                  >
                    {FILING_PART_LABELS[part]}
                    の画面をすべて入れ終えました。送信したら、受付番号を記録しておきましょう。
                  </Callout>
                </div>
              )}
            </section>
          )
        })}
      </div>
      <p className="note">{sheet.disclaimer}</p>
    </>
  )
}

function Guide({ sheet }: { sheet: FilingInstructionSheet }) {
  const link = useQuery('mcpLink', null, () => api.mcpLink().catch(() => null), true)
  const guide = aiGuide(link.data ?? null)
  return (
    <div className="corner-guide">
      <div>
        <h3>自分で入れる</h3>
        <p>国税庁の「確定申告書等作成コーナー」を横に開き、下の画面を上から順に入れます。</p>
        <a className="btn btn-sm" href={CORNER_URL} target="_blank" rel="noreferrer">
          作成コーナーを開く
          <Icon name="external" />
        </a>
      </div>
      <div>
        <h3>AI に任せる</h3>
        <p>{guide.text}</p>
        {guide.kind === 'setup' && (
          <a className="btn btn-sm" href={formatHash({ tab: 'settings', settingsSection: 'ai' })}>
            連携の設定
          </a>
        )}
      </div>
      <OwnAnswers sheet={sheet} />
    </div>
  )
}

/** 帳簿に無いので、本人が答える欄。始める前に、要る書類をそろえられるようにする。 */
function OwnAnswers({ sheet }: { sheet: FilingInstructionSheet }) {
  const parts = sheetParts(sheet.groups)
    .map(({ part, groups }) => ({
      part,
      items: groups.flatMap((g) =>
        g.items
          .filter((i) => i.kind === 'ask')
          .map((item, at) => ({
            key: entryKey(g, item),
            item,
            screen: at === 0 ? g.screen : null,
          })),
      ),
    }))
    .filter((p) => p.items.length > 0)
  const count = parts.reduce((sum, p) => sum + p.items.length, 0)
  if (count === 0) return null
  return (
    <details>
      <summary>
        帳簿に無く、自分で答える欄が{count}
        あります。始める前に見ておくと、途中で書類を探さずに済みます
      </summary>
      {parts.map(({ part, items }) => (
        <div key={part}>
          <h4>{FILING_PART_LABELS[part]}</h4>
          <ul>
            {items.map(({ key, item, screen }) => (
              <li key={key}>
                <span className="muted">{screen}</span>
                {item.field}
                {item.note && <span className="muted small">{item.note}</span>}
              </li>
            ))}
          </ul>
        </div>
      ))}
    </details>
  )
}

function GroupHead({
  title,
  progress: { done, copied, total, changed },
  open,
  onToggle,
}: {
  title: string
  progress: GroupProgress
  open: boolean
  onToggle: (head: HTMLElement) => void
}) {
  return (
    <button
      type="button"
      className="corner-head"
      aria-expanded={open}
      onClick={(e) => onToggle(e.currentTarget)}
    >
      <span className={changed.length > 0 ? 'warn-text' : done ? 'ok-text' : 'muted'}>
        <Icon name={changed.length > 0 ? 'warn' : done ? 'ok' : 'circle'} size={18} />
      </span>
      <span className="grow">{title}</span>
      <span className="muted small">
        {changed.length > 0
          ? `入れた後に${changed.length}か所変わりました`
          : done
            ? '済み'
            : copied > 0
              ? `${copied} / ${total}`
              : ''}
      </span>
      <Icon name={open ? 'up' : 'down'} />
    </button>
  )
}

/** 入れた後に帳簿が変わった欄。 */
function Changes({ progress: { changed } }: { progress: GroupProgress }) {
  if (changed.length === 0) return null
  return (
    <Callout kind="warn">
      <b>入れた後に、帳簿が変わりました。コーナーの値を入れ直してください。</b>
      <ul className="corner-changes">
        {changed.map((c) => (
          <li key={c.field}>
            {c.field}
            {'　'}
            {plain(c.before)} →{' '}
            {c.now === null ? '空欄に戻す' : c.now === '' ? '自分で入力' : plain(c.now)}
          </li>
        ))}
      </ul>
    </Callout>
  )
}

/** 数字だけの値は、桁を区切って見せる（写すのは区切りのない値）。 */
const plain = (value: string): string =>
  /^-?\d+$/.test(value) && value.length < 12 ? Number(value).toLocaleString() : value
const shown = (item: FilingSheetItem): string =>
  item.amount === null ? item.value : item.amount.toLocaleString()

function Blocks({
  group,
  entered,
  onCopy,
}: {
  group: FilingSheetGroup
  entered: Entered
  onCopy: (item: FilingSheetItem) => void
}) {
  const cell = (item: FilingSheetItem) => (
    <Value
      item={item}
      done={entered[entryKey(group, item)] === item.value}
      onCopy={() => onCopy(item)}
    />
  )
  const blocks = sheetBlocks(group.items)
  if (blocks.length === 0)
    return <p className="muted">入れる金額はありません。どの欄も空欄のまま進みます。</p>
  return (
    <>
      {blocks.map((b) =>
        b.kind === 'table' ? (
          <SheetTable key={b.name} block={b} cell={cell} />
        ) : (
          <SheetFields key={b.items[0].field} items={b.items} cell={cell} />
        ),
      )}
      {group.items.some(isBlank) && (
        <p className="muted small">0円の欄は、空欄のままで構いません。</p>
      )}
    </>
  )
}

type CellOf = (item: FilingSheetItem) => React.ReactNode

function SheetFields({ items, cell }: { items: FilingSheetItem[]; cell: CellOf }) {
  // 金額がほとんどの画面だけ、桁をそろえる。名前や選択肢の多い画面では、値が左右に散って読みにくい。
  const figures = items.filter((i) => i.amount !== null).length * 3 >= items.length * 2
  return (
    <table className="corner-fields">
      <tbody>
        {items.map((item) => (
          <tr key={item.field}>
            <th>{item.field}</th>
            <td className={figures && item.amount !== null ? 'num' : undefined}>{cell(item)}</td>
            <td className="muted small">{item.note}</td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

function SheetTable({
  block: { name, columns, rows },
  cell,
}: {
  block: Extract<SheetBlock, { kind: 'table' }>
  cell: CellOf
}) {
  // 行の名前そのものを入れる列（売上先名など）があれば、行の見出しを重ねて出さない。
  const named = columns.some((_, i) =>
    rows.every((r) => r.cells[i] && sameText(r.cells[i].value, r.name)),
  )
  const numeric = (i: number) => rows.some((r) => r.cells[i] != null && r.cells[i].amount !== null)
  const notes = [...new Set(rows.flatMap((r) => r.cells.flatMap((c) => c?.note ?? [])))]
  return (
    <div className="corner-table">
      <table className={named ? undefined : 'with-names'}>
        <thead>
          <tr>
            {!named && <th>{name}</th>}
            {columns.map((c, i) => (
              <th key={c} className={numeric(i) ? 'num' : undefined}>
                {c}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.name}>
              {!named && <th>{r.name}</th>}
              {r.cells.map((item, i) => (
                <td key={columns[i]} className={numeric(i) ? 'num' : undefined}>
                  {item && cell(item)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {notes.map((note) => (
        <p key={note} className="muted small">
          {note}
        </p>
      ))}
    </div>
  )
}

/** 選択肢から選ぶ値。写しても貼り付けられないので、押せる欄の形にしない。 */
const Pick = ({ children }: { children: React.ReactNode }) => (
  <span className="corner-pick">
    <b>{children}</b> を選ぶ
  </span>
)

/** 1つの欄の値。入れる値は押すと写せる。 */
function Value({
  item,
  done,
  onCopy,
}: {
  item: FilingSheetItem
  done: boolean
  onCopy: () => void
}) {
  if (isBlank(item)) return <span className="muted">−</span>
  if (item.kind === 'ask') return <span className="muted">自分で入力</span>
  if (item.kind === 'select') return <Pick>{item.value}</Pick>
  if (item.kind === 'verify') return <span className="corner-value auto">{shown(item)}</span>
  return (
    <button
      type="button"
      className={done ? 'corner-value done' : 'corner-value'}
      title={`${item.field} を写す`}
      onClick={onCopy}
    >
      {shown(item)}
      {done && <Icon name="check" size={9} />}
    </button>
  )
}
