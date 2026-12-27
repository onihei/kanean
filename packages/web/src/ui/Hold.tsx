import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react'

const Ready = createContext<(() => void) | null>(null)

/** 中身が届いたことを、囲んでいる {@link Hold} に知らせる。 */
export function useReady(ready: boolean): void {
  const report = useContext(Ready)
  useEffect(() => {
    if (ready) report?.()
  })
}

/** 見方（id）を切り替えたとき、新しい中身が届くまで前の中身を出しておく（切り替えるたびに、一瞬白くならないように）。 */
export function Hold({ id, children }: { id: string; children: ReactNode }) {
  const [settled, setSettled] = useState(id)
  const before = useRef<{ id: string; children: ReactNode }>({ id, children })
  if (settled === id) before.current = { id, children }
  const views = settled === id ? [{ id, children }] : [before.current, { id, children }]
  return views.map((v) => (
    <div key={v.id} hidden={v.id !== settled}>
      <Ready value={v.id === id && settled !== id ? () => setSettled(id) : null}>
        {v.children}
      </Ready>
    </div>
  ))
}
