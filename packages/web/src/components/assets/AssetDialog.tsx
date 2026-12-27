import { useMemo, useState } from 'react'
import { assetKindOf, yen as toYen } from '@kanean/shared'
import {
  api,
  type AssetCandidate,
  type AssetPreview,
  type AssetPreviewInput,
  type DepreciationMethod,
  type FixedAssetView,
} from '../../api.js'
import {
  ASSET_PRESETS,
  commonRefusal,
  guessPresets,
  isAssetAccount,
  METHOD_CAUTIONS,
  METHOD_NOTES,
  methodLabel,
  nextManagementNo,
  usesLife,
  PREPAID_YEARS,
  USEFUL_LIFE_TABLE,
  type AssetPreset,
} from '../../lib/assets.js'
import { todayIso } from '../../lib/date.js'
import { yen } from '../../lib/format.js'
import { searchTarget } from '../../lib/kana.js'
import { useMasters } from '../../lib/masters.js'
import { usePaused, useQuery } from '../../lib/query.js'
import { useWorkspace } from '../../lib/workspace.js'
import {
  Combo,
  DateInput,
  DecimalInput,
  MoneyInput,
  MonthInput,
  type ComboOption,
} from '../../ui/inputs.js'
import { Callout, Field } from '../../ui/layout.js'
import { Money } from '../../ui/Money.js'
import { attempt, Dialog, toast } from '../../ui/overlay.js'
import { useProblems } from '../../ui/problems.js'
import { useDefaultDate } from '../EntryForm.js'
import { AssetRules } from './AssetRules.js'
import { BriefYears } from './PlannedYears.js'

/** 登録の入力。null は、決めていない（種類や償却のしかたから決まる）。 */
interface AssetForm {
  name: string
  preset: AssetPreset | null
  accountId: number | null
  /** 耐用年数。中古なら、新品としての年数。 */
  life: number | null
  rate: number | null
  cost: number | null
  quantity: number | null
  acquired: string
  /** 使い始めた日。空なら取得日と同じ。 */
  start: string
  used: boolean
  firstUsedMonth: string
  privateUse: boolean
  /** 事業主借から受け入れる仕訳も入れる。null は、入っていなさそうなら入れる。 */
  intake: boolean | null
  ratio: number | null
  /** 前の帳簿から引き継ぐ未償却残高。 */
  opening: number | null
  method: DepreciationMethod | null
  /** 任意償却で、今年償却する額。 */
  chosenAmount: number | null
  /** null は、次の番号を付ける。 */
  managementNo: string | null
  note: string
}

const BLANK: AssetForm = {
  name: '',
  preset: null,
  accountId: null,
  life: null,
  rate: null,
  cost: null,
  quantity: 1,
  acquired: '',
  start: '',
  used: false,
  firstUsedMonth: '',
  privateUse: false,
  intake: null,
  ratio: 100,
  opening: null,
  method: null,
  chosenAmount: null,
  managementNo: null,
  note: '',
}

const formOfAsset = (a: FixedAssetView): AssetForm => ({
  ...BLANK,
  name: a.name,
  accountId: a.accountId,
  life: a.legalLife ?? a.usefulLife,
  rate: a.depreciationRate,
  cost: a.acquisitionCost,
  quantity: a.quantityOrArea,
  acquired: a.acquiredDate ?? '',
  start: a.businessStartDate ?? '',
  used: a.firstUsedMonth !== null,
  firstUsedMonth: a.firstUsedMonth ?? '',
  privateUse: a.privateUse,
  ratio: a.businessUseRatio,
  opening: a.opening?.bookValue ?? null,
  method:
    a.depreciationMethod in METHOD_NOTES ? (a.depreciationMethod as DepreciationMethod) : null,
  managementNo: a.managementNo ?? '',
  note: a.note ?? '',
})

/** 仕訳を入れた購入から始める。固定資産の科目に入れてあれば、その科目を引き継ぐ。 */
const formOfPurchase = (c: AssetCandidate): AssetForm => ({
  ...BLANK,
  name: c.description ?? '',
  cost: c.amount,
  acquired: c.date,
  accountId: c.kind === 'asset' ? c.accountId : null,
  method: c.accountName === LUMP_SUM_ACCOUNT ? 'lump_sum' : null,
})

const LUMP_SUM_ACCOUNT = '一括償却資産'

