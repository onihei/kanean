import type { JournalAccountTarget, JournalImportAccount } from '@kanean/shared'
import { useMemo, useState } from 'react'
import { api } from '../../api.js'
import {
  accountKey,
  accountOptions,
  NOTHING_RETIRED,
  parseAccountKey,
  useMasters,
} from '../../lib/masters.js'
import { useQuery } from '../../lib/query.js'
import { YenCol } from '../../ui/cols.js'
import { Icon } from '../../ui/Icon.js'
import { Combo } from '../../ui/inputs.js'
import { Money } from '../../ui/Money.js'
import { StatementItemSelect } from '../StatementItemSelect.js'
import { targetOf, type Targets } from './useJournalReading.js'

type Way = JournalAccountTarget['kind']
const WAYS: readonly { value: Way; label: string }[] = [
  { value: 'use', label: 'この科目に入れる' },
  { value: 'sub', label: '補助科目にする' },
  { value: 'new', label: '科目を新しく作る' },
]

interface Props {
  accounts: readonly JournalImportAccount[]
  targets: Targets
  onChoose: (name: string, target: JournalAccountTarget | null) => void
}

/** ファイルの科目を、帳簿のどの科目に入れるか。 */
export function AccountTargets({ accounts, targets, onChoose }: Props) {
  const masters = useMasters()
  const items = useQuery('statementItems', null, api.statementItems, true).data ?? []
  const options = useMemo(() => accountOptions(masters), [masters])
  const parents = useMemo(
    () => accountOptions({ ...masters, subAccounts: [], retired: NOTHING_RETIRED }),
    [masters],
  )
  const [ways, setWays] = useState<Readonly<Record<string, Way>>>({})
  return (
    <div className="tbl-wrap">
      <table className="tbl fixed targets">
        <colgroup>
          <col />
          <col style={{ width: 58 }} />
          <YenCol values={accounts.map((a) => a.debit)} least="96px" />
          <YenCol values={accounts.map((a) => a.credit)} least="96px" />
          <col style={{ width: 164 }} />
          <col style={{ width: 286 }} />
        </colgroup>
        <thead>
          <tr>
            <th>ファイルの科目</th>
            <th className="num">行</th>
            <th className="num">借方</th>
            <th className="num">貸方</th>
            <th>入れ方</th>
            <th>帳簿の科目</th>
          </tr>
        </thead>
        <tbody>
          {accounts.map((a) => {
            const target = targetOf(targets, a)
            const way = target?.kind ?? ways[a.name] ?? 'use'
            const setWay = (next: Way) => {
              setWays((w) => ({ ...w, [a.name]: next }))
              const accountId = target && target.kind !== 'new' ? target.accountId : null
              if (next === 'new') onChoose(a.name, { kind: 'new', statementItemId: null })
              else if (accountId === null) onChoose(a.name, null)
              else
                onChoose(
                  a.name,
                  next === 'sub'
                    ? { kind: 'sub', accountId }
                    : { kind: 'use', accountId, subAccountId: null },
                )
            }
            return (
              <tr key={a.name}>
                <td title={a.name}>
                  <span className="text-marks">
                    <span className="ellipsis">{a.name}</span>
                    {target === null && <Icon name="warn" size={14} />}
                  </span>
                </td>
                <td className="num sub">{a.count.toLocaleString()}</td>
                <td className="num">
                  <Money v={a.debit} zero="" />
                </td>
                <td className="num">
                  <Money v={a.credit} zero="" />
                </td>
                <td>
                  <select
                    value={way}
                    aria-label={`「${a.name}」の入れ方`}
                    onChange={(e) => setWay(e.target.value as Way)}
                  >
                    {WAYS.map((w) => (
                      <option key={w.value} value={w.value}>
                        {w.label}
                      </option>
                    ))}
                  </select>
                </td>
                <td>
                  {way === 'new' ? (
                    <StatementItemSelect
                      items={items}
                      orBlank
                      aria-label={`「${a.name}」を決算書のどこに載せるか`}
                      value={target?.kind === 'new' ? target.statementItemId : null}
                      onChange={(statementItemId) =>
                        onChoose(a.name, { kind: 'new', statementItemId })
                      }
                    />
                  ) : (
                    <Combo
                      aria-label={`「${a.name}」の入れ先`}
                      placeholder={way === 'sub' ? 'どの科目の補助科目にするか' : '科目を選ぶ'}
                      options={way === 'sub' ? parents : options}
                      value={
                        target && target.kind !== 'new'
                          ? accountKey({
                              accountId: target.accountId,
                              subAccountId: target.kind === 'use' ? target.subAccountId : null,
                            })
                          : null
                      }
                      onChange={(key) => {
                        if (key === null) return onChoose(a.name, null)
                        const ref = parseAccountKey(key)
                        onChoose(
                          a.name,
                          way === 'sub'
                            ? { kind: 'sub', accountId: ref.accountId }
                            : { kind: 'use', ...ref },
                        )
                      }}
                    />
                  )}
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}
