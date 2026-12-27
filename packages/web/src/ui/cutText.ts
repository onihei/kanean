import { useEffect } from 'react'

/** 「…」で切れることのある場所。 */
const MAY_CUT = '.ellipsis, .tbl.fixed td, .tbl.fixed td .plain'

/**
 * 「…」で切れた文字を指すと、全文を出す。
 * 切れるかどうかは幅で決まるので、指されたときに測る（画面ごとに title を書かなくてよい）。
 */
export function useCutText(): void {
  useEffect(() => {
    const show = (e: Event) => {
      const at = e.target instanceof Element ? e.target.closest<HTMLElement>(MAY_CUT) : null
      if (!at || (at.title && !at.dataset.cut)) return
      if (at.scrollWidth > at.clientWidth) {
        at.title = at.textContent ?? ''
        at.dataset.cut = ''
      } else if (at.dataset.cut !== undefined) {
        at.removeAttribute('title')
        delete at.dataset.cut
      }
    }
    document.addEventListener('pointerover', show, { passive: true })
    return () => document.removeEventListener('pointerover', show)
  }, [])
}
