import { useState } from 'react'
import { api, type LinkedService } from '../../api.js'
import { useAcquisition } from '../../lib/acquisition.js'
import { slashDate } from '../../lib/date.js'
import { useKept, useQuery } from '../../lib/query.js'
import { formatHash, navigate } from '../../nav/route.js'
import { Icon } from '../../ui/Icon.js'
import { Empty, Loaded } from '../../ui/layout.js'
import { Menu } from '../../ui/overlay.js'
import { SavedName } from '../../ui/SavedField.js'
import { AddServiceDialog } from '../review/AddServiceDialog.js'
import { FixCsvDialog } from '../review/CsvDialogs.js'
import { ImportDialog } from '../review/ImportDialog.js'
import { Section, setUsed } from './layout.js'

/** 明細を取り込む銀行の口座・カード・ネット通販。 */
export function ServicesSection() {
  const query = useQuery('allServices', null, () => api.services(true), true)
  const [adding, setAdding] = useState(false)
  const [importing, setImporting] = useState<{ service: LinkedService; file?: File } | null>(null)
  const [fixing, setFixing] = useState<LinkedService | null>(null)
  const acquisition = useAcquisition(() => {})
  return (
    <Section
      title="口座・カード"
      lead={
        <>
          明細を取り込む銀行の口座・カード・ネット通販です。明細は
          <a href={formatHash({ tab: 'services' })}>取込と確認</a>から取り込みます。
        </>
      }
      actions={
        <button type="button" className="btn btn-primary" onClick={() => setAdding(true)}>
          <Icon name="plus" />
          口座・カードを追加
        </button>
      }
    >
      <Loaded query={query}>
        {(list) => (
          <Services
            list={list}
            howOf={(s) =>
              !s.csv ? 'アプリ' : acquisition.targetOf(s.serviceKey) ? 'アプリ・CSV' : 'CSV'
            }
            onFix={setFixing}
          />
        )}
      </Loaded>
      {adding && (
        <AddServiceDialog
          onClose={() => setAdding(false)}
          onAdded={(service, file) => {
            setAdding(false)
            if (file) setImporting({ service, file })
          }}
        />
      )}
      {importing && (
        <ImportDialog {...importing} acquisition={acquisition} onClose={() => setImporting(null)} />
      )}
      {fixing && <FixCsvDialog service={fixing} onClose={() => setFixing(null)} />}
    </Section>
  )
}

function Services({
  list,
  howOf,
  onFix,
}: {
  list: readonly LinkedService[]
  howOf: (s: LinkedService) => string
  onFix: (s: LinkedService) => void
}) {
  const [all, setAll] = useKept('settings/services/all', false)
  const unused = list.filter((s) => !s.isActive).length
  const shown = list.filter((s) => all || s.isActive)
  if (list.length === 0) {
    return (
      <Empty icon="inbox" title="口座・カードはまだありません">
        <p>
          追加すると、明細から仕訳を作れます。一覧に無い銀行やカードも、明細の CSV
          があれば追加できます。
        </p>
      </Empty>
    )
  }
  return (
    <div>
      {unused > 0 && (
        <div className="toolbar">
          <span className="spacer" />
          <label className="check">
            <input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} />
            使わないものも出す（{unused}）
          </label>
        </div>
      )}
      <div className="tbl-wrap">
        <table className="tbl fixed">
          <colgroup>
            <col />
            <col style={{ width: 160 }} />
            <col style={{ width: 84 }} />
            <col style={{ width: 100 }} />
            <col className="date" />
            <col className="menu" />
          </colgroup>
          <thead>
            <tr>
              <th>帳簿での呼び名</th>
              <th>銀行・サービス</th>
              <th>科目</th>
              <th>取り込み方</th>
              <th>最後の明細</th>
              <th aria-label="操作" />
            </tr>
          </thead>
          <tbody>
            {shown.map((s) => (
              <tr key={s.subAccountId} className={s.isActive ? undefined : 'inactive'}>
                <td>
                  <SavedName
                    value={s.name}
                    label={`${s.name}の帳簿での呼び名`}
                    onSave={(name) => api.updateSubAccount(s.subAccountId, { name })}
                  />
                </td>
                <td title={s.label ?? undefined}>{s.label}</td>
                <td>{s.accountName}</td>
                <td>{howOf(s)}</td>
                <td>
                  {s.lastTxnDate ? slashDate(s.lastTxnDate) : <span className="muted">未取込</span>}
                </td>
                <td className="row-actions">
                  <Menu
                    button={<Icon name="more" />}
                    className="btn btn-icon btn-sm btn-ghost"
                    label={`${s.name}の操作`}
                    align="right"
                    items={[
                      {
                        label: '補助元帳を見る',
                        icon: 'ledger',
                        onSelect: () =>
                          navigate({
                            tab: 'ledger',
                            ledgerAccountId: s.accountId,
                            ledgerSubId: s.subAccountId,
                          }),
                      },
                      ...(s.serviceKey.startsWith('format:')
                        ? [
                            {
                              label: 'CSV の読み方を直す',
                              icon: 'pen',
                              onSelect: () => onFix(s),
                            } as const,
                          ]
                        : []),
                      {
                        label: s.isActive ? 'この口座を使わない' : 'この口座をまた使う',
                        onSelect: () =>
                          void setUsed(s.name, !s.isActive, (active) =>
                            api.setSubAccountActive(s.subAccountId, active),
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
    </div>
  )
}
