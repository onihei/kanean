import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  api,
  type BookedInputKey,
  type DeductionBox,
  type DeductionKey,
  type DeductionWorksheet,
  type IncomeTaxReturn,
  type ManualDeductionKey,
  type PersonalPayment,
  type TaxReturnInputsPatch,
} from '../../api.js'
import { yen } from '../../lib/format.js'
import { useWorkspace } from '../../lib/workspace.js'
import { Icon } from '../../ui/Icon.js'
import { SavedMoney } from '../../ui/inputs.js'
import { Field } from '../../ui/layout.js'
import { Money } from '../../ui/Money.js'
import { attempt } from '../../ui/overlay.js'

/** どんな人が使う控除か。閉じている行で、自分に関係があるかを見分けるための一言。 */
const guide = (year: number): Record<DeductionKey, string> => ({
  socialInsurance: `国民年金・国民健康保険・介護保険など、${year}年に払った全額`,
  smallBusinessMutualAid: '小規模企業共済と iDeCo の掛金の全額',
  lifeInsurance: '生命保険・個人年金・介護医療保険の保険料',
  earthquakeInsurance: '自宅の地震保険の保険料',
  widowSingleParent: 'ひとりで子を育てている、または夫と死別・離婚した',
  studentDisability: '本人や家族に障害がある、または働きながら学んでいる',
  spouse: '配偶者の所得が少ない',
  dependents: '16歳以上の子や親などを養っている',
  specificRelatives: '19〜22歳の子などに、扶養の範囲を超える収入がある',
  basic: '所得に応じて自動で決まります',
  casualtyLoss: '災害・盗難・横領で、住まいや家財に損害があった',
  medical: '家族の分も合わせた医療費が、10万円か所得の5%を超えた',
  donation: 'ふるさと納税など',
  other: '欄が決まらないまま入力された額。当てはまる欄へ入れ直してください',
})

/** 確定申告書の所得控除。欄を開いて、証明書や領収書の額を入れると控除額を計算する。 */
export function Deductions({ report }: { report: IncomeTaxReturn }) {
  const [open, setOpen] = useState<DeductionKey | null>(null)
  // 窓の下のほうの行を開いたら、中身が見えるところまで送る（画面の外に開くと、何も起きなかったように見える）。
  const list = useRef<HTMLUListElement>(null)
  useEffect(() => {
    if (open)
      void list.current
        ?.querySelector('li.open')
        ?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }, [open])
  // 「その他」は様式に欄が無い。以前の入力が残っているときだけ出す。
  const boxes = report.deductions.filter((d) => d.key !== 'other' || d.amount > 0)
  return (
    <ul className="deductions" ref={list}>
      {boxes.map((d) => {
        const paid = report.payments.filter((p) => p.box === d.key)
        const slips = d.key === 'socialInsurance' ? report.salary.socialInsurance : 0
        if (d.key === 'basic') {
          return (
            <li key={d.key}>
              <div className="deduction-head">
                <Head box={d} detail={d.note ?? guide(report.year).basic} />
              </div>
            </li>
          )
        }
        const isOpen = open === d.key
        return (
          <li key={d.key} className={isOpen ? 'open' : undefined}>
            <button
              type="button"
              className="deduction-head"
              aria-expanded={isOpen}
              onClick={() => setOpen(isOpen ? null : d.key)}
            >
              <Head
                box={d}
                detail={d.note ?? paidText(d, paid, slips) ?? guide(report.year)[d.key]}
                tone={
                  d.note !== null || d.amount > 0 ? 'sub' : paid.length > 0 ? 'warn-text' : 'muted'
                }
              />
              <Icon name={isOpen ? 'up' : 'down'} size={14} />
            </button>
            {isOpen && (
              <Sheet
                box={d as DeductionBox & { key: ManualDeductionKey }}
                report={report}
                payments={paid}
              />
            )}
          </li>
        )
      })}
    </ul>
  )
}

function Head({
  box: { box, label, amount },
  detail,
  tone = 'muted',
}: {
  box: DeductionBox
  detail: string
  tone?: 'muted' | 'sub' | 'warn-text'
}) {
  return (
    <>
      <span className="box-no">{box ?? ''}</span>
      <span className="grow">
        {label}
        <span className={`small ${tone}`}>{detail}</span>
      </span>
      <Money v={amount} zero="—" />
    </>
  )
}

