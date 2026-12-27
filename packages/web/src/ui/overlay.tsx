import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react'
import { createPortal } from 'react-dom'
import { store } from '../lib/store.js'
import { AGAIN_WITHIN } from './clicks.js'
import { Icon, type IconName } from './Icon.js'
import { Field } from './layout.js'
import { submitNow } from './submit.js'

/** 重ねて出すもの（ダイアログ・右の詳細・メニュー・確認・通知）。どれも最前面の層に出し、枠で切れないようにする。 */

/** 開いているダイアログ。あとのものほど手前。 */
const opened = store<readonly HTMLDialogElement[]>([])
/** 最後に閉じたダイアログと、その時刻。 */
let lastClosed: { dialog: HTMLDialogElement | null; at: number } | null = null

/** ダイアログ。Esc と背景のクリックで閉じ、⌘Enter で form を送る。form に打った内容があれば、捨ててよいか先に確かめる。 */
export function Dialog({
  title,
  variant = 'modal',
  onClose,
  foot,
  children,
}: {
  title: ReactNode
  /** drawer は右端から出す。一覧を見たまま中身を確かめるときに使う。 */
  variant?: 'modal' | 'modal wide' | 'drawer'
  onClose: () => void
  foot?: ReactNode
  children: ReactNode
}) {
  const ref = useRef<HTMLDialogElement>(null)
  /** 焦点を置く欄が、読み込みを待ってあとから現れたら、そこへ移す。 */
  const placed = useRef(false)
  useEffect(() => {
    const field = placed.current
      ? null
      : ref.current?.querySelector<HTMLElement>('[data-autofocus]')
    if (!field) return
    placed.current = true
    if (document.activeElement === ref.current || document.activeElement === document.body)
      field.focus()
  })
  /** 保存していない入力があるか。欄を離れたときに保存する画面は form を使わないので、数えない。 */
  const typed = useRef(false)
  const leave = async () => {
    if (
      typed.current &&
      ref.current?.querySelector('form') &&
      !(
        await ask({
          title: '入力した内容を捨てますか？',
          okLabel: '捨てて閉じる',
          cancelLabel: '入力に戻る',
          danger: true,
        })
      ).ok
    )
      return
    onClose()
  }
  const openedAt = useRef(0)
  // 閉じるのは要素が外れる前に（外れたあとでは、開く前にいた欄へ焦点が戻らない）。
  useLayoutEffect(() => {
    const dialog = ref.current!
    openedAt.current = performance.now()
    // 前のダイアログと入れ替わりに出すとき（CSV を選んで、読み方の確認へ進むなど）は、浮かび上がる動きを付けない。いったん消えたように見える。
    if (lastClosed && lastClosed.dialog !== dialog && performance.now() - lastClosed.at < 50)
      dialog.setAttribute('data-in-place', '')
    dialog.showModal()
    opened.set([...opened.get(), dialog])
    // 焦点は data-autofocus を付けた欄へ。無ければ枠自身に置く（先頭のボタンが選ばれて見えないように）。
    ;(dialog.querySelector<HTMLElement>('[data-autofocus]') ?? dialog).focus()
    return () => {
      dialog.close()
      opened.set(opened.get().filter((d) => d !== dialog))
      lastClosed = { dialog, at: performance.now() }
    }
  }, [])
  return (
    <dialog
      ref={ref}
      tabIndex={-1}
      className={variant}
      onInput={(e) => {
        const field = e.target as HTMLElement
        if (field.closest('dialog') === e.currentTarget && field.closest('form'))
          typed.current = true
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !e.defaultPrevented) {
          const form =
            (e.target as HTMLElement).closest('form') ?? e.currentTarget.querySelector('form')
          e.preventDefault()
          e.stopPropagation()
          if (form && !e.repeat) submitNow(form)
          return
        }
        if (e.key !== 'Escape' || e.nativeEvent.isComposing) return
        // 続けて押された Esc は、ブラウザが問い合わせずに閉じてしまうので、既定の動きに任せない。
        e.preventDefault()
        e.stopPropagation()
        void leave()
      }}
      onCancel={(e) => {
        if (e.target !== e.currentTarget) return // ファイルを選ぶ窓のキャンセルも、ここまで伝わってくる
        e.preventDefault()
        void leave()
      }}
      onClose={() => {
        if (ref.current?.open) return
        ref.current?.showModal()
        void leave()
      }}
      onMouseDown={(e) => {
        if (e.target !== e.currentTarget) return
        e.preventDefault() // 焦点を背景へ移さない（問い合わせのボタンに置いたままにする）
        // 開くボタンの二度押しの2回目は、開いた窓の背景に当たる。それでは閉じない。
        if (e.detail > 1 || performance.now() - openedAt.current < AGAIN_WITHIN) return
        void leave()
      }}
    >
      <div className="modal-head">
        <h2>{title}</h2>
        <button
          type="button"
          className="btn btn-icon btn-ghost"
          aria-label="閉じる"
          onClick={() => void leave()}
        >
          <Icon name="x" />
        </button>
      </div>
      <div className="modal-body">{children}</div>
      {foot && <div className="modal-foot">{foot}</div>}
    </dialog>
  )
}

