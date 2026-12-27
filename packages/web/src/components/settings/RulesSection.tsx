import { useState } from 'react'
import { api, type Rule } from '../../api.js'
import { matcher, searchTarget } from '../../lib/kana.js'
import { useMasters } from '../../lib/masters.js'
import { useKept, useQuery } from '../../lib/query.js'
import { describeRule } from '../../lib/rules.js'
import { TextCol } from '../../ui/cols.js'
import { Icon } from '../../ui/Icon.js'
import { Empty, Loaded } from '../../ui/layout.js'
import { ask, attempt, Menu, toast } from '../../ui/overlay.js'
import { SearchBox } from '../../ui/SearchBox.js'
import { AccountName, nameText } from '../JournalTable.js'
import { RuleDialog } from '../RuleDialog.js'
import { Section } from './layout.js'

/** この数を超えたら、一覧に検索の欄を出す。 */
const MANY = 10

/** 自動仕訳ルール。取り込んだ明細の科目を、上から順に当てはめて決める。 */
export function RulesSection() {
  const query = useQuery('rules', null, api.rules, true)
  const [editing, setEditing] = useState<Rule | 'new' | null>(null)
  return (
    <Section
      title="自動仕訳ルール"
      lead="前に確定した明細と同じ摘要なら、ルールが無くても前回と同じ科目になります。摘要が毎回変わる取引や、金額で科目を分けたい取引のために作ります。上から順に見て、最初に合ったルールの科目にします。"
      actions={
        <button type="button" className="btn btn-primary" onClick={() => setEditing('new')}>
          <Icon name="plus" />
          ルールを作る
        </button>
      }
    >
      <Loaded query={query}>{(list) => <Rules list={list} onOpen={setEditing} />}</Loaded>
      {editing && (
        <RuleDialog
          rule={editing === 'new' ? undefined : editing}
          onClose={() => setEditing(null)}
        />
      )}
    </Section>
  )
}

