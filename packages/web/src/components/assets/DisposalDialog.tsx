import { useMemo, useState } from 'react'
import {
  api,
  type DisposalInput,
  type DisposalKind,
  type DisposalPreview,
  type FixedAssetView,
} from '../../api.js'
import { disposalLabel, gainAdvice } from '../../lib/assets.js'
import { todayIso } from '../../lib/date.js'
import { yen } from '../../lib/format.js'
import { accountOptions, parseAccountKey, useMasters } from '../../lib/masters.js'
import { usePaused, useQuery } from '../../lib/query.js'
import { Combo, DateInput, MoneyInput, type ComboOption } from '../../ui/inputs.js'
import { Callout, Field, Seg } from '../../ui/layout.js'
import { attempt, Dialog, toast } from '../../ui/overlay.js'
import { useProblems } from '../../ui/problems.js'
import { useDefaultDate } from '../EntryForm.js'
import { PlannedSlip } from '../PlannedSlip.js'

const KINDS: readonly { value: DisposalKind; label: string }[] = [
  { value: 'retirement', label: '捨てた・壊れた（除却）' },
  { value: 'sale', label: '売った（売却）' },
]
/** 口座のほかに、代金の行き先になる科目。 */
const OTHER_PLACES: Record<string, string> = {
  未収金: 'まだ受け取っていない（未収金）',
  未払金: '下取りで、次に買う物の代金から引かれる（未払金）',
  事業主貸: '個人の口座で受け取った（事業主貸）',
}

/** 除却・売却を記録する。入る仕訳を、記録する前に見せる。 */
export function DisposalDialog({ asset, onClose }: { asset: FixedAssetView; onClose: () => void }) {
  const [kind, setKind] = useState<DisposalKind>('retirement')
  const [date, setDate] = useState(useDefaultDate(todayIso()))
  const [price, setPrice] = useState<number | null>(null)
  const [place, setPlace] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const places = usePlaces()

  /** 礼金・権利金は、借りるのをやめたときに残りを経費にする。 */
  const prepaid = asset.kind === 'prepaid'
  const sale = kind === 'sale'
  const input: DisposalInput | null =
    !date || (sale && !(price && place))
      ? null
      : { kind, date, ...(sale && place && { price, ...parseAccountKey(place) }) }
  const asked = usePaused(input)
  const query = useQuery(`disposal/${asset.id}`, asked, () =>
    asked ? api.previewDisposal(asset.id, asked) : Promise.resolve(null),
  )
  const preview = input && query.data

  const problems = useProblems({
    date: !date && '日付を入れてください',
    price: sale && !price && '代金を入れてください。代金が無ければ、「捨てた・壊れた」にします',
    place: sale && !place && '代金の行き先を選んでください',
  })
  const save = async () => {
    if (busy || problems.stop() || !input) return
    setBusy(true)
    const done = await attempt(() => api.disposeAsset(asset.id, input))
    setBusy(false)
    if (!done) return
    onClose()
    toast(`「${asset.name}」の${disposalLabel(kind, asset.kind)}を記録しました`, {
      label: '元に戻す',
      onSelect: () => void attempt(() => api.undoDisposal(asset.id), '記録を取り消しました'),
    })
  }
  return (
    <Dialog
      title={prepaid ? `「${asset.name}」の契約が終わった` : `「${asset.name}」を手放した`}
      onClose={onClose}
      foot={
        <>
          <button type="button" className="btn" onClick={onClose}>
            キャンセル
          </button>
          <button
            type="submit"
            form="disposal"
            className="btn btn-primary"
            disabled={busy || query.error !== ''}
          >
            記録する
          </button>
        </>
      }
    >
      <form
        ref={problems.form}
        id="disposal"
        className="stack"
        onSubmit={(e) => {
          e.preventDefault()
          void save()
        }}
      >
        {!prepaid && <Seg label="手放し方" value={kind} options={KINDS} onChange={setKind} />}
        <div className="grid-2">
          <Field
            label={
              prepaid
                ? '借りるのをやめた日'
                : sale
                  ? '売った日（引き渡した日）'
                  : '捨てた日・壊れた日'
            }
            error={problems.of('date')}
          >
            <DateInput data-autofocus value={date} onChange={setDate} />
          </Field>
          {sale && (
            <Field label="売った代金（税込）" error={problems.of('price')}>
              <span className="with-suffix">
                <MoneyInput value={price} onChange={setPrice} />円
              </span>
            </Field>
          )}
          {sale && (
            <div className="wide">
              <Field label="代金の行き先" error={problems.of('place')}>
                <Combo
                  value={place}
                  options={places}
                  placeholder="受け取った口座"
                  onChange={setPlace}
                />
              </Field>
            </div>
          )}
        </div>
        {query.error ? (
          <Callout kind="warn">{query.error}</Callout>
        ) : preview ? (
          <Outcome asset={asset} preview={preview} sale={sale} />
        ) : (
          <p className="muted">代金と行き先を入れると、入る仕訳と、帳簿価額との差が出ます。</p>
        )}
      </form>
    </Dialog>
  )
}

function usePlaces(): ComboOption[] {
  const masters = useMasters()
  return useMemo(() => {
    const accounts = accountOptions(masters, (a) => a.category === '現金及び預金')
    const others = masters.accounts
      .filter((a) => a.name in OTHER_PLACES)
      .map((a) => ({
        key: String(a.id),
        label: OTHER_PLACES[a.name],
        search: `${a.name} ${OTHER_PLACES[a.name]}`,
      }))
    return [...accounts, ...others]
  }, [masters])
}

function Outcome({
  asset,
  preview: { current, bookValue, gain, taxable, entries },
  sale,
}: {
  asset: FixedAssetView
  preview: DisposalPreview
  sale: boolean
}) {
  const advice = gainAdvice(gain, asset.kind)
  const lumpSum = asset.depreciationMethod === 'lump_sum'
  return (
    <div className="stack">
      <p>
        {lumpSum
          ? `一括償却の資産は、手放しても3年の償却をそのまま続けます。${sale ? '代金は事業の収入（雑収入）になります。' : '帳簿に入れる仕訳はありません。'}`
          : [
              current && current.depreciationAmount > 0
                ? `${asset.kind === 'prepaid' ? 'やめた' : '手放した'}月までの${current.months}か月分を償却すると、残りの帳簿価額は${yen(bookValue)}です。`
                : `帳簿価額は${yen(bookValue)}です。`,
              gain === null
                ? bookValue > 0 &&
                  `この額が、固定資産除却損として経費になります${asset.businessUseRatio < 100 ? `（家事分の${100 - asset.businessUseRatio}%を除く）` : ''}。`
                : gain >= 0
                  ? `代金との差は、${yen(gain)}のもうけです。`
                  : `代金との差は、${yen(-gain)}の損です。`,
            ]
              .filter(Boolean)
              .join('')}
      </p>
      {advice && <Callout kind="info">{advice}</Callout>}
      {taxable && (
        <p className="small sub">
          代金の
          {taxable.amount < (entries.at(-1)?.lines[0]?.amount ?? 0)
            ? 'うち事業で使っていた分の'
            : ''}
          {yen(taxable.amount)}は、消費税がかかる売上です（{taxable.label}）。
        </p>
      )}
      {entries.length > 0 && (
        <div>
          <h3>入る仕訳</h3>
          {entries.map((e, i) => (
            <PlannedSlip key={i} {...e} />
          ))}
        </div>
      )}
    </div>
  )
}