/** 入力欄の下（入りきらなければ上）に、最前面の層で候補などを出す。返した ref を popover="manual" の要素に付ける。 */
export function useAnchored(
  anchor: RefObject<HTMLElement | null>,
  open: boolean,
): RefObject<HTMLDivElement | null> {
  const ref = useRef<HTMLDivElement>(null)
  const place = useCallback(() => {
    const el = ref.current
    const a = anchor.current?.getBoundingClientRect()
    if (!el || !a) return
    const height = el.offsetHeight
    const below = window.innerHeight - a.bottom - 8
    const top = below < height && a.top > below ? a.top - height - 4 : a.bottom + 4
    el.style.minWidth = `${a.width}px`
    el.style.top = `${Math.max(4, top)}px`
    el.style.left = `${Math.max(4, Math.min(a.left, window.innerWidth - el.offsetWidth - 8))}px`
  }, [anchor])
  useLayoutEffect(() => {
    if (!open) return
    ref.current?.showPopover()
    window.addEventListener('scroll', place, true)
    window.addEventListener('resize', place)
    return () => {
      window.removeEventListener('scroll', place, true)
      window.removeEventListener('resize', place)
    }
  }, [open, place])
  // 候補の数で高さが変わるので、描くたびに置き直す。
  useLayoutEffect(() => {
    if (open) place()
  })
  return ref
}

export interface MenuItem {
  label: ReactNode
  icon?: IconName
  onSelect: () => void
  danger?: boolean
  disabled?: boolean
  active?: boolean
  /** 直前に区切り線を引く。 */
  separated?: boolean
}

