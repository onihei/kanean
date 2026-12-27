import { useState } from 'react'

/**
 * 欄を離れたときに保存する入力の下書き。
 *
 * 保存した値がサーバから届くまでは、打った値を出し続ける（下書きを先に捨てると、前の値が一瞬戻って見える）。
 * 届いた値が変わったら、下書きは自然に無効になる。
 */
export function useDraft<T>(saved: T): {
  shown: T
  edited: boolean
  edit: (to: T) => void
  drop: () => void
} {
  const [draft, setDraft] = useState<{ from: T; to: T } | null>(null)
  const current = draft && Object.is(draft.from, saved) ? draft : null
  return {
    shown: current ? current.to : saved,
    edited: current !== null && !Object.is(current.to, saved),
    edit: (to) => setDraft({ from: saved, to }),
    drop: () => setDraft(null),
  }
}