const totalOf = (payments: readonly PersonalPayment[]): number =>
  payments.reduce((s, p) => s + p.amount, 0)
const paymentText = (payments: readonly PersonalPayment[]): string =>
  payments.map((p) => `${p.name} ${yen(p.amount)}`).join('・')

/** 帳簿の支払い・源泉徴収票の額と、控除に入っている額の関係。どちらも無ければ null。 */
function paidText(
  { source, amount }: DeductionBox,
  paid: readonly PersonalPayment[],
  slips: number,
): string | null {
  const sources = [
    ...(source === 'book' && paid.length > 0 ? [`帳簿から（${paymentText(paid)}）`] : []),
    ...(slips > 0 ? [`源泉徴収票から ${yen(slips)}`] : []),
  ]
  if (sources.length > 0) return sources.join('・')
  return paid.length > 0 && amount === 0 ? `帳簿に${paymentText(paid)}の支払いがあります` : null
}

const isBooked = (key: DeductionKey): key is BookedInputKey & DeductionKey =>
  key === 'socialInsurance' || key === 'smallBusinessMutualAid'

const save = (patch: TaxReturnInputsPatch): Promise<boolean> =>
  attempt(() => api.setTaxReturnInputs(patch))

/** 開いた欄の中身。計算欄のある控除は、控除額をそのまま入れる方にも切り替えられる。 */
function Sheet({
  box,
  report,
  payments,
}: {
  box: DeductionBox & { key: ManualDeductionKey }
  report: IncomeTaxReturn
  payments: readonly PersonalPayment[]
}) {
  const { readOnly } = useWorkspace()
  const { key } = box
  if (isBooked(key)) {
    return (
      <div className="deduction-sheet">
        <Field label={`${report.year}年に払った額`}>
          <span className="with-suffix">
            <BookedAmount name={key} report={report} disabled={readOnly} />円
          </span>
        </Field>
        {payments.length > 0 && (
          <FromBook payments={payments}>
            現金や家族の口座から払った分もあれば、合わせた額を入れてください。空にすると、帳簿の額に戻ります。
          </FromBook>
        )}
        {key === 'socialInsurance' && report.salary.socialInsurance > 0 && (
          <p className="small sub">
            給与から引かれた{yen(report.salary.socialInsurance)}
            は、源泉徴収票から別に足しています。ここには入れないでください。
          </p>
        )}
      </div>
    )
  }
  return <CalculatedSheet box={box} report={report} payments={payments} disabled={readOnly} />
}

/** 帳簿の支払いから入る額。違うときだけ打ち直す。 */
export function BookedAmount({
  name,
  report,
  disabled,
  ...rest
}: {
  name: BookedInputKey
  report: IncomeTaxReturn
  disabled: boolean
  'aria-label'?: string
}) {
  const booked = totalOf(report.payments.filter((p) => p.box === name))
  return (
    <SavedMoney
      {...rest}
      disabled={disabled}
      placeholder={booked.toLocaleString()}
      value={report.inputs[name] ?? (booked || null)}
      onSave={(v) => save({ [name]: v })}
    />
  )
}

/** 額や人数から控除額を計算する欄。 */
function CalculatedSheet({
  box,
  report,
  payments,
  disabled,
}: SheetProps & { box: DeductionBox & { key: ManualDeductionKey } }) {
  const { key } = box
  const Worksheet = WORKSHEETS[key]
  const [direct, setDirect] = useState(!Worksheet || (box.source === 'manual' && box.amount > 0))
  const props = { report, payments, disabled }
  return (
    <div className="deduction-sheet">
      {direct || !Worksheet ? (
        <Field label="控除額">
          <span className="with-suffix">
            <SavedMoney
              disabled={disabled}
              placeholder="0"
              value={box.amount || null}
              onSave={(v) =>
                save({ [key]: v ?? 0, ...(Worksheet && { worksheet: { [key]: null } }) })
              }
            />
            円
          </span>
        </Field>
      ) : (
        <Worksheet {...props} />
      )}
      {Worksheet && !disabled && (
        <button type="button" className="btn-link small" onClick={() => setDirect(!direct)}>
          {direct ? '払った額や人数から計算する' : '控除額をそのまま入れる'}
        </button>
      )}
    </div>
  )
}

