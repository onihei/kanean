import { useState } from 'react'
import { SCREEN_LABELS } from '@kanean/shared'
import { api } from '../api.js'
import { RestartYearDialog } from '../components/InitialYear.js'
import { todayIso } from '../lib/date.js'
import { useQuery } from '../lib/query.js'
import { drawsWindowBar } from '../lib/shell.js'
import { useWorkspace } from '../lib/workspace.js'
import { Icon } from '../ui/Icon.js'
import { Menu, type MenuItem } from '../ui/overlay.js'
import { NAV, navItemOf, SETTINGS_ITEM, type NavItem, type TabKey } from './nav.js'
import { formatHash } from './route.js'
import { useStartNextYear } from './startNextYear.js'
import { WindowBar } from './WindowBar.js'

/** 左のナビ。上から、開いている帳簿と年度・検索・画面の一覧・設定。 */
export function Sidebar({ tab, onSearch }: { tab: TabKey; onSearch: () => void }) {
  const { mode, book, closeBook } = useWorkspace()
  const current = navItemOf(tab).key
  const drafts = useQuery('draftCount', null, api.draftCount, true).data?.count ?? 0
  const link = (item: NavItem) => (
    // 画面の中の開きかけ（元帳など）は引き継がず、その画面の最初から開く。
    <a
      key={item.key}
      href={formatHash({ tab: item.key })}
      className={item.key === current ? 'nav-item active' : 'nav-item'}
      aria-current={item.key === current ? 'page' : undefined}
    >
      <Icon name={item.icon} />
      {SCREEN_LABELS[item.key]}
      {item.key === 'services' && drafts > 0 && (
        <span className="count" title={`確認待ちの仕訳が${drafts}件あります`}>
          {drafts}
        </span>
      )}
    </a>
  )
  return (
    <aside className="sidebar">
      {drawsWindowBar && <WindowBar />}
      <div className="sidebar-head">
        {!drawsWindowBar && (
          <a className="brand" href={formatHash({ tab: 'home' })}>
            Kanean
          </a>
        )}
        <div className="row between book-name">
          <span className="ellipsis" title={book.name}>
            {book.name}
          </span>
          {mode === 'office' && closeBook && (
            <button type="button" className="btn-link small nowrap" onClick={closeBook}>
              切り替え
            </button>
          )}
        </div>
        <YearMenu />
        <button type="button" className="btn search-button" onClick={onSearch}>
          <Icon name="search" />
          <span className="grow">検索・移動</span>
          <span className="kbd">⌘K</span>
        </button>
      </div>
      <nav className="sidebar-nav">
        {NAV.map((g) => (
          <div key={g.group}>
            {g.group && <div className="nav-group">{g.group}</div>}
            {g.items.map(link)}
          </div>
        ))}
      </nav>
      <div className="sidebar-foot">{link(SETTINGS_ITEM)}</div>
    </aside>
  )
}

/** 次の年度を始められる時期か。年末の準備から（10月以降）。開いている年度が2本あるうちは始められない。 */
function canStartNext(latest: { year: number; status: string }, openCount: number): boolean {
  return latest.status === 'open' && openCount === 1 && todayIso() >= `${latest.year}-10-01`
}

function YearMenu() {
  const { years, year, selectYear } = useWorkspace()
  const [restarting, setRestarting] = useState(false)
  const latest = years[years.length - 1]
  const startNext = useStartNextYear()
  const items: MenuItem[] = years.toReversed().map((y) => ({
    label: (
      <>
        <span className="grow">{y.year}年度</span>
        <YearBadge status={y.status} />
      </>
    ),
    icon: y.id === year.id ? 'check' : 'calendar',
    active: y.id === year.id,
    onSelect: () => selectYear(y.year),
  }))
  if (canStartNext(latest, years.filter((y) => y.status === 'open').length)) {
    items.push({
      label: `${latest.year + 1}年度を始める`,
      icon: 'plus',
      onSelect: () => void startNext(),
      separated: true,
    })
  }
  if (year.canRestart) {
    items.push({
      label: '始める年度を選び直す',
      icon: 'undo',
      onSelect: () => setRestarting(true),
      separated: true,
    })
  }
  return (
    <>
      <Menu
        className="btn year-button"
        label={`会計年度: ${year.year}年度`}
        items={items}
        button={
          <>
            <span className="strong">{year.year}年度</span>
            <YearBadge status={year.status} />
            <span className="grow" />
            <Icon name="down" size={12} />
          </>
        }
      />
      {restarting && <RestartYearDialog onClose={() => setRestarting(false)} />}
    </>
  )
}

const YearBadge = ({ status }: { status: string }) =>
  status === 'open' ? (
    <span className="badge ok">記帳中</span>
  ) : (
    <span className="badge">締め済み</span>
  )