/** ボタンから開くメニュー。 */
export function Menu({
  button,
  className = 'btn',
  label,
  items,
  align = 'left',
}: {
  button: ReactNode
  className?: string
  label?: string
  items: readonly MenuItem[]
  align?: 'left' | 'right'
}) {
  const id = useId()
  const anchor = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  const move = (step: number) => {
    const all = [
      ...(menu.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? []),
    ]
    const at = all.indexOf(document.activeElement as HTMLButtonElement)
    all[(at + step + all.length) % all.length]?.focus()
  }
  return (
    <>
      <button
        ref={anchor}
        type="button"
        className={className}
        popoverTarget={id}
        aria-label={label}
        aria-haspopup="menu"
      >
        {button}
      </button>
      <div
        ref={menu}
        id={id}
        popover="auto"
        role="menu"
        className="menu"
        onBeforeToggle={(e) => {
          const a = anchor.current?.getBoundingClientRect()
          if (e.newState !== 'open' || !a) return
          const s = e.currentTarget.style
          s.minWidth = `${a.width}px`
          // 下に余りが無ければ上へ開く（一覧の最後の行・サイドバーの下端）
          const up = window.innerHeight - a.bottom < items.length * 34 + 24
          s.top = up ? 'auto' : `${a.bottom + 4}px`
          s.bottom = up ? `${window.innerHeight - a.top + 4}px` : 'auto'
          s.left = align === 'left' ? `${a.left}px` : 'auto'
          s.right =
            align === 'left' ? 'auto' : `${document.documentElement.clientWidth - a.right}px`
        }}
        onToggle={(e) => {
          if (e.newState === 'open') move(1)
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            // メニューだけを閉じる。外のダイアログまで伝わると、一緒に閉じてしまう。
            e.preventDefault()
            e.stopPropagation()
            menu.current?.hidePopover()
            anchor.current?.focus()
            return
          }
          if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
          e.preventDefault()
          move(e.key === 'ArrowDown' ? 1 : -1)
        }}
      >
        {items.map((item, i) => (
          <div key={i}>
            {item.separated && <hr />}
            <button
              type="button"
              role="menuitem"
              className={`menu-item${item.danger ? ' danger' : ''}${item.active ? ' active' : ''}`}
              disabled={item.disabled}
              onClick={() => {
                menu.current?.hidePopover()
                item.onSelect()
              }}
            >
              {item.icon && <Icon name={item.icon} />}
              {item.label}
            </button>
          </div>
        ))}
      </div>
    </>
  )
}

// --- 確認 ---------------------------------------------------------------------

interface AskOptions {
  title: string
  body?: ReactNode
  okLabel: string
  cancelLabel?: string
  /** 取り消しにくい操作。最初の焦点をキャンセルに置き、ボタンを赤くする。 */
  danger?: boolean
  /** 進める前に読んでほしいことがある。最初の焦点をキャンセルに置く。 */
  careful?: boolean
  /** 理由などを一緒に書いてもらう欄の名前。 */
  noteLabel?: string
}
interface AskResult {
  ok: boolean
  note: string | null
}
const asking = store<(AskOptions & { resolve: (r: AskResult) => void }) | null>(null)

/** 確認してから進める操作に使う。`if (!(await ask({...})).ok) return` */
export function ask(options: AskOptions): Promise<AskResult> {
  return new Promise((resolve) => {
    asking.set({
      ...options,
      resolve: (r) => {
        asking.set(null)
        resolve(r)
      },
    })
  })
}

function AskDialog({
  title,
  body,
  okLabel,
  cancelLabel = 'キャンセル',
  danger,
  careful,
  noteLabel,
  resolve,
}: NonNullable<ReturnType<typeof asking.get>>) {
  const [note, setNote] = useState('')
  const cancel = useRef<HTMLButtonElement>(null)
  const ok = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    ;(danger || careful ? cancel : ok).current?.focus()
  }, [danger, careful])
  return (
    <Dialog
      title={title}
      onClose={() => resolve({ ok: false, note: null })}
      foot={
        <>
          <button
            ref={cancel}
            type="button"
            className="btn"
            onClick={() => resolve({ ok: false, note: null })}
          >
            {cancelLabel}
          </button>
          <button
            ref={ok}
            type="button"
            className={danger ? 'btn btn-danger' : 'btn btn-primary'}
            onClick={() => resolve({ ok: true, note: note.trim() || null })}
          >
            {okLabel}
          </button>
        </>
      }
    >
      {(body || noteLabel) && (
        <div className="stack">
          {body && <div>{body}</div>}
          {noteLabel && (
            <Field label={noteLabel}>
              <input value={note} onChange={(e) => setNote(e.target.value)} />
            </Field>
          )}
        </div>
      )}
    </Dialog>
  )
}

// --- 通知 ---------------------------------------------------------------------