/** 帳簿の事業主貸にある支払い。事業のお金で払った分しか載っていない。 */
function FromBook({
  payments,
  children,
  action,
}: {
  payments: readonly PersonalPayment[]
  children?: ReactNode
  action?: ReactNode
}) {
  return (
    <div className="from-book">
      <div className="grow">
        <span className="small muted">帳簿の事業主貸にある支払い</span>
        {payments.map((p) => (
          <span key={p.name}>
            {p.name} <b className="num">{yen(p.amount)}</b>{' '}
            <span className="muted small">{p.count}回</span>
          </span>
        ))}
        {children && <span className="small sub">{children}</span>}
      </div>
      {action}
    </div>
  )
}

interface SheetProps {
  report: IncomeTaxReturn
  payments: readonly PersonalPayment[]
  disabled: boolean
}

/** 控除ごとの計算欄。 */
const WORKSHEETS: Partial<Record<ManualDeductionKey, (props: SheetProps) => ReactNode>> = {
  lifeInsurance: LifeInsurance,
  earthquakeInsurance: (p) => (
    <Fields
      {...p}
      name="earthquakeInsurance"
      fields={[
        { key: 'earthquake', label: '地震保険料', kind: 'money' },
        {
          key: 'oldLongTerm',
          label: '旧長期損害保険料',
          kind: 'money',
          hint: '2006年までに契約した長期の損害保険',
        },
      ]}
    />
  ),
  widowSingleParent: WidowSingleParent,
  studentDisability: (p) => (
    <Fields
      {...p}
      name="studentDisability"
      fields={[
        { key: 'general', label: '障害者', kind: 'count' },
        { key: 'special', label: '特別障害者', kind: 'count', hint: '障害者手帳1・2級など' },
        {
          key: 'cohabitingSpecial',
          label: '同居している特別障害者',
          kind: 'count',
          hint: '配偶者・扶養親族',
        },
        { key: 'student', label: '本人が働きながら学んでいる（勤労学生）', kind: 'check' },
      ]}
    />
  ),
  spouse: Spouse,
  dependents: (p) => (
    <Fields
      {...p}
      name="dependents"
      note={`生計を同じくし、合計所得金額が${p.report.dependentIncomeLimit / 10_000}万円以下の親族の人数です。年齢は12月31日で数えます。16歳未満の子は対象になりません。`}
      fields={[
        { key: 'general', label: '16〜18歳・23〜69歳', kind: 'count' },
        { key: 'specific', label: '19〜22歳', kind: 'count' },
        { key: 'elderlyCohabiting', label: '70歳以上で、同居の親や祖父母', kind: 'count' },
        { key: 'elderlyOther', label: '70歳以上で、それ以外', kind: 'count' },
      ]}
    />
  ),
  specificRelatives: SpecificRelatives,
  casualtyLoss: (p) => (
    <Fields
      {...p}
      name="casualtyLoss"
      fields={[
        { key: 'loss', label: '損害の額', kind: 'money' },
        { key: 'reimbursed', label: '保険金などで戻る額', kind: 'money' },
        {
          key: 'disasterRelated',
          label: 'うち災害に関連して払った額',
          kind: 'money',
          hint: '取り壊しや片付けの費用',
        },
      ]}
    />
  ),
  medical: (p) => (
    <Fields
      {...p}
      name="medical"
      fields={[
        { key: 'paid', label: '払った医療費', kind: 'money' },
        { key: 'reimbursed', label: '保険金などで戻った額', kind: 'money' },
        {
          key: 'selfMedication',
          label: '市販薬の特例（セルフメディケーション税制）で計算する',
          kind: 'check',
        },
      ]}
    />
  ),
  donation: (p) => (
    <Fields
      {...p}
      name="donation"
      fields={[
        {
          key: 'furusato',
          label: 'ふるさと納税',
          kind: 'money',
          hint: '都道府県・市区町村への寄附。ワンストップ特例を申請した分も入れます',
        },
        {
          key: 'other',
          label: 'そのほかの寄附',
          kind: 'money',
          hint: '日本赤十字社・認定NPO法人など',
        },
      ]}
    >
      {(values, set) =>
        p.payments.length > 0 && (
          <FromBook
            payments={p.payments}
            action={
              !p.disabled &&
              Number(values.furusato) !== totalOf(p.payments) && (
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => void set({ furusato: totalOf(p.payments) })}
                >
                  この額を入れる
                </button>
              )
            }
          />
        )
      }
    </Fields>
  ),
}

