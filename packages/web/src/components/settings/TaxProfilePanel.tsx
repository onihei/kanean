import { useState } from 'react'
import { api, type BusinessCategory, type TaxProfile, type TaxProfilePatch } from '../../api.js'
import { BUSINESS_CATEGORIES } from '../../lib/labels.js'
import { useQuery } from '../../lib/query.js'
import { useWorkspace } from '../../lib/workspace.js'
import { formatHash } from '../../nav/route.js'
import { DateInput } from '../../ui/inputs.js'
import { Loaded, Panel, Seg } from '../../ui/layout.js'
import { attempt, toast } from '../../ui/overlay.js'
import { SettingRow } from './layout.js'

const FILING_TYPES = [
  { value: 'blue', label: '青色申告' },
  { value: 'white', label: '白色申告' },
] as const
const TAX_METHODS = [
  { value: 'simplified', label: '簡易課税' },
  { value: 'general', label: '一般課税' },
  { value: 'exempt', label: '免税' },
] as const
const TAX_METHOD_NOTES: Record<TaxProfile['taxMethod'], string> = {
  simplified:
    '売上の消費税から、事業の種類ごとに決まった割合を引いて納めます。前々年の課税売上高が5,000万円以下で、届出を出しているときの計算です。',
  general: '一般課税の納税額は計算できません。仕訳・決算書・所得税はそのまま使えます。',
  exempt: '消費税の申告はありません。',
}
const PERIODS = [
  { value: 'whole', label: '1年を通して' },
  { value: 'part', label: '年の途中から' },
] as const
/** みなし仕入率（%）。 */
const DEEMED_RATES: Record<BusinessCategory, number> = { 1: 90, 2: 80, 3: 70, 4: 60, 5: 50, 6: 40 }
const CATEGORIES = Object.keys(DEEMED_RATES).map(Number) as BusinessCategory[]
/** 2割特例・3割特例が使える最後の年分。 */
const LAST_SPECIAL_YEAR = 2028

const labelOf = <T extends string>(options: readonly { value: T; label: string }[], value: T) =>
  options.find((o) => o.value === value)?.label ?? value
const categoryText = (category: BusinessCategory): string =>
  `第${category}種　${BUSINESS_CATEGORIES[category]}（${DEEMED_RATES[category]}%）`
const dayOf = (iso: string): string => `${Number(iso.slice(5, 7))}月${Number(iso.slice(8))}日`
/** その年分で使える、インボイスの登録で課税事業者になった人の特例。無ければ null。 */
const reliefName = (year: number, { taxMethod }: TaxProfile): '2割特例' | '3割特例' | null =>
  taxMethod === 'exempt' || year > LAST_SPECIAL_YEAR ? null : year <= 2026 ? '2割特例' : '3割特例'

const useReliefApplied = (): boolean =>
  useQuery('consumptionTaxReturn', null, api.consumptionTaxReturn).data?.specialRelief?.applied ??
  false

/** 見ている年度の、所得税と消費税の申告のしかた。次の年度は、前の年度と同じ内容で始まる。 */
export function TaxProfilePanel() {
  const { year, readOnly } = useWorkspace()
  const query = useQuery('taxProfile', null, api.taxProfile)
  return (
    <Panel
      title={`${year.year}年分の申告のしかた`}
      note={
        readOnly
          ? '締めた年度なので、変えられません'
          : '年度ごとに選びます。次の年度は、同じ内容で始まります'
      }
      flush
    >
      <Loaded query={query}>
        {(profile) =>
          profile && (readOnly ? <Decided profile={profile} /> : <Choices profile={profile} />)
        }
      </Loaded>
    </Panel>
  )
}

/** 締めた年度で、どう申告することにしていたか。 */
function Decided({ profile }: { profile: TaxProfile }) {
  const { year } = useWorkspace()
  const { filingType, taxMethod, taxBusinessCategory, taxableFrom } = profile
  const applied = useReliefApplied()
  const relief = reliefName(year.year, profile)
  const rows: [string, string][] = [
    ['所得税', labelOf(FILING_TYPES, filingType)],
    ['消費税', labelOf(TAX_METHODS, taxMethod)],
  ]
  if (taxMethod === 'simplified')
    rows.push([
      '事業の種類',
      taxBusinessCategory === null ? '選んでいません' : categoryText(taxBusinessCategory),
    ])
  if (taxMethod !== 'exempt')
    rows.push([
      '消費税を納める期間',
      taxableFrom === null ? '1年を通して' : `${dayOf(taxableFrom)}から`,
    ])
  if (relief) rows.push([relief, applied ? '使う' : '使わない'])
  return rows.map(([title, value]) => (
    <SettingRow key={title} title={title}>
      <span>{value}</span>
    </SettingRow>
  ))
}