interface Toast {
  id: number
  kind: 'ok' | 'error'
  text: string
  key?: string
  action?: ToastAction
}
export interface ToastAction {
  label: string
  onSelect: () => void
}
interface ToastOptions extends Partial<ToastAction> {
  /** 同じ仕事の知らせに付ける名前。続けて出すとき、積み重ねずに前のものと差し替える。 */
  key?: string
}
const toasts = store<readonly Toast[]>([])
let nextToastId = 1

const dismiss = (id: number): void => toasts.set(toasts.get().filter((t) => t.id !== id))

/** 終わったことを知らせる。元に戻すなど、続けてできることを1つ添えられる。やり直して済んだなら、前の失敗の知らせは消す。 */
export function toast(text: string, { key, label, onSelect }: ToastOptions = {}): void {
  const id = nextToastId++
  const others = toasts
    .get()
    .filter((t) => t.kind === 'ok' && (key ? t.key !== key : t.text !== text || t.action))
  const action = label && onSelect ? { label, onSelect } : undefined
  toasts.set([...others.slice(-2), { id, kind: 'ok', text, key, action }])
  setTimeout(() => dismiss(id), action ? 8000 : 4000)
}

/** 元に戻すなどの続きができる知らせを消す。帳簿や年度を替えたあとに押すと、替えた先を書き換えてしまう。 */
export const dropToastActions = (): void => toasts.set(toasts.get().filter((t) => !t.action))

/** 失敗を知らせる。読む前に消えないよう、閉じるまで残す。 */
export function toastError(e: unknown): void {
  const text = e instanceof Error ? e.message : String(e)
  toasts.set([
    ...toasts
      .get()
      .filter((t) => t.text !== text)
      .slice(-2),
    { id: nextToastId++, kind: 'error', text },
  ])
}

/** 書き込みを実行し、成否を知らせる。成功したら true。 */
export async function attempt(work: () => Promise<unknown>, done?: string): Promise<boolean> {
  try {
    await work()
    if (done) toast(done)
    return true
  } catch (e) {
    toastError(e)
    return false
  }
}

/** 確認と通知の置き場。App の一番外に1つだけ置く。 */
export function OverlayHost() {
  const request = asking.use()
  const list = toasts.use()
  // ダイアログを開いているあいだは、その外にある物は押せず、読み上げもされない。知らせも、いちばん手前のダイアログの中に置く。
  const dialog = opened.use().at(-1)
  const box = useRef<HTMLDivElement>(null)
  // 知らせが増えるたびに、最前面へ出し直す。
  useLayoutEffect(() => {
    const el = box.current
    if (!el?.isConnected) return // ダイアログが閉じるのと同時に出た知らせは、このあと外側に置き直される
    if (el.matches(':popover-open')) el.hidePopover()
    el.showPopover()
  }, [list, dialog])
  const close = (id: number) => {
    dialog?.focus() // 押したボタンは消えるので、焦点をダイアログに残す
    dismiss(id)
  }
  const notices = list.length > 0 && (
    <div ref={box} className="toasts" popover="manual">
      {list.map((t) => (
        <div
          key={t.id}
          className={`toast ${t.kind}`}
          role={t.kind === 'error' ? 'alert' : 'status'}
        >
          <Icon name={t.kind === 'error' ? 'warn' : 'ok'} />
          <span>{t.text}</span>
          {t.action && (
            <button
              type="button"
              className="strong"
              onClick={() => {
                close(t.id)
                t.action?.onSelect()
              }}
            >
              {t.action.label}
            </button>
          )}
          <button type="button" aria-label="閉じる" onClick={() => close(t.id)}>
            <Icon name="x" />
          </button>
        </div>
      ))}
    </div>
  )
  return (
    <>
      {request && <AskDialog key={request.title} {...request} />}
      {dialog ? createPortal(notices, dialog) : notices}
    </>
  )
}