type Values = Record<string, number | boolean>
type FieldsKey =
  | 'earthquakeInsurance'
  | 'studentDisability'
  | 'dependents'
  | 'casualtyLoss'
  | 'medical'
  | 'donation'
interface FieldDef {
  key: string
  label: string
  kind: 'money' | 'count' | 'check'
  hint?: string
}

/**
 * 計算欄の入力を持つ。欄は1つずつ保存するが、送るのは計算欄まるごとなので、
 * 前の欄の保存が届く前に次の欄を離れても、入力が消えないように手元の値から組み立てる。
 */
function useWorksheet<K extends keyof DeductionWorksheet>(
  key: K,
  saved: DeductionWorksheet[K],
  empty: NonNullable<DeductionWorksheet[K]>,
) {
  const [values, setValues] = useState(saved ?? empty)
  const set = (next: NonNullable<DeductionWorksheet[K]> | null): Promise<boolean> => {
    setValues(next ?? empty)
    // 空にしたら、前に直接入れた控除額が戻ってこないように、そちらも消す。
    return save(next ? { worksheet: { [key]: next } } : { [key]: 0, worksheet: { [key]: null } })
  }
  return [values, set] as const
}

function Fields({
  name,
  fields,
  note,
  report,
  disabled,
  children,
}: SheetProps & {
  name: FieldsKey
  fields: readonly FieldDef[]
  note?: string
  children?: (values: Values, set: (patch: Values) => Promise<boolean>) => ReactNode
}) {
  const empty = Object.fromEntries(fields.map((f) => [f.key, f.kind === 'check' ? false : 0]))
  const [saved, save] = useWorksheet(name, report.worksheet[name], empty as never)
  const values = saved as unknown as Values
  const set = (patch: Values) => {
    const next = { ...values, ...patch }
    return save(Object.values(next).some(Boolean) ? (next as never) : null)
  }
  return (
    <>
      {note && <p className="small sub">{note}</p>}
      <div className="sheet-fields">
        {fields.map((f) =>
          f.kind === 'check' ? (
            <label key={f.key} className="check wide">
              <input
                type="checkbox"
                disabled={disabled}
                checked={values[f.key] === true}
                onChange={(e) => void set({ [f.key]: e.target.checked })}
              />
              {f.label}
            </label>
          ) : (
            <Field key={f.key} label={f.label} hint={f.hint}>
              <span className={f.kind === 'count' ? 'with-suffix people' : 'with-suffix'}>
                <SavedMoney
                  disabled={disabled}
                  placeholder="0"
                  value={Number(values[f.key]) || null}
                  onSave={(v) => set({ [f.key]: v ?? 0 })}
                />
                {f.kind === 'count' ? '人' : '円'}
              </span>
            </Field>
          ),
        )}
      </div>
      {children?.(values, set)}
    </>
  )
}

const NO_LIFE_INSURANCE = {
  newGeneral: 0,
  oldGeneral: 0,
  newPension: 0,
  oldPension: 0,
  medicalCare: 0,
  hasChildUnder23: false,
}

/** 控除証明書と同じ並び（新・旧 × 一般・年金・介護医療）で入れる。 */
function LifeInsurance({ report, payments, disabled }: SheetProps) {
  const [values, save] = useWorksheet(
    'lifeInsurance',
    report.worksheet.lifeInsurance,
    NO_LIFE_INSURANCE,
  )
  const set = (patch: Partial<typeof values>) => {
    const next = { ...values, ...patch }
    return save(Object.values(next).some((v) => typeof v === 'number' && v > 0) ? next : null)
  }
  const cell = (key: Exclude<keyof typeof values, 'hasChildUnder23'>, label: string) => (
    <td>
      <SavedMoney
        aria-label={label}
        disabled={disabled}
        placeholder="0"
        value={values[key] || null}
        onSave={(v) => set({ [key]: v ?? 0 })}
      />
    </td>
  )
  return (
    <>
      <p className="small sub">
        保険会社から届く控除証明書の「申告額」（12月までに払う見込みの額）を、新・旧の区分のとおりに入れます。
        {payments.length > 0 && `帳簿には${paymentText(payments)}の支払いがあります。`}
      </p>
      <table className="plain-table sheet-table">
        <thead>
          <tr>
            <th />
            <th>一般の生命保険</th>
            <th>個人年金</th>
            <th>介護医療</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <th>
              新制度 <span className="muted small">2012年からの契約</span>
            </th>
            {cell('newGeneral', '新制度の一般の生命保険料')}
            {cell('newPension', '新制度の個人年金保険料')}
            {cell('medicalCare', '介護医療保険料')}
          </tr>
          <tr>
            <th>
              旧制度 <span className="muted small">2011年までの契約</span>
            </th>
            {cell('oldGeneral', '旧制度の一般の生命保険料')}
            {cell('oldPension', '旧制度の個人年金保険料')}
            <td />
          </tr>
        </tbody>
      </table>
      {(report.year === 2026 || report.year === 2027) && (
        <label className="check">
          <input
            type="checkbox"
            disabled={disabled}
            checked={values.hasChildUnder23}
            onChange={(e) => void set({ hasChildUnder23: e.target.checked })}
          />
          23歳未満の子などを扶養している（新制度の一般の上限が上がります）
        </label>
      )}
    </>
  )
}

