import type { ReactNode } from 'react'
import { Icon } from '../ui/Icon.js'
import { formatHash, type Route } from './route.js'
import { backTo } from './scroll.js'

/** 画面の上の、元の一覧に戻るリンク。その一覧から来たのなら、見ていた位置に戻る。 */
export function BackLink({ to, children }: { to: Route; children: ReactNode }) {
  const href = formatHash(to)
  return (
    <a
      className="back"
      href={href}
      onClick={(e) => {
        if (!e.metaKey && !e.ctrlKey && !e.shiftKey && backTo(href)) e.preventDefault()
      }}
    >
      <Icon name="left" size={14} />
      {children}
    </a>
  )
}
