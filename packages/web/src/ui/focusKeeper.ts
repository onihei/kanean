import { useEffect } from 'react'

const FOCUSABLE =
  'a[href], button:not(:disabled), input:not(:disabled, [type="hidden"], [tabindex="-1"]), select:not(:disabled), textarea:not(:disabled)'
const firstIn = (el: Element | null | undefined): HTMLElement | null =>
  el?.matches(FOCUSABLE) ? (el as HTMLElement) : (el?.querySelector<HTMLElement>(FOCUSABLE) ?? null)

/** 焦点があった場所。その要素が消えても、代わりを探せるように覚えておく。 */
interface Place {
  element: Element
  /** 要素から外側へ、親とその何番目かをたどったもの。 */
  levels: { node: Element; parent: Element; index: number }[]
  /** 表の中なら、何列目か。 */
  cell: number
}

function placeOf(element: Element): Place {
  const levels: Place['levels'] = []
  for (
    let node = element;
    node.parentElement && node !== document.body;
    node = node.parentElement
  ) {
    levels.push({
      node,
      parent: node.parentElement,
      index: [...node.parentElement.children].indexOf(node),
    })
  }
  return {
    element,
    levels,
    cell: [...(element.closest('tr')?.children ?? [])].findIndex((c) => c.contains(element)),
  }
}

/** 消えた要素の代わり。行が消えたなら同じ位置に来た行（無ければ最後の行）の同じ列、行が残っていればその中、どちらでもなければ窓か画面の見出し。 */
function substitute({ levels, cell }: Place): HTMLElement | null {
  const lost = levels.find((l) => !l.node.isConnected && l.parent.isConnected)
  if (lost?.node.matches('tr, li, tbody')) {
    const rows = lost.parent.children
    const at = rows[lost.index] ?? rows[rows.length - 1]
    const row = at?.matches('tr') ? at : at?.querySelector('tr')
    const found = firstIn(row?.children[cell]) ?? firstIn(at)
    if (found) return found
  }
  const same = firstIn(lost?.parent.closest('td, li'))
  if (same) return same
  const dialog = levels.find((l) => l.node.isConnected && l.node.matches('dialog[open]'))
  return dialog ? (dialog.node as HTMLElement) : document.querySelector<HTMLElement>('main h1')
}

/**
 * 押したボタンや直していた欄が画面から消えたとき（行の削除・確定など）、焦点を近くへ移す。
 * 置き場が無くなると、次の Tab が画面の先頭からになり、キーボードで続きの操作ができない。
 */
export function useFocusKeeper(): void {
  useEffect(() => {
    let last: Place | null = null
    const remember = (e: FocusEvent) => {
      last = e.target instanceof Element && e.target !== document.body ? placeOf(e.target) : null
    }
    // 人が自分で外したとき（何も無いところを押したなど）は、要素が残っている。そのあとで消えても、焦点を奪わない。
    const forget = ({ target }: FocusEvent) =>
      setTimeout(() => {
        if (
          last?.element === target &&
          last?.element.isConnected &&
          document.activeElement !== last.element
        )
          last = null
      })
    const observer = new MutationObserver(() => {
      if (!last || last.element.isConnected || document.activeElement !== document.body) return
      const next = substitute(last)
      last = null
      next?.focus({ preventScroll: true })
    })
    document.addEventListener('focusin', remember)
    document.addEventListener('focusout', forget)
    observer.observe(document.body, { childList: true, subtree: true })
    return () => {
      document.removeEventListener('focusin', remember)
      document.removeEventListener('focusout', forget)
      observer.disconnect()
    }
  }, [])
}