function WidowSingleParent({ report, disabled }: SheetProps) {
  const [{ status }, save] = useWorksheet('widowSingleParent', report.worksheet.widowSingleParent, {
    status: 'none',
  } as never)
  const choices = [
    ['none', '当てはまらない', ''],
    ['single_parent', 'ひとり親', '結婚しておらず、生計を同じくする子がいる'],
    ['widow', '寡婦', '夫と死別した、または離婚して子以外の扶養親族がいる'],
  ] as const
  return (
    <div className="stack tight" role="radiogroup" aria-label="寡婦・ひとり親">
      {choices.map(([value, label, hint]) => (
        <label key={value} className="check">
          <input
            type="radio"
            name="widow-single-parent"
            disabled={disabled}
            checked={(status as string) === value}
            onChange={() => void save(value === 'none' ? null : { status: value })}
          />
          {label} {hint && <span className="muted small">{hint}</span>}
        </label>
      ))}
    </div>
  )
}

function Spouse({ report, disabled }: SheetProps) {
  const [has, setHas] = useState(report.worksheet.spouse !== undefined)
  const [values, save] = useWorksheet('spouse', report.worksheet.spouse, {
    income: 0,
    elderly: false,
  })
  return (
    <>
      <label className="check">
        <input
          type="checkbox"
          disabled={disabled}
          checked={has}
          onChange={(e) => {
            setHas(e.target.checked)
            void save(e.target.checked ? values : null)
          }}
        />
        生計を同じくする配偶者がいる
      </label>
      {has && (
        <div className="sheet-fields">
          <Field
            label="配偶者の合計所得金額"
            hint="給与だけなら、源泉徴収票の「給与所得控除後の金額」"
          >
            <span className="with-suffix">
              <SavedMoney
                disabled={disabled}
                placeholder="0"
                value={values.income || null}
                onSave={(v) => save({ ...values, income: v ?? 0 })}
              />
              円
            </span>
          </Field>
          <label className="check wide">
            <input
              type="checkbox"
              disabled={disabled}
              checked={values.elderly}
              onChange={(e) => void save({ ...values, elderly: e.target.checked })}
            />
            12月31日に70歳以上
          </label>
        </div>
      )}
    </>
  )
}

function SpecificRelatives({ report, disabled }: SheetProps) {
  const [{ incomes }, save] = useWorksheet(
    'specificRelatives',
    report.worksheet.specificRelatives,
    { incomes: [] },
  )
  // 最後の1行は、次の人を足すための空欄。
  const rows = disabled ? incomes : [...incomes, null]
  const set = (at: number, value: number | null) => {
    const next =
      value === null
        ? incomes.filter((_, i) => i !== at)
        : [...incomes.slice(0, at), value, ...incomes.slice(at + 1)]
    return save(next.length > 0 ? { incomes: next } : null)
  }
  return (
    <>
      <p className="small sub">
        19〜22歳で、合計所得金額が{report.dependentIncomeLimit / 10_000}
        万円を超え123万円以下の人です。1人ずつ入れます。
      </p>
      <div className="sheet-fields">
        {rows.map((income, i) => (
          <Field key={`${i} ${income}`} label={`${i + 1}人目の合計所得金額`}>
            <span className="with-suffix">
              <SavedMoney disabled={disabled} value={income} onSave={(v) => set(i, v)} />円
            </span>
          </Field>
        ))}
      </div>
    </>
  )
}
