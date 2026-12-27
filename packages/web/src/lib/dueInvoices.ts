import { api, type DueInvoice } from '../api.js'
import { useQuery } from './query.js'
import { useStored } from './stored.js'
import { useWorkspace } from './workspace.js'

/** いつもの請求のうち、まだ作っていないもの。「今回は作らない」としたものは除く。 */
export function useDueInvoices(): {
  due: readonly DueInvoice[]
  skip: (fromIds: readonly number[]) => void
} {
  const { book, readOnly } = useWorkspace()
  const [skipped, setSkipped] = useStored<readonly number[]>(
    `kanean.invoices.skipped.${book.id}`,
    [],
  )
  const all = useQuery('dueInvoices', null, api.dueInvoices, true).data ?? []
  return {
    due: readOnly ? [] : all.filter((d) => !skipped.includes(d.fromId)),
    // 前回より前の請求書は、もう候補に出ない。覚えておくのは、いま候補にあるものだけでよい。
    skip: (fromIds) =>
      setSkipped([...skipped.filter((id) => all.some((d) => d.fromId === id)), ...fromIds]),
  }
}
