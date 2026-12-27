import type { CarriedLossYear, Salary } from '@kanean/shared'
import { useState, type ReactNode } from 'react'
import { api, type IncomeTaxReturn } from '../../api.js'
import { yen } from '../../lib/format.js'
import { useWorkspace } from '../../lib/workspace.js'
import { formatHash } from '../../nav/route.js'
import { Icon } from '../../ui/Icon.js'
import { SavedMoney } from '../../ui/inputs.js'
import { Callout } from '../../ui/layout.js'
import { Money } from '../../ui/Money.js'
import { attempt, toast } from '../../ui/overlay.js'
import { SalaryDialog } from './SalaryDialog.js'

/** 所得金額調整控除が関わる、給与の収入。 */
const HIGH_SALARY = 8_500_000

/** 申告する所得。事業は決算書から、給与と前の年からの赤字はここで入れる。 */
export function Incomes({ report }: { report: IncomeTaxReturn }) {
  const { readOnly } = useWorkspace()
  const [open, setOpen] = useState<'salary' | 'losses' | null>(null)
  const fold = (key: 'salary' | 'losses') => ({
    open: open === key,
    onToggle: () => setOpen(open === key ? null : key),
  })
  const { salary, losses, otherIncome } = report
  return (
    <ul className="deductions no-box folds">
      <li>
        <div className="deduction-head">
          <Label detail="売上から経費などを引いた、決算の所得金額">
            <a href={formatHash({ tab: 'statement' })}>事業</a>
          </Label>
          <Money v={report.businessIncome} zero="0" />
        </div>
      </li>
      <FoldRow
        {...fold('salary')}
        label="給与"
        detail={
          salary.slips.length > 0
            ? salary.slips.map((s) => `${s.payer} ${yen(s.revenue)}`).join('・')
            : '勤め先やアルバイト先から給与をもらった年は、源泉徴収票の額を入れます'
        }
        filled={salary.slips.length > 0}
        amount={<Money v={salary.income} zero={salary.slips.length > 0 ? '0' : '—'} />}
      >
        <Slips report={report} />
      </FoldRow>
      <OtherIncome saved={otherIncome} disabled={readOnly} />
      <FoldRow
        {...fold('losses')}
        label="前の年からの赤字"
        detail={lossDetail(losses.years)}
        filled={losses.years.some((y) => y.amount > 0)}
        amount={<Money v={losses.used} less zero="—" />}
      >
        <Losses report={report} />
      </FoldRow>
    </ul>
  )
}

/** 計算できない所得があることの印。保存を待たずに印を変え、断られたら戻す。 */
function OtherIncome({ saved, disabled }: { saved: boolean; disabled: boolean }) {
  const [checked, setChecked] = useState(saved)
  const change = async (next: boolean) => {
    setChecked(next)
    if (!(await attempt(() => api.setTaxReturnInputs({ otherIncome: next })))) setChecked(!next)
  }
  return (
    <li>
      <label className="deduction-head">
        <Label
          tone={checked ? 'warn-text' : 'muted'}
          detail={
            checked
              ? 'この帳簿では計算しません。右の税額に入っていないので、申告書を作る画面で足してください'
              : '年金・株式・不動産・保険の満期金などがある年は、印を付けておきます'
          }
        >
          そのほかの所得
        </Label>
        <span className="check">
          <input
            type="checkbox"
            disabled={disabled}
            checked={checked}
            onChange={(e) => void change(e.target.checked)}
          />
          ある
        </span>
      </label>
    </li>
  )
}

function lossDetail(years: readonly CarriedLossYear[]): string {
  const some = years.filter((y) => y.amount > 0)
  return some.length > 0
    ? some.map((y) => `${y.year}年の赤字 ${yen(y.amount)}`).join('・')
    : '青色申告の年に出た赤字は、翌年から3年間、所得から引けます'
}