function Rules({ list, onOpen }: { list: readonly Rule[]; onOpen: (rule: Rule) => void }) {
  const masters = useMasters()
  const [q, setQ] = useKept('settings/rules/q', '')
  /** 並べ替えの返事が届く前から、動かした順で出す。 */
  const [order, setOrder] = useState<{ from: readonly Rule[]; ids: readonly number[] } | null>(null)
  if (list.length === 0) {
    return (
      <Empty icon="list" title="ルールはまだありません">
        <p>
          たとえば「摘要に『ソラノワ』を含む、80,000円以上の出金は、地代家賃にする」のように決めておけます。
        </p>
        <p>「取込と確認」の明細の「…」からも作れます。</p>
      </Empty>
    )
  }
  const rules =
    order?.from === list ? order.ids.flatMap((id) => list.find((r) => r.id === id) ?? []) : list
  const name = {
    account: (r: Rule) =>
      masters.accounts.find((a) => a.id === r.resultAccountId)?.name ?? '使わない科目',
    sub: (r: Rule) => masters.subAccounts.find((s) => s.id === r.resultSubAccountId)?.name ?? null,
    tax: (r: Rule) => masters.taxCategories.find((t) => t.id === r.resultTaxCategoryId)?.label,
    source: (r: Rule) => masters.subAccounts.find((s) => s.linkedAccountRef === r.accountRef)?.name,
  }
  const hit = matcher(q)
  const searching = q !== '' && list.length > MANY
  const shown = searching
    ? rules.filter((r) => hit(searchTarget(r.matchValue, r.memo, name.account(r), name.sub(r))))
    : rules

  const moveTo = (rule: Rule, to: number) => {
    const ids = rules.map((r) => r.id).filter((id) => id !== rule.id)
    ids.splice(to, 0, rule.id)
    setOrder({ from: list, ids })
    void attempt(() => api.orderRules(ids)).then((ok) => !ok && setOrder(null))
  }
  const remove = async (rule: Rule) => {
    const { ok } = await ask({
      title: 'ルールを削除しますか？',
      body: `${describeRule(rule, name.source(rule)).main} → ${name.account(rule)}`,
      okLabel: '削除',
      danger: true,
    })
    if (ok) void attempt(() => api.deleteRule(rule.id), 'ルールを削除しました')
  }
  const setActive = async (rule: Rule, on: boolean) => {
    if (!(await attempt(() => api.setRuleActive(rule.id, on)))) return
    toast(on ? 'ルールをまた使います' : 'ルールを止めました', {
      label: '元に戻す',
      key: 'used',
      onSelect: () => void attempt(() => api.setRuleActive(rule.id, !on)),
    })
  }

  return (
    <div>
      {list.length > MANY && (
        <div className="toolbar">
          <SearchBox
            value={q}
            onChange={setQ}
            placeholder="摘要・科目・メモ"
            label="ルールを検索"
            width={230}
          />
        </div>
      )}
      {shown.length === 0 ? (
        <Empty icon="list" title="当てはまるルールはありません" />
      ) : (
        <div className="tbl-wrap sticky-head">
          <table className="tbl fixed rules">
            <colgroup>
              <col />
              <TextCol
                least="120px"
                most="236px"
                texts={shown.map(
                  (r) => `${nameText(name.account(r), name.sub(r))}　${name.tax(r) ?? ''}`,
                )}
              />
              <col style={{ width: 88 }} />
              <col style={{ width: 116 }} />
            </colgroup>
            <thead>
              <tr>
                <th>この明細を</th>
                <th>この科目に</th>
                <th
                  className="num"
                  title="これまでに取り込んだ明細のうち、このルールで科目が決まる件数"
                >
                  当たる明細
                </th>
                <th aria-label="操作" />
              </tr>
            </thead>
            <tbody>
              {shown.map((r) => {
                const at = rules.indexOf(r)
                const { main, rest } = describeRule(r, name.source(r))
                return (
                  <tr
                    key={r.id}
                    className={r.isActive ? 'clickable' : 'clickable inactive'}
                    onClick={() => onOpen(r)}
                  >
                    <td title={[[main, ...rest].join('、'), r.memo].filter(Boolean).join('\n')}>
                      <span className="text-marks">
                        <button type="button" className="plain ellipsis">
                          {main}
                        </button>
                        {rest.map((text) => (
                          <span key={text} className="badge">
                            {text}
                          </span>
                        ))}
                        {!r.isActive && <span className="badge">止めています</span>}
                        {r.memo && <span className="muted ellipsis yields">{r.memo}</span>}
                      </span>
                    </td>
                    <td>
                      <AccountName account={name.account(r)} sub={name.sub(r)} />
                      {name.tax(r) && (
                        <span className="muted small">
                          {'　'}
                          {name.tax(r)}
                        </span>
                      )}
                    </td>
                    <td className="num">
                      {r.hits > 0 ? (
                        `${r.hits.toLocaleString()}件`
                      ) : (
                        <span className="muted">—</span>
                      )}
                    </td>
                    <td className="row-actions" onClick={(e) => e.stopPropagation()}>
                      {!searching && (
                        <>
                          <button
                            type="button"
                            className="btn btn-icon btn-sm btn-ghost"
                            aria-label={`${main}のルールを1つ上へ`}
                            disabled={at === 0}
                            onClick={() => moveTo(r, at - 1)}
                          >
                            <Icon name="up" />
                          </button>
                          <button
                            type="button"
                            className="btn btn-icon btn-sm btn-ghost"
                            aria-label={`${main}のルールを1つ下へ`}
                            disabled={at === rules.length - 1}
                            onClick={() => moveTo(r, at + 1)}
                          >
                            <Icon name="down" />
                          </button>
                        </>
                      )}
                      <Menu
                        button={<Icon name="more" />}
                        className="btn btn-icon btn-sm btn-ghost"
                        label={`${main}のルールの操作`}
                        align="right"
                        items={[
                          { label: '直す', icon: 'pen', onSelect: () => onOpen(r) },
                          {
                            label: 'いちばん上へ',
                            icon: 'up',
                            disabled: at === 0,
                            onSelect: () => moveTo(r, 0),
                          },
                          {
                            label: r.isActive ? 'このルールを止める' : 'このルールをまた使う',
                            onSelect: () => void setActive(r, !r.isActive),
                          },
                          {
                            label: '削除',
                            icon: 'trash',
                            danger: true,
                            separated: true,
                            onSelect: () => void remove(r),
                          },
                        ]}
                      />
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
