import { Fragment, useState } from 'react'
import { api, type AssetSchedule, type FixedAssetView } from '../../api.js'
import {
  canDispose,
  disposalLabel,
  gainAdvice,
  methodText,
  statusOf,
  usedText,
} from '../../lib/assets.js'
import { slashDate } from '../../lib/date.js'
import { yen } from '../../lib/format.js'
import { sourceLabel } from '../../lib/labels.js'
import { useQuery } from '../../lib/query.js'
import { useWorkspace } from '../../lib/workspace.js'
import { formatHash, navigate } from '../../nav/route.js'
import { MonthlyChart } from '../../ui/Chart.js'
import { Icon } from '../../ui/Icon.js'
import { SavedMoney } from '../../ui/inputs.js'
import { Callout, Loaded, Page, Panel } from '../../ui/layout.js'
import { Money } from '../../ui/Money.js'
import { attempt, Menu } from '../../ui/overlay.js'
import { EntryDrawer } from '../EntryDrawer.js'
import { AssetDialog } from './AssetDialog.js'
import { DisposalDialog } from './DisposalDialog.js'
import { PlannedYears } from './PlannedYears.js'
import { removeAsset } from './removeAsset.js'

/** 固定資産1件。買ってから手放すまでの償却と、その仕訳。 */
export function AssetDetail({ id }: { id: number }) {
  const query = useQuery(`asset/${id}`, null, () => api.assetSchedule(id))
  return (
    <>
      <a className="back" href={formatHash({ tab: 'assets' })}>
        <Icon name="left" size={14} />
        固定資産
      </a>
      <Loaded query={query}>{(schedule) => <Detail schedule={schedule} />}</Loaded>
    </>
  )
}

function Detail({ schedule: { asset, years, entries } }: { schedule: AssetSchedule }) {
  const { year, years: bookYears, readOnly } = useWorkspace()
  const [dialog, setDialog] = useState<'edit' | 'dispose' | null>(null)
  const status = statusOf(asset, year.year)
  const gone = goneOf(asset, years)
  const remove = async () => {
    if (await removeAsset(asset)) navigate({ tab: 'assets' })
  }
  return (
    <Page
      title={
        <span className="row wrap">
          {asset.name}
          {status && <span className={`badge ${status.kind}`}>{status.text}</span>}
        </span>
      }
      actions={
        !readOnly && (
          <>
            {canDispose(asset) && (
              <button type="button" className="btn" onClick={() => setDialog('dispose')}>
                {asset.kind === 'prepaid' ? '解約を記録' : '除却・売却を記録'}
              </button>
            )}
            <button type="button" className="btn" onClick={() => setDialog('edit')}>
              <Icon name="pen" />
              直す
            </button>
            {!asset.lock && (
              <Menu
                className="btn btn-icon"
                label="その他の操作"
                align="right"
                button={<Icon name="more" />}
                items={[
                  {
                    label: '台帳から消す',
                    icon: 'trash',
                    danger: true,
                    onSelect: () => void remove(),
                  },
                ]}
              />
            )}
          </>
        )
      }
    >
      <div className="report-with-side">
        <div className="stack">
          {asset.disposal && <Disposal asset={asset} />}
          {!asset.supported && (
            <Callout kind="warn">
              償却を計算できません。「直す」から、耐用年数と償却のしかたを入れてください。
            </Callout>
          )}
          {asset.depreciationMethod === 'voluntary' && !asset.disposal && (
            <ChosenAmount asset={asset} />
          )}
          {years.length > 0 && (
            <Panel title="年ごとの償却" flush>
              {years.length > 2 && (
                <div className="panel-body">
                  <MonthlyChart
                    title={`${asset.name}の、年ごとの償却費と年末の帳簿価額`}
                    labels={years.map((y) => String(y.year))}
                    series={[
                      {
                        label: '償却費',
                        color: 'var(--viz-1)',
                        values: years.map((y) => y.depreciationAmount),
                      },
                      {
                        label: '年末の帳簿価額',
                        color: 'var(--viz-2)',
                        kind: 'line',
                        values: years.map((y) => (y.year === gone?.year ? 0 : y.closingBookValue)),
                      },
                    ]}
                    height={180}
                  />
                </div>
              )}
              <div className="tbl-wrap">
                <PlannedYears
                  years={years}
                  selected={year.year}
                  from={bookYears[0].year}
                  gone={gone}
                  voluntary={asset.depreciationMethod === 'voluntary'}
                />
              </div>
            </Panel>
          )}
        </div>
        <div className="stack">
          <Facts asset={asset} />
          <Entries asset={asset} entries={entries} />
        </div>
      </div>
      {dialog === 'edit' && <AssetDialog asset={asset} onClose={() => setDialog(null)} />}
      {dialog === 'dispose' && <DisposalDialog asset={asset} onClose={() => setDialog(null)} />}
    </Page>
  )
}

/** 手放した年に、帳簿から外した額。一括償却は手放しても償却を続けるので無い。 */
function goneOf(
  { disposal, depreciationMethod, kind }: FixedAssetView,
  years: AssetSchedule['years'],
): { year: number; text: string } | undefined {
  if (!disposal || depreciationMethod === 'lump_sum') return undefined
  const [y, m, d] = disposal.date.split('-').map(Number)
  const rest = years.find((v) => v.year === y)?.closingBookValue
  return rest === undefined
    ? undefined
    : {
        year: y,
        text: `${m}月${d}日の${disposalLabel(disposal.kind, kind)}で、残りの${yen(rest)}を帳簿から外しました`,
      }
}