/** インボイスの登録で課税事業者になった人の特例。税額を比べて選ぶので、消費税の画面へ案内する。 */
function SpecialRelief({ name }: { name: string }) {
  const applied = useReliefApplied()
  return (
    <SettingRow
      title={name}
      note={`インボイスの登録で課税事業者になった人は、売上の消費税の${name.slice(0, 2)}だけを納める計算を選べます。届出は要りません。`}
    >
      <div className="row">
        <b>{applied ? '使う' : '使わない'}</b>
        <a className="btn btn-sm" href={formatHash({ tab: 'tax' })}>
          税額を比べて選ぶ
        </a>
      </div>
    </SettingRow>
  )
}

function Choices({ profile }: { profile: TaxProfile }) {
  const { year } = useWorkspace()
  const { filingType, taxMethod, taxBusinessCategory, taxableFrom } = profile
  const relief = reliefName(year.year, profile)
  /** 「途中から」を選んだが、まだ日付を入れていない。 */
  const [asking, setAsking] = useState(false)
  /** 選び直す。税額の前提が変わるので、すぐ戻せるようにしておく。 */
  const choose = async (patch: TaxProfilePatch, done: string) => {
    if (!(await attempt(() => api.updateTaxProfile(patch)))) return
    setAsking(false)
    toast(`${year.year}年分を${done}にしました`, {
      label: '元に戻す',
      key: 'taxProfile',
      onSelect: () => void attempt(() => api.updateTaxProfile(profile)),
    })
  }
  const partial = taxableFrom !== null || asking
  return (
    <>
      <SettingRow
        title="所得税"
        note={
          filingType === 'blue'
            ? '青色申告の承認を受けている年に選びます。'
            : '収支内訳書に書く金額は、決算書と確定申告の画面に出ます。様式の PDF は作れません。'
        }
      >
        <Seg
          label="所得税の申告"
          value={filingType}
          options={FILING_TYPES}
          onChange={(next) =>
            void choose({ filingType: next }, `「${labelOf(FILING_TYPES, next)}」`)
          }
        />
      </SettingRow>
      <SettingRow title="消費税" note={TAX_METHOD_NOTES[taxMethod]}>
        <Seg
          label="消費税の計算方法"
          value={taxMethod}
          options={TAX_METHODS}
          onChange={(next) => void choose({ taxMethod: next }, `「${labelOf(TAX_METHODS, next)}」`)}
        />
      </SettingRow>
      {taxMethod === 'simplified' && (
        <SettingRow
          title="事業の種類"
          note="売上のうち、別の種類にあたるものは仕訳の税区分で指定します。"
        >
          <select
            aria-label="事業の種類"
            value={taxBusinessCategory ?? ''}
            aria-invalid={taxBusinessCategory === null || undefined}
            onChange={(e) => {
              const next = Number(e.target.value) as BusinessCategory
              void choose({ taxBusinessCategory: next }, `「第${next}種」`)
            }}
          >
            {taxBusinessCategory === null && <option value="">選んでください</option>}
            {CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {categoryText(c)}
              </option>
            ))}
          </select>
        </SettingRow>
      )}
      {taxMethod !== 'exempt' && (
        <SettingRow
          title="消費税を納める期間"
          note={
            partial
              ? 'その日からの売上だけで、消費税を計算します。'
              : '年の途中でインボイスの登録をして課税事業者になった年は、「年の途中から」にします。'
          }
        >
          <div className="row">
            {partial && (
              <DateInput
                style={{ width: 130 }}
                aria-label="課税事業者になった日"
                placeholder="登録した日"
                base={year.startDate}
                value={taxableFrom ?? ''}
                onChange={(date) =>
                  date &&
                  date !== taxableFrom &&
                  void choose({ taxableFrom: date }, `${dayOf(date)}からの計算`)
                }
              />
            )}
            <Seg
              label="消費税を納める期間"
              value={partial ? 'part' : 'whole'}
              options={PERIODS}
              onChange={(next) => {
                if (next === 'part') setAsking(true)
                else if (taxableFrom === null) setAsking(false)
                else void choose({ taxableFrom: null }, '1年を通しての計算')
              }}
            />
          </div>
        </SettingRow>
      )}
      {relief && <SpecialRelief name={relief} />}
      <p className="panel-note muted">
        帳簿は、消費税を含めた金額でつけます（税込経理）。
        {filingType === 'blue' && (
          <a href={formatHash({ tab: 'statement' })}>青色申告特別控除の条件を選ぶ</a>
        )}
      </p>
    </>
  )
}
