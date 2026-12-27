import { useState } from 'react'
import { FOOD_RATE_CUT, taxRateLabel, type DocumentTaxRate } from '@kanean/shared'
import { api, type Item, type ItemInput } from '../../api.js'
import { matcher, searchTarget } from '../../lib/kana.js'
import { useKept, useQuery } from '../../lib/query.js'
import { Icon } from '../../ui/Icon.js'
import { MoneyInput } from '../../ui/inputs.js'
import { Empty, Field, Loaded } from '../../ui/layout.js'
import { Money } from '../../ui/Money.js'
import { attempt, Dialog, Menu } from '../../ui/overlay.js'
import { useProblems } from '../../ui/problems.js'
import { ListBar, Section, setUsed } from './layout.js'

const RATES = [
  { value: '10', label: '10%' },
  { value: '8', label: '8%（軽減）' },
  { value: '0', label: '輸出免税（海外の相手への売上）' },
  { value: '', label: 'なし（対象外）' },
]

/** 品目。請求書の明細に、単価や税率ごと入れる。 */
export function ItemsSection() {
  const query = useQuery('items', null, () => api.items(true), true)
  const [editing, setEditing] = useState<Item | 'new' | null>(null)
  return (
    <Section
      title="品目"
      lead="よく請求する内容を入れておくと、請求書の明細で選ぶだけで単価や税率まで入ります。"
      actions={
        <button type="button" className="btn btn-primary" onClick={() => setEditing('new')}>
          <Icon name="plus" />
          品目を追加
        </button>
      }
    >
      <Loaded query={query}>{(list) => <Items list={list} onOpen={setEditing} />}</Loaded>
      {editing && (
        <ItemDialog
          item={editing === 'new' ? undefined : editing}
          onClose={() => setEditing(null)}
        />
      )}
    </Section>
  )
}

