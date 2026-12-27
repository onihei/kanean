import { api } from '../../api.js'
import { unbookedEntries } from '../../lib/closing.js'
import { useQuery } from '../../lib/query.js'
import { useWorkspace } from '../../lib/workspace.js'
import { formatHash } from '../../nav/route.js'

/** 減価償却や家事按分の仕訳がまだのとき、いま出ている税額が途中の額だと断る。 */
export function UnbookedNote() {
  const { readOnly } = useWorkspace()
  const status = useQuery('closingStatus', null, api.closingStatus).data
  const missing = !readOnly && status ? unbookedEntries(status) : null
  return (
    missing && (
      <p className="muted small">
        {missing}を入れる前の額です。<a href={formatHash({ tab: 'closing' })}>決算整理</a>
        で入れると変わります。
      </p>
    )
  )
}