const PRESET_OPTIONS: readonly ComboOption[] = ASSET_PRESETS.map((p) => ({
  key: p.label,
  label: p.label,
  hint: p.life === null ? undefined : `${p.life}年`,
  search: searchTarget(p.label, p.account),
}))
const yearOf = (iso: string): number => Number(iso.slice(0, 4))

/** 固定資産を台帳に入れる・直す。左で物のことを答えると、右に選べる償却のしかたと年ごとの経費が出る。 */
export function AssetDialog({
  asset,
  purchase,
  onClose,
}: {
  asset?: FixedAssetView
  purchase?: AssetCandidate
  onClose: () => void
}) {
  const { year, years } = useWorkspace()
  const masters = useMasters()
  const base = useDefaultDate(todayIso())
  const [form, setForm] = useState<AssetForm>(() =>
    asset ? formOfAsset(asset) : purchase ? formOfPurchase(purchase) : BLANK,
  )
  const [busy, setBusy] = useState(false)
  const patch = (p: Partial<AssetForm>) => setForm((f) => ({ ...f, ...p }))

  // 種類は名称から見当を付ける。1つに決まればそれを使い、いくつかあれば選んでもらう。
  const guesses = asset || form.preset ? [] : guessPresets(form.name)
  const preset = form.preset ?? (guesses.length === 1 ? guesses[0] : null)
  const accountNamed = (name: string | undefined) =>
    masters.accounts.find((a) => a.name === name)?.id ?? null
  const accountId = form.accountId ?? accountNamed(preset?.account)
  const life = form.life ?? preset?.life ?? null
  const register = useQuery('assetRegister', null, api.assetRegister).data
  const managementNo = form.managementNo ?? nextManagementNo(register?.assets ?? [])
  const start = form.start || form.acquired
  const firstYear = yearOf(years[0].startDate)
  /** この帳簿を始める前から使っている物は、前の年の決算書から残高を引き継ぐ。 */
  const carried = start !== '' && yearOf(start) < firstYear && !form.privateUse

  const input: AssetPreviewInput | null =
    form.cost && form.acquired
      ? {
          name: form.name,
          accountId,
          acquisitionCost: form.cost,
          acquiredDate: form.acquired,
          businessStartDate: form.start || null,
          depreciationMethod: form.method,
          usefulLife: form.used ? null : life,
          depreciationRate: form.rate,
          firstUsedMonth: (form.used && form.firstUsedMonth) || null,
          legalLife: form.used ? life : null,
          businessUseRatio: form.ratio ?? 100,
          privateUse: form.privateUse,
          opening:
            carried && form.opening !== null
              ? { year: asset?.opening?.year ?? firstYear, bookValue: toYen(form.opening) }
              : null,
          quantityOrArea: form.quantity ?? 1,
          managementNo,
          note: form.note,
        }
      : null
  // 名称やメモは試算に関わらないので、打っても計算し直さない。
  const asked = usePaused(input && { ...input, name: '', managementNo: null, note: null })
  const query = useQuery('assetPreview', { id: asset?.id, asked }, () =>
    asked ? api.previewAsset(asked, asset?.id) : Promise.resolve(null),
  )
  const result = (input && query.data) || null
  const preview = result && 'methods' in result ? result : null
  const chosen = preview?.methods.some((m) => m.method === form.method && !m.refused)
    ? form.method
    : (preview?.method ?? null)
  const refusal = preview && !asset ? commonRefusal(preview) : null
  const savedAccountId =
    chosen === 'lump_sum' ? (form.accountId ?? accountNamed(LUMP_SUM_ACCOUNT)) : accountId
  const account = masters.accounts.find((a) => a.id === savedAccountId)
  const kind = account && assetKindOf(account)
  const area = kind === 'building'
  /** 開業費など。物ではないので、数量も耐用年数も無い。 */
  const deferred = kind === 'deferred'
  /** 礼金・権利金など。払った額を、決まった年数で割る。 */
  const prepaid = kind === 'prepaid'
  const thing = !deferred && !prepaid
  /** 台帳より帳簿のほうが多ければ、買った仕訳はもう入っている。 */
  const check = register?.checks.find((c) => c.accountId === savedAccountId)
  const onBooks =
    check !== undefined && form.cost !== null && check.books - check.register >= form.cost
  const canIntake =
    !asset &&
    !purchase &&
    start !== '' &&
    yearOf(form.privateUse ? start : form.acquired) >= firstYear
  const intake = canIntake && (form.intake ?? (form.privateUse || (!thing && !onBooks)))

  const locked = asset !== undefined && asset.lock !== null
  const lockedRatio = asset?.lock === 'disposed'
  /** 買った仕訳の額・日付・科目。償却していなくても、締めた年度のものは直せない。 */
  const bought = locked || (asset?.closedPurchaseYear ?? null) !== null
  const assetAccounts = useMemo(
    () =>
      masters.accounts.filter(isAssetAccount).map((a) => ({
        key: String(a.id),
        label: a.name,
        search: searchTarget(a.name, a.searchKey),
      })),
    [masters],
  )

  /** 任意償却で、まだ経費にしていない額。 */
  const rest = (carried ? form.opening : null) ?? form.cost ?? 0
  const lifeMissing =
    life === null &&
    !deferred &&
    result !== null &&
    (preview === null || (chosen !== null && usesLife(chosen)))
  const problems = useProblems({
    name: !form.name.trim() && '名称を入れてください',
    cost: !form.cost && `${deferred ? '金額' : prepaid ? '払った額' : '取得価額'}を入れてください`,
    acquired:
      !form.acquired &&
      `${deferred ? '開業した日' : prepaid ? '払った日' : '取得日'}を入れてください`,
    start: thing && form.start && form.start < form.acquired ? '取得日より前になっています' : null,
    account: savedAccountId === null && '勘定科目を選んでください',
    life: lifeMissing && `${prepaid ? '年数' : '耐用年数'}を入れてください`,
    firstUsedMonth:
      thing && form.used && !form.firstUsedMonth && '最初に使われた年月を入れてください',
    chosenAmount:
      chosen === 'voluntary' && (form.chosenAmount ?? 0) > rest && `残りの${yen(rest)}までです`,
  })

  const save = async () => {
    if (busy || problems.stop() || !input) return
    setBusy(true)
    let id = asset?.id
    const saved = await attempt(async () => {
      // 打ち終わってすぐ保存すると、右の試算がまだ古いことがあるので、しかたを確かめ直す。
      const checked = await api.previewAsset(input, id)
      if ('problem' in checked) throw new Error(checked.problem)
      const final = { ...input, depreciationMethod: checked.method, accountId: savedAccountId }
      if (id === undefined)
        id = await api.createAsset(final, {
          purchase: purchase && { entryId: purchase.entryId, lineNo: purchase.lineNo },
          bookIntake: intake,
        })
      else await api.updateAsset(id, final)
    })
    setBusy(false)
    if (!saved || id === undefined) return
    onClose()
    toast(asset ? '保存しました' : `「${form.name.trim()}」を台帳に追加しました`)
    if (chosen === 'voluntary' && form.chosenAmount)
      await attempt(() => api.setAssetAmount(id!, form.chosenAmount!))
  }

  return (
    <Dialog
      variant="modal wide"
      title={asset ? '固定資産を直す' : purchase ? 'この購入を台帳に追加' : '固定資産を追加'}
      onClose={onClose}
      foot={
        <>
          <button type="button" className="btn" onClick={onClose}>
            キャンセル
          </button>
          <button
            type="submit"
            form="fixed-asset"
            className="btn btn-primary"
            disabled={busy || refusal !== null}
          >
            {asset ? '保存' : '追加'}
          </button>
        </>
      }
    >
      <div className="form-with-result">
        <form
          ref={problems.form}
          id="fixed-asset"
          className="grid-2 asset-form"
          onSubmit={(e) => {
            e.preventDefault()
            void save()
          }}
        >
          {bought && (
            <div className="wide">
              <Callout>
                {asset?.lock === 'disposed'
                  ? '手放した資産です。値段や償却のしかたを直すときは、先に除却・売却を取り消してください。'
                  : locked
                    ? '締めた年度で償却しているので、値段や償却のしかたは変えられません。名称・数量・事業で使う割合・メモは直せます。'
                    : `買った仕訳が締めた${asset?.closedPurchaseYear}年度にあるので、値段・取得日・科目は変えられません。`}
              </Callout>
            </div>
          )}
          <div className="wide">
            <Field label="名称" error={problems.of('name')}>
              <input
                data-autofocus
                value={form.name}
                placeholder="例 ノートパソコン（MacBook Pro 14インチ）"
                onFocus={(e) => e.currentTarget.select()}
                onChange={(e) => patch({ name: e.target.value })}
              />
            </Field>
          </div>
          {!bought && (
            <div className="wide">
              <Field label="種類">
                <Combo
                  value={preset?.label ?? null}
                  options={PRESET_OPTIONS}
                  placeholder="例 パソコン、普通自動車"
                  onChange={(label) =>
                    patch({
                      preset: ASSET_PRESETS.find((p) => p.label === label) ?? null,
                      accountId: null,
                      life: null,
                    })
                  }
                />
              </Field>
              <div className="chips guesses">
                {guesses.length > 1
                  ? guesses.map((g) => (
                      <button
                        key={g.label}
                        type="button"
                        className="chip small"
                        onClick={() => patch({ preset: g, accountId: null, life: null })}
                      >
                        {g.label} <span className="muted">{g.life}年</span>
                      </button>
                    ))
                  : guesses.length === 1
                    ? '名称から選びました。違っていたら選び直してください'
                    : !preset && '選ぶと、科目と耐用年数が入ります'}
              </div>
            </div>
          )}
          <Field
            label={deferred ? '金額（税込）' : prepaid ? '払った額（税込）' : '取得価額（税込）'}
            error={problems.of('cost')}
            hint={
              bought
                ? undefined
                : deferred
                  ? '開業の準備に使った分の合計'
                  : prepaid
                    ? '返ってこない分だけ。敷金・保証金は入れません'
                    : '配送や設置の代金も足します'
            }
          >
            <span className="with-suffix">
              <MoneyInput
                value={form.cost}
                disabled={bought}
                onChange={(cost) => patch({ cost })}
              />
              円
            </span>
          </Field>
          {thing && (
            <Field
              label={area ? '面積（㎡）' : '数量'}
              hint={
                form.cost && form.quantity && form.quantity > 1 && !area
                  ? `1つ ${yen(Math.floor(form.cost / form.quantity))}`
                  : undefined
              }
            >
              <DecimalInput
                value={form.quantity}
                digits={2}
                onChange={(quantity) => patch({ quantity })}
              />
            </Field>
          )}
          <Field
            label={deferred ? '開業した日' : prepaid ? '払った日' : '取得日'}
            error={problems.of('acquired')}
          >
            <DateInput
              value={form.acquired}
              base={base}
              disabled={bought}
              onChange={(acquired) => patch({ acquired })}
            />
          </Field>
          {thing && (
            <Field label="使い始めた日" error={problems.of('start')}>
              <DateInput
                value={form.start}
                base={form.acquired || base}
                disabled={locked}
                placeholder={form.privateUse ? '事業で使い始めた日' : '取得日と同じ'}
                onChange={(date) => patch({ start: date })}
              />
            </Field>
          )}
          <Field label="勘定科目" error={problems.of('account')}>
            <Combo
              value={savedAccountId === null ? null : String(savedAccountId)}
              options={assetAccounts}
              disabled={bought && asset?.accountId !== null}
              onChange={(key) => patch({ accountId: key === null ? null : Number(key) })}
            />
          </Field>
          {!deferred && (
            <Field
              label={
                <span className="row between">
                  {prepaid ? '何年で経費にするか' : form.used ? '新品の耐用年数' : '耐用年数'}
                  <a
                    href={prepaid ? PREPAID_YEARS : USEFUL_LIFE_TABLE}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {prepaid ? '国税庁の説明' : '国税庁の表'}
                  </a>
                </span>
              }
              error={problems.of('life')}
              hint={
                prepaid &&
                !locked &&
                'ふつうは5年。契約が5年より短く、更新のたびに払うなら、契約の年数'
              }
            >
              <span className="with-suffix">
                <DecimalInput
                  value={life}
                  digits={0}
                  disabled={locked}
                  onChange={(typed) => patch({ life: typed, rate: null })}
                />
                年
              </span>
            </Field>
          )}
          {!locked && thing && (
            <div className="wide stack tight">
              <label className="check">
                <input
                  type="checkbox"
                  checked={form.used}
                  onChange={(e) => patch({ used: e.target.checked })}
                />
                中古で買った
              </label>
              {form.used && (
                <div className="nested">
                  <Field
                    label="最初に使われた年月"
                    error={problems.of('firstUsedMonth')}
                    hint="車なら、車検証の「初度登録年月」です"
                  >
                    <MonthInput
                      value={form.firstUsedMonth}
                      onChange={(firstUsedMonth) => patch({ firstUsedMonth })}
                    />
                  </Field>
                </div>
              )}
              <label className="check">
                <input
                  type="checkbox"
                  checked={form.privateUse}
                  onChange={(e) => patch({ privateUse: e.target.checked })}
                />
                家で使っていた物を、事業で使い始めた
              </label>
              {canIntake && (
                <label className={form.privateUse ? 'check nested' : 'check'}>
                  <input
                    type="checkbox"
                    checked={intake}
                    onChange={(e) => patch({ intake: e.target.checked })}
                  />
                  {form.privateUse
                    ? '帳簿に受け入れる仕訳（事業主借）も入れる'
                    : '個人のお金で買ったので、買った仕訳（事業主借）も入れる'}
                </label>
              )}
            </div>
          )}
          {!thing && canIntake && (
            <label className="check wide">
              <input
                type="checkbox"
                checked={intake}
                onChange={(e) => patch({ intake: e.target.checked })}
              />
              個人のお金で払ったので、事業主借の仕訳も入れる
            </label>
          )}
          {!deferred && (
            <Field label="事業で使う割合">
              <span className="with-suffix">
                <DecimalInput
                  value={form.ratio}
                  digits={0}
                  disabled={lockedRatio}
                  onChange={(ratio) =>
                    patch({ ratio: ratio === null ? null : Math.min(100, ratio) })
                  }
                />
                %
              </span>
            </Field>
          )}
          {carried && !locked && (
            <Field
              label={`${firstYear - 1}年末の未償却残高`}
              hint="前の年の決算書の額。空なら計算した額を使います"
            >
              <span className="with-suffix">
                <MoneyInput
                  value={form.opening}
                  placeholder={
                    deferred ? form.cost?.toLocaleString() : openingOf(preview, firstYear)
                  }
                  onChange={(opening) => patch({ opening })}
                />
                円
              </span>
            </Field>
          )}
          <details className="wide">
            <summary>
              管理番号・メモ{' '}
              {(managementNo || form.note) && (
                <span className="muted">
                  {[managementNo, form.note].filter(Boolean).join('　')}
                </span>
              )}
            </summary>
            <div className="grid-2">
              <Field label="管理番号">
                <input
                  value={managementNo}
                  placeholder="例 A-001"
                  onChange={(e) => patch({ managementNo: e.target.value })}
                />
              </Field>
              <Field label="メモ">
                <input value={form.note} onChange={(e) => patch({ note: e.target.value })} />
              </Field>
            </div>
          </details>
        </form>

        <section className="live-preview">
          {!result ? (
            <>
              <h3>値段で決まる、経費にするしかた</h3>
              <AssetRules />
            </>
          ) : !preview ? (
            <>
              <h3>償却のしかた</h3>
              <p className="muted">
                {life === null
                  ? '種類を選ぶか耐用年数を入れると、選べるしかたと年ごとの経費が出ます。'
                  : 'problem' in result && result.problem}
              </p>
            </>
          ) : refusal ? (
            <Callout kind="warn">{refusal}</Callout>
          ) : (
            <>
              {preview.method === 'voluntary' ? (
                <ChosenAmount
                  rest={rest}
                  value={form.chosenAmount}
                  error={problems.of('chosenAmount')}
                  onChange={(chosenAmount) => patch({ chosenAmount })}
                  fixed={asset !== undefined}
                />
              ) : (
                <Methods
                  preview={preview}
                  chosen={chosen}
                  locked={locked}
                  missing={
                    form.used && !form.firstUsedMonth ? '年月' : prepaid ? '年数' : '耐用年数'
                  }
                  onChoose={(method) => patch({ method })}
                />
              )}
              {preview.years.length > 1 && preview.method !== 'voluntary' && (
                <BriefYears years={preview.years} selected={year.year} />
              )}
              <Notes
                preview={preview}
                chosen={chosen}
                life={life}
                purchase={purchase}
                accountName={account?.name}
              />
            </>
          )}
        </section>
      </div>
    </Dialog>
  )
}