function Items({ list, onOpen }: { list: readonly Item[]; onOpen: (item: Item) => void }) {
  const [q, setQ] = useKept('settings/items/q', '')
  const [all, setAll] = useKept('settings/items/all', false)
  if (list.length === 0) {
    return (
      <Empty icon="invoice" title="品目はまだありません">
        <p>追加しなくても、前に請求した内容は請求書の明細に候補として出ます。</p>
      </Empty>
    )
  }
  const hit = matcher(q)
  const shown = list.filter((i) => (all || i.isActive) && hit(searchTarget(i.name, i.itemCode)))
  return (
    <div>
      <ListBar
        q={q}
        onSearch={setQ}
        placeholder="内容"
        all={all}
        onAll={setAll}
        unused={list.filter((i) => !i.isActive).length}
      />
      {shown.length === 0 ? (
        <Empty icon="invoice" title="条件に合う品目はありません" />
      ) : (
        <div className="tbl-wrap sticky-head">
          <table className="tbl fixed">
            <colgroup>
              <col />
              <col style={{ width: 120 }} />
              <col style={{ width: 80 }} />
              <col style={{ width: 100 }} />
              <col style={{ width: 84 }} />
              <col style={{ width: 50 }} />
            </colgroup>
            <thead>
              <tr>
                <th>内容</th>
                <th className="num">単価（税抜）</th>
                <th>単位</th>
                <th>消費税</th>
                <th>源泉徴収</th>
                <th aria-label="操作" />
              </tr>
            </thead>
            <tbody>
              {shown.map((i) => (
                <tr
                  key={i.id}
                  className={i.isActive ? 'clickable' : 'clickable inactive'}
                  onClick={() => onOpen(i)}
                >
                  <td title={i.name}>
                    <button type="button" className="plain">
                      {i.name}
                    </button>
                  </td>
                  <td className="num">
                    {i.unitPrice == null ? (
                      <span className="muted">—</span>
                    ) : (
                      <Money v={i.unitPrice} />
                    )}
                  </td>
                  <td>{i.unit}</td>
                  <td>{taxRateLabel(i.taxRate as DocumentTaxRate)}</td>
                  <td>{i.withholding && 'あり'}</td>
                  <td className="row-actions" onClick={(e) => e.stopPropagation()}>
                    <Menu
                      button={<Icon name="more" />}
                      className="btn btn-icon btn-sm btn-ghost"
                      label={`${i.name}の操作`}
                      align="right"
                      items={[
                        { label: '直す', icon: 'pen', onSelect: () => onOpen(i) },
                        {
                          label: i.isActive ? 'この品目を使わない' : 'この品目をまた使う',
                          onSelect: () =>
                            void setUsed(i.name, !i.isActive, (used) =>
                              api.setItemActive(i.id, used),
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

function ItemDialog({ item, onClose }: { item?: Item; onClose: () => void }) {
  const [form, setForm] = useState<ItemInput>(() => ({
    name: item?.name ?? '',
    unitPrice: item?.unitPrice ?? null,
    unit: item?.unit ?? '',
    taxRate: item ? item.taxRate : 10,
    withholding: item?.withholding ?? false,
  }))
  const [busy, setBusy] = useState(false)
  const patch = (p: Partial<ItemInput>) => setForm((f) => ({ ...f, ...p }))
  const problems = useProblems({ name: !form.name.trim() && '内容を入れてください' })
  const save = async () => {
    if (problems.stop()) return
    setBusy(true)
    const ok = await attempt(
      async () => (item ? api.updateItem(item.id, form) : api.createItem(form)),
      item ? '品目を直しました' : '品目を追加しました',
    )
    setBusy(false)
    if (ok) onClose()
  }
  return (
    <Dialog
      title={item ? '品目を直す' : '品目を追加'}
      onClose={onClose}
      foot={
        <>
          <button type="button" className="btn" onClick={onClose}>
            キャンセル
          </button>
          <button type="submit" form="item" className="btn btn-primary" disabled={busy}>
            {item ? '保存' : '追加'}
          </button>
        </>
      }
    >
      <form
        ref={problems.form}
        id="item"
        className="grid-2"
        onSubmit={(e) => {
          e.preventDefault()
          void save()
        }}
      >
        <div className="wide">
          <Field label="内容" error={problems.of('name')}>
            <input
              data-autofocus
              value={form.name}
              placeholder="例 システム保守"
              onChange={(e) => patch({ name: e.target.value })}
            />
          </Field>
        </div>
        <Field label="単価（税抜）" hint="決まっていなければ空けておきます">
          <MoneyInput
            value={form.unitPrice ?? null}
            onChange={(unitPrice) => patch({ unitPrice })}
          />
        </Field>
        <Field label="単位">
          <input
            value={form.unit ?? ''}
            placeholder="例 時間、個、式"
            onChange={(e) => patch({ unit: e.target.value })}
          />
        </Field>
        <div className="wide">
          <Field label="消費税" hint={form.taxRate === 8 && `飲食料品として使うと、${FOOD_NOTE}`}>
            <select
              value={form.taxRate ?? ''}
              onChange={(e) =>
                patch({ taxRate: e.target.value === '' ? null : Number(e.target.value) })
              }
            >
              {RATES.map((r) => (
                <option key={r.value} value={r.value}>
                  {r.label}
                </option>
              ))}
            </select>
          </Field>
        </div>
        <label className="check option-check wide">
          <input
            type="checkbox"
            checked={form.withholding}
            onChange={(e) => patch({ withholding: e.target.checked })}
          />
          <span>
            源泉徴収の対象にする
            <span className="small muted">
              原稿料・デザイン料・講演料など、相手が所得税を差し引いて支払うもの
            </span>
          </span>
        </label>
      </form>
    </Dialog>
  )
}

const month = (iso: string): string => `${iso.slice(0, 4)}年${Number(iso.slice(5, 7))}月`
const FOOD_NOTE = `${month(FOOD_RATE_CUT.from)}から${month(FOOD_RATE_CUT.to)}までの請求書では1%になります`
