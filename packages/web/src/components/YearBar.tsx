import type { FiscalYearView } from '../api.js'
import { formatHash, type Route } from '../nav/route.js'
import { useReopenYear } from '../nav/reopenYear.js'
import { useWorkspace } from '../lib/workspace.js'
import { Icon } from '../ui/Icon.js'

/** 設定のうち、年度ごとに持つもの。ほかの設定はどの年度を見ていても同じで、いつでも直せる。 */
const YEARLY_SETTINGS = ['business', 'opening']

/** ふだんの年度と違う年度を見ているときの帯。 */
export function YearBar({ route, base }: { route: Route; base: FiscalYearView }) {
  const { year, years, readOnly } = useWorkspace()
  const reopen = useReopenYear()
  if (year.id === base.id) return null
  if (route.tab === 'settings' && !YEARLY_SETTINGS.includes(route.settingsSection ?? 'business'))
    return null
  const back = <a href={formatHash({ ...route, year: null })}>{base.year}年度を表示</a>
  // 取込と確認は、選んでいる年度によらず、開いている年度の分を出す。
  if (route.tab === 'services') {
    const open = years.filter((y) => y.status === 'open').map((y) => `${y.year}年度`)
    return (
      <div className="year-bar">
        <Icon name="calendar" />
        {open.join('と')}の確認待ちを表示しています。
        {readOnly && `${year.year}年度は締めてあるので、確認待ちはありません。`}
        {back}
      </div>
    )
  }
  if (!readOnly) {
    return (
      <div className="year-bar">
        <Icon name="calendar" />
        {year.year}年度を表示しています。
        {back}
      </div>
    )
  }
  return (
    <div className="year-bar">
      <Icon name="lock" />
      {year.year}年度は締めてあるので、帳簿の内容は変更できません。
      {back}
      {reopen && (
        <button type="button" className="btn-link" onClick={() => void reopen()}>
          締めを取り消す
        </button>
      )}
    </div>
  )
}