function Label({
  detail,
  tone = 'muted',
  children,
}: {
  detail: string
  tone?: 'muted' | 'sub' | 'warn-text'
  children: ReactNode
}) {
  return (
    <span className="grow">
      {children}
      <span className={`small ${tone}`}>{detail}</span>
    </span>
  )
}

function FoldRow({
  label,
  detail,
  filled,
  amount,
  open,
  onToggle,
  children,
}: {
  label: string
  detail: string
  filled: boolean
  amount: ReactNode
  open: boolean
  onToggle: () => void
  children: ReactNode
}) {
  return (
    <li className={open ? 'open' : undefined}>
      <button type="button" className="deduction-head" aria-expanded={open} onClick={onToggle}>
        <Label detail={detail} tone={filled ? 'sub' : 'muted'}>
          {label}
        </Label>
        {amount}
        <Icon name={open ? 'up' : 'down'} size={14} />
      </button>
      {open && <div className="deduction-sheet">{children}</div>}
    </li>
  )
}

/** 源泉徴収票の一覧。 */
function Slips({ report: { salary } }: { report: IncomeTaxReturn }) {
  const { readOnly } = useWorkspace()
  /** 直している源泉徴収票の番号。'new' なら新しく入れる。 */
  const [editing, setEditing] = useState<number | 'new' | null>(null)
  const { slips } = salary
  const save = (next: Salary[]) => attempt(() => api.setTaxReturnInputs({ salaries: next }))
  const remove = async (index: number) => {
    const { payer } = slips[index]
    if (await save(slips.filter((_, i) => i !== index)))
      toast(`${payer}の源泉徴収票を消しました`, {
        label: '元に戻す',
        onSelect: () => void save(slips),
      })
  }
  return (
    <>
      {slips.length > 0 && (
        <table className="tbl slips">
          <thead>
            <tr>
              <th>支払者</th>
              <th className="num">支払金額</th>
              <th className="num">源泉徴収</th>
              <th className="num">社会保険料</th>
              {!readOnly && <th aria-label="操作" />}
            </tr>
          </thead>
          <tbody>
            {slips.map((s, i) => (
              <tr key={i}>
                <td>
                  {s.payer}
                  {s.adjusted && <div className="muted small">年末調整済み</div>}
                </td>
                <td className="num">
                  <Money v={s.revenue} />
                </td>
                <td className="num">
                  <Money v={s.withholding} zero="0" />
                </td>
                <td className="num">
                  <Money v={s.socialInsurance} zero="0" />
                </td>
                {!readOnly && (
                  <td className="row-actions">
                    <button
                      type="button"
                      className="btn-link"
                      aria-label={`${s.payer}の源泉徴収票を直す`}
                      onClick={() => setEditing(i)}
                    >
                      直す
                    </button>
                    <button
                      type="button"
                      className="btn-link"
                      aria-label={`${s.payer}の源泉徴収票を消す`}
                      onClick={() => void remove(i)}
                    >
                      消す
                    </button>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {slips.length > 0 && (
        <p className="small sub">
          収入 {yen(salary.revenue)} − 給与所得控除 {yen(salary.revenue - salary.income)} ＝ 所得{' '}
          {yen(salary.income)}。源泉徴収と社会保険料は、税額と所得控除に入っています。
          {slips.some((s) => s.adjusted) &&
            '年末調整で受けた生命保険料や扶養などの控除は、下の「所得控除」にもう一度入れてください。'}
          {salary.revenue > HIGH_SALARY &&
            '23歳未満の扶養親族か特別障害者がいる人は、所得金額調整控除で所得が少し減りますが、ここでは計算していません。'}
        </p>
      )}
      {!readOnly && (
        <button type="button" className="btn btn-sm" onClick={() => setEditing('new')}>
          <Icon name="plus" />
          源泉徴収票を入れる
        </button>
      )}
      {editing !== null && (
        <SalaryDialog
          slip={editing === 'new' ? null : slips[editing]}
          onSave={(slip) =>
            save(
              editing === 'new'
                ? [...slips, slip]
                : slips.map((s, i) => (i === editing ? slip : s)),
            )
          }
          onClose={() => setEditing(null)}
        />
      )}
    </>
  )
}

/** 前の3年の赤字。帳簿に年度があれば計算して出し、無い年と、違うときだけ入れる。 */
function Losses({ report: { year, losses } }: { report: IncomeTaxReturn }) {
  const { readOnly } = useWorkspace()
  const typed = losses.years.filter(
    (y) => y.source === 'input' && y.booked > 0 && y.booked !== y.amount,
  )
  return (
    <>
      <table className="loss-years">
        <thead>
          <tr>
            <th>赤字の年</th>
            <th>{year}年へ繰り越した額</th>
            <th className="num">{year}年に引く額</th>
            <th className="num">残り</th>
          </tr>
        </thead>
        <tbody>
          {losses.years.map((y) => (
            <tr key={y.year}>
              <th scope="row">{y.year}年</th>
              <td>
                <span className="with-suffix">
                  <SavedMoney
                    aria-label={`${y.year}年の赤字のうち、${year}年へ繰り越した額`}
                    disabled={readOnly}
                    placeholder="0"
                    value={y.source === 'input' ? y.amount : y.booked || null}
                    onSave={(v) =>
                      attempt(() => api.setTaxReturnInputs({ carriedLosses: { [y.year]: v } }))
                    }
                  />
                  円
                </span>
              </td>
              <td className="num">
                <Money v={y.used} zero="—" />
              </td>
              <td className="num">
                <Money v={y.left} zero="—" />
                {y.left > 0 && y.year === year - 3 && (
                  <span className="warn-text small">
                    {'　'}
                    {year}年で期限切れ
                  </span>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {typed.map((y) => (
        <p key={y.year} className="small sub">
          {y.year}年は、帳簿の計算では{yen(y.booked)}です。欄を空にすると、この額に戻ります。
        </p>
      ))}
      <p className="small sub">
        この帳簿にある年は、自動で計算しています。帳簿を始める前の年の赤字が残っていれば、前の年の申告書の第四表に書いた「翌年以後に繰り越す損失額」を入れてください。
      </p>
      <p className="small sub">
        引けるのは、赤字の年から毎年続けて申告しているときです。繰戻し還付で税金を返してもらった分は除きます。
      </p>
    </>
  )
}

/** 赤字の年と、前の年からの赤字を引ききれない年に、することを知らせる。 */
export function LossNotice({
  report: { year, totalIncome, losses },
  blue,
}: {
  report: IncomeTaxReturn
  blue: boolean
}) {
  if (!losses.lossForm) return null
  const form =
    '申告書に第四表（損失申告用）が要ります。確定申告書等作成コーナーでは、自動で作られます。'
  if (totalIncome >= 0) {
    return (
      <Callout kind="info">
        <b>前の年からの赤字が、{year}年の所得より多くなっています。</b>
        <br />
        {losses.next > 0
          ? `引ききれない${yen(losses.next)}は、申告すると翌年へ繰り越せます。`
          : `引ききれない分は${year}年で期限が切れ、翌年へは繰り越せません。`}
        {form}
      </Callout>
    )
  }
  return (
    <Callout kind="info">
      <b>
        {year}年の所得は、合わせて{yen(-totalIncome)}の赤字です。
      </b>
      <br />
      {blue ? (
        <>
          税金はかかりませんが、申告すると翌年から3年間、所得から引けます。{form}
          前の年も青色申告なら、繰り越す代わりに前の年の税金を返してもらう方法（純損失の繰戻し還付）も選べます。
        </>
      ) : (
        '白色申告の赤字は、災害で受けた損失などを除いて、翌年へ繰り越せません。'
      )}
    </Callout>
  )
}
