import { useState } from 'react'
import { termLabel } from '../../lib/documents.js'
import { api, type Counterparty } from '../../api.js'
import { matcher, searchTarget } from '../../lib/kana.js'
import { useKept, useQuery } from '../../lib/query.js'
import { Icon } from '../../ui/Icon.js'
import { Empty, Loaded } from '../../ui/layout.js'
import { Menu } from '../../ui/overlay.js'
import { CounterpartyDialog } from '../CounterpartyDialog.js'
import { MergeCounterparty } from './MergeCounterparty.js'
import { ListBar, Section, setUsed } from './layout.js'

/** 取引先。書類の宛名と支払期限、振込の名義との突き合わせに使う。 */
export function CounterpartiesSection() {
  const query = useQuery('counterparties', null, () => api.counterparties(true), true)
  const [editing, setEditing] = useState<Counterparty | 'new' | null>(null)
  const [merging, setMerging] = useState<Counterparty | null>(null)
  return (
    <Section
      title="取引先"
      lead="請求書の宛名と支払期限に使います。フリガナを入れておくと、振込の名義からどこの入金かを見分けます。"
      actions={
        <button type="button" className="btn btn-primary" onClick={() => setEditing('new')}>
          <Icon name="plus" />
          取引先を追加
        </button>
      }
    >
      <Loaded query={query}>
        {(list) => <Counterparties list={list} onOpen={setEditing} onMerge={setMerging} />}
      </Loaded>
      {editing && (
        <CounterpartyDialog
          counterparty={editing === 'new' ? undefined : editing}
          onClose={() => setEditing(null)}
        />
      )}
      {merging && <MergeCounterparty from={merging} onClose={() => setMerging(null)} />}
    </Section>
  )
}

function Counterparties({
  list,
  onOpen,
  onMerge,
}: {
  list: readonly Counterparty[]
  onOpen: (c: Counterparty) => void
  onMerge: (c: Counterparty) => void
}) {
  const [q, setQ] = useKept('settings/counterparties/q', '')
  const [all, setAll] = useKept('settings/counterparties/all', false)
  if (list.length === 0) {
    return (
      <Empty icon="building" title="取引先はまだありません">
        <p>
          売上の相手や、外注先・仕入先を入れておくと、請求書の宛名と、相手ごとの残高に使えます。
        </p>
      </Empty>
    )
  }
  const hit = matcher(q)
  const shown = list.filter(
    (c) =>
      (all || c.isActive) &&
      hit(searchTarget(c.name, c.nameKana, c.contactName, c.invoiceRegNo, c.memo)),
  )
  return (
    <div>
      <ListBar
        q={q}
        onSearch={setQ}
        placeholder="名前・フリガナ・担当者"
        all={all}
        onAll={setAll}
        unused={list.filter((c) => !c.isActive).length}
      />
      {shown.length === 0 ? (
        <Empty icon="building" title="条件に合う取引先はありません" />
      ) : (
        <div className="tbl-wrap sticky-head">
          <table className="tbl fixed">
            <colgroup>
              <col />
              <col style={{ width: '24%' }} />
              <col style={{ width: 136 }} />
              <col style={{ width: 110 }} />
              <col style={{ width: 50 }} />
            </colgroup>
            <thead>
              <tr>
                <th>名前</th>
                <th>フリガナ</th>
                <th>登録番号</th>
                <th>支払条件</th>
                <th aria-label="操作" />
              </tr>
            </thead>
            <tbody>
              {shown.map((c) => (
                <tr
                  key={c.id}
                  className={c.isActive ? 'clickable' : 'clickable inactive'}
                  onClick={() => onOpen(c)}
                >
                  <td title={c.name}>
                    <button type="button" className="plain">
                      {c.name}
                    </button>
                  </td>
                  <td className="sub">{c.nameKana}</td>
                  <td>{c.invoiceRegNo ?? <span className="muted">—</span>}</td>
                  <td>{termLabel(c) ?? <span className="muted">—</span>}</td>
                  <td className="row-actions" onClick={(e) => e.stopPropagation()}>
                    <Menu
                      button={<Icon name="more" />}
                      className="btn btn-icon btn-sm btn-ghost"
                      label={`${c.name}の操作`}
                      align="right"
                      items={[
                        { label: '直す', icon: 'pen', onSelect: () => onOpen(c) },
                        {
                          label: 'ほかの取引先にまとめる…',
                          icon: 'swap',
                          onSelect: () => onMerge(c),
                        },
                        {
                          label: c.isActive ? 'この取引先を使わない' : 'この取引先をまた使う',
                          onSelect: () =>
                            void setUsed(c.name, !c.isActive, (used) =>
                              api.setCounterpartyActive(c.id, used),
                            ),
                        },
                      ]}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
