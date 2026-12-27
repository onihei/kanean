import type { ReactNode } from 'react'
import { api } from '../api.js'
import { useQuery } from '../lib/query.js'
import { useWorkspace } from '../lib/workspace.js'
import { formatHash } from '../nav/route.js'
import type { IconName } from '../ui/Icon.js'
import { Empty } from '../ui/layout.js'

/** 確定した仕訳がまだ1件も無い年度の画面。ここに何が出るかと、そのために次にすることを出す。 */
export function NoEntries({ icon, children }: { icon?: IconName; children?: ReactNode }) {
  const { year, readOnly } = useWorkspace()
  const drafts =
    useQuery('draftCount', null, api.draftCount, true).data?.years.find((y) => y.year === year.year)
      ?.count ?? 0
  return (
    <Empty
      icon={icon}
      title={
        drafts > 0 ? `確定した仕訳がまだありません（確認待ち ${drafts}件）` : 'まだ仕訳がありません'
      }
    >
      {children && <p>{children}</p>}
      {!readOnly && (
        <>
          <div className="row">
            <a className="btn btn-primary" href={formatHash({ tab: 'services' })}>
              {drafts > 0 ? '確認する' : '明細を取り込む'}
            </a>
            <a className="btn" href={formatHash({ tab: 'entry' })}>
              仕訳を入力
            </a>
          </div>
          {drafts === 0 && (
            <a
              className="btn-link small"
              href={formatHash({ tab: 'settings', settingsSection: 'data' })}
            >
              ほかの会計ソフトの仕訳帳を取り込む
            </a>
          )}
        </>
      )}
    </Empty>
  )
}