/** 引き継ぐ残高を打たないときに使う、計算した額。 */
function openingOf(preview: AssetPreview | null, year: number): string | undefined {
  const at =
    preview?.years.find((y) => y.year >= year)?.openingBookValue ??
    preview?.years.at(-1)?.closingBookValue
  return at?.toLocaleString()
}

interface MethodsProps {
  preview: AssetPreview
  chosen: DepreciationMethod | null
  locked: boolean
  /** 年数を使うしかたの計算に、まだ足りないもの。 */
  missing: string
  onChoose: (method: DepreciationMethod) => void
}

function Methods({
  preview: { methods, usefulLife },
  chosen,
  locked,
  missing,
  onChoose,
}: MethodsProps) {
  const { year } = useWorkspace()
  return (
    <>
      <h3 className="row between">
        償却のしかた
        <span className="small muted">{year.year}年の経費</span>
      </h3>
      <div className="methods asset-methods">
        {methods
          .filter((m) => !locked || m.method === chosen)
          .map((m) => (
            <label key={m.method} className={m.refused ? 'refused' : undefined}>
              <input
                type="radio"
                name="depreciation-method"
                checked={m.method === chosen}
                disabled={locked || m.refused !== null}
                onChange={() => onChoose(m.method)}
              />
              <span className="grow">
                {methodLabel(m.method)}
                {usesLife(m.method) && usefulLife !== null && ` ${usefulLife}年`}
                <span className="small muted">{m.refused ?? METHOD_NOTES[m.method]}</span>
              </span>
              {m.refused === null && (
                <span className="expense">
                  {m.expense === null ? (
                    <span className="small muted">{missing}を入れると出ます</span>
                  ) : (
                    <Money v={m.expense} unit />
                  )}
                  {m.lastYear !== null && m.method !== 'minor_special' && (
                    <span className="small muted">{m.lastYear}年まで</span>
                  )}
                </span>
              )}
            </label>
          ))}
      </div>
    </>
  )
}