function Disposal({ asset }: { asset: FixedAssetView }) {
  const { readOnly } = useWorkspace()
  const { kind, date, price, gain } = asset.disposal!
  const advice = gainAdvice(gain, asset.kind)
  return (
    <Callout
      actions={
        !readOnly &&
        asset.lock === 'disposed' && (
          <button
            type="button"
            className="btn btn-sm"
            onClick={() =>
              void attempt(
                () => api.undoDisposal(asset.id),
                `${disposalLabel(kind, asset.kind)}の記録を取り消しました`,
              )
            }
          >
            取り消す
          </button>
        )
      }
    >
      {slashDate(date)} に{price !== null && `${yen(price)}で`}
      {disposalLabel(kind, asset.kind)}しました。
      {gain !== null &&
        (gain >= 0
          ? `帳簿価額との差は、${yen(gain)}のもうけです。`
          : `帳簿価額との差は、${yen(-gain)}の損です。`)}
      {advice}
    </Callout>
  )
}

/** 任意償却の資産で、見ている年度に経費にする額。 */
function ChosenAmount({ asset }: { asset: FixedAssetView }) {
  const { year, readOnly } = useWorkspace()
  const rest = asset.openingBookValue
  const save = (amount: number) => attempt(() => api.setAssetAmount(asset.id, amount))
  return (
    <Panel title={`${year.year}年に経費にする額`} note={`残り${yen(rest)}から、好きな額だけ`}>
      <span className="with-suffix">
        <SavedMoney
          aria-label={`${year.year}年に経費にする額`}
          style={{ flex: 'none', width: 160 }}
          disabled={readOnly || rest === 0}
          placeholder="0"
          value={asset.current?.depreciationAmount || null}
          onSave={(amount) => save(amount ?? 0)}
        />
        円
        {!readOnly && rest > 0 && asset.current?.depreciationAmount !== rest && (
          <button type="button" className="btn btn-sm" onClick={() => void save(rest)}>
            残り全部
          </button>
        )}
      </span>
    </Panel>
  )
}

function Facts({ asset }: { asset: FixedAssetView }) {
  const area = asset.kind === 'building'
  const deferred = asset.kind === 'deferred'
  const prepaid = asset.kind === 'prepaid'
  const rows: [label: string, value: React.ReactNode][] = [
    [
      deferred ? '金額' : prepaid ? '払った額' : '取得価額',
      <Money key="cost" v={asset.acquisitionCost} unit />,
    ],
    [
      deferred ? '開業した日' : prepaid ? '払った日' : '取得日',
      asset.acquiredDate ? slashDate(asset.acquiredDate) : '—',
    ],
    ['使い始めた日', asset.businessStartDate && slashDate(asset.businessStartDate)],
    ['勘定科目', asset.accountName ?? '未設定'],
    ['償却のしかた', methodText(asset)],
    ['事業で使う割合', asset.businessUseRatio < 100 && `${asset.businessUseRatio}%`],
    [
      area ? '面積' : '数量',
      asset.quantityOrArea !== 1 && `${asset.quantityOrArea.toLocaleString()}${area ? '㎡' : ''}`,
    ],
    ['管理番号', asset.managementNo],
    [
      '引き継いだ残高',
      asset.opening && `${asset.opening.year - 1}年末に${yen(asset.opening.bookValue)}`,
    ],
  ]
  const used = usedText(asset)
  return (
    <Panel title="資産の内容">
      <dl className="kv">
        {rows
          .filter(([, value]) => value)
          .map(([label, value]) => (
            <Fragment key={label}>
              <dt>{label}</dt>
              <dd>{value}</dd>
            </Fragment>
          ))}
      </dl>
      {used && <p className="small sub asset-note">{used}</p>}
      {asset.privateUse && (
        <p className="small sub asset-note">
          家で使っていた物を事業に回しました。使っていた分を引いた残りから償却しています。
        </p>
      )}
      {asset.note && <p className="small sub asset-note">{asset.note}</p>}
    </Panel>
  )
}

function Entries({ asset, entries }: { asset: FixedAssetView; entries: AssetSchedule['entries'] }) {
  const [opened, setOpened] = useState<number | null>(null)
  /** 作った仕訳の摘要は「減価償却 名称」の形なので、名称を除く。 */
  const labelOf = ({ source, description }: AssetSchedule['entries'][number]) =>
    ['depreciation', 'retirement', 'sale'].includes(source)
      ? description?.replace(asset.name, '').trim() || sourceLabel(source)
      : asset.kind === 'prepaid'
        ? '払った仕訳'
        : '買った仕訳'
  return (
    <Panel title="仕訳" flush>
      {entries.length === 0 ? (
        <p className="panel-body muted">まだありません</p>
      ) : (
        <ul className="amounts">
          {entries.map((e) => (
            <li key={e.id}>
              <span className="muted num">{slashDate(e.date)}</span>
              <button
                type="button"
                className="plain cover grow ellipsis"
                onClick={() => setOpened(e.id)}
              >
                {labelOf(e)}
              </button>
              <Money v={e.amount} />
            </li>
          ))}
        </ul>
      )}
      {opened !== null && (
        <EntryDrawer
          id={opened}
          ids={entries.map((e) => e.id)}
          onMove={setOpened}
          onClose={() => setOpened(null)}
        />
      )}
    </Panel>
  )
}
