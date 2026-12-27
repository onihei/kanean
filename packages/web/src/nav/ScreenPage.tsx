import type { ReactNode } from 'react'
import { SCREEN_LABELS } from '@kanean/shared'
import { Page } from '../ui/layout.js'
import { navItemOf } from './nav.js'
import { formatHash, useHashRoute } from './route.js'

/**
 * 同じ仕事を分け合う画面（取込明細と残高の確認など）の枠。見出しはナビの項目の名前で、下のタブで行き来する。
 * 分け合う画面の無いものは、画面の中を移るタブ（tabs）を同じ場所に置ける。
 */
export function ScreenPage({
  tabs: own,
  ...props
}: {
  /** 印刷したときの題。省くと画面の名前。 */ paperTitle?: string
  lead?: ReactNode
  actions?: ReactNode
  tabs?: ReactNode
  children: ReactNode
}) {
  const { tab } = useHashRoute()
  const { key, tabs = [] } = navItemOf(tab)
  const label = SCREEN_LABELS[key]
  return (
    <Page
      {...props}
      title={label}
      tabs={
        tabs.length === 0 ? (
          own
        ) : (
          <nav className="tabs" aria-label={label}>
            {tabs.map((t) => (
              <a
                key={t.key}
                href={formatHash({ tab: t.key })}
                className={t.key === tab ? 'tab active' : 'tab'}
                aria-current={t.key === tab ? 'page' : undefined}
              >
                {t.tab ?? SCREEN_LABELS[t.key]}
              </a>
            ))}
          </nav>
        )
      }
    />
  )
}