/** 開業費など。いつ、いくら経費にするかを自分で決める。rest はまだ経費にしていない額。 */
function ChosenAmount({
  rest,
  value,
  error,
  onChange,
  fixed,
}: {
  rest: number
  value: number | null
  error?: string
  onChange: (amount: number | null) => void
  fixed: boolean
}) {
  const { year } = useWorkspace()
  return (
    <div className="stack tight">
      <h3>償却のしかた</h3>
      <p>
        開業費は、好きな年に、好きな額だけ経費にできます（任意償却）。利益の多い年に多く、少ない年は0円にもできます。
      </p>
      {fixed ? (
        <p className="muted">年ごとの額は、台帳の詳しい画面で決めます。</p>
      ) : (
        <Field label={`${year.year}年に経費にする額`} error={error} style={{ width: 220 }}>
          <span className="with-suffix">
            <MoneyInput value={value} placeholder="0" onChange={onChange} />円
            <button type="button" className="btn-link small nowrap" onClick={() => onChange(rest)}>
              全額
            </button>
          </span>
        </Field>
      )}
    </div>
  )
}

function Notes({
  preview: { converted, usefulLife },
  chosen,
  life,
  purchase,
  accountName,
}: {
  preview: AssetPreview
  chosen: DepreciationMethod | null
  life: number | null
  purchase?: AssetCandidate
  accountName?: string
}) {
  const notes = [
    chosen && METHOD_CAUTIONS[chosen],
    converted &&
      `家で使っていた${converted.years}年分の減りを引くと、残りは${yen(converted.bookValue)}です。この額から償却します。`,
    chosen &&
      usesLife(chosen) &&
      usefulLife !== null &&
      life !== null &&
      usefulLife !== life &&
      `中古なので、新品の${life}年ではなく${usefulLife}年で償却します。`,
    purchase &&
      accountName &&
      accountName !== purchase.accountName &&
      `追加すると、この購入の仕訳の科目を「${purchase.accountName}」から「${accountName}」に直します。`,
  ].filter((n) => typeof n === 'string')
  if (notes.length === 1) return <p className="note">{notes[0]}</p>
  return (
    notes.length > 0 && (
      <ul className="notes">
        {notes.map((n) => (
          <li key={n}>{n}</li>
        ))}
      </ul>
    )
  )
}
