import { Fragment } from 'react'
import type { AssetYearView } from '../../api.js'
import { Icon } from '../../ui/Icon.js'
import { Money } from '../../ui/Money.js'

interface Props {
  years: readonly AssetYearView[]
  selected: number
  /** この帳簿の最初の年。それより前の償却は、開始残高に入っている。 */
  from: number
  /** 手放した年と、その説明。その年の残りは帳簿から外してあるので、年末の残高は0になる。 */
  gone?: { year: number; text: string }
  /** 任意償却。月割りをしないので、月数を出さない。 */
  voluntary: boolean
}

/** 年ごとの償却。 */
export function PlannedYears({ years, selected, from, gone, voluntary }: Props) {
  const household = years.some((y) => y.householdAmount > 0)
  return (
    <table className="tbl">
      <thead>
        <tr>
          <th>年</th>
          {!voluntary && <th className="num">月数</th>}
          <th className="num">年初の帳簿価額</th>
          <th className="num">償却費</th>
          {household && <th className="num">家事分</th>}
          {household && <th className="num">経費になる額</th>}
          <th className="num">年末の帳簿価額</th>
          <th className="center">仕訳</th>
        </tr>
      </thead>
      <tbody>
        {years.map((y) => (
          <Fragment key={y.year}>
            <tr className={y.year === selected ? 'selected' : undefined}>
              <td>{y.year}年</td>
              {!voluntary && <td className="num">{y.months}</td>}
              <td className="num">
                <Money v={y.openingBookValue} />
              </td>
              <td className="num">
                <Money v={y.depreciationAmount} />
              </td>
              {household && (
                <td className="num">
                  <Money v={y.householdAmount} zero="0" />
                </td>
              )}
              {household && (
                <td className="num">
                  <Money v={y.businessAmount} />
                </td>
              )}
              <td className="num">
                <Money v={y.year === gone?.year ? 0 : y.closingBookValue} zero="0" />
              </td>
              <td className="center booked" title={y.booked ? '仕訳が入っています' : undefined}>
                {y.booked ? (
                  <Icon name="check" size={14} />
                ) : (
                  y.year < from && <span className="small muted">開始残高</span>
                )}
              </td>
            </tr>
            {y.year === gone?.year && (
              <tr>
                <td colSpan={8} className="small sub">
                  {gone.text}
                </td>
              </tr>
            )}
          </Fragment>
        ))}
      </tbody>
    </table>
  )
}

/** 登録するときの試算。長いものは途中を省く。 */
export function BriefYears({ years, selected }: Pick<Props, 'years' | 'selected'>) {
  const shown = years.length > 6 ? [...years.slice(0, 4), null, years[years.length - 1]] : years
  return (
    <table className="plain-table asset-years">
      <thead>
        <tr>
          <th>年</th>
          <th className="num">償却費</th>
          <th className="num">経費になる額</th>
          <th className="num">年末の帳簿価額</th>
        </tr>
      </thead>
      <tbody>
        {shown.map((y) =>
          y === null ? (
            <tr key="rest">
              <th colSpan={4} className="muted">
                ⋮
              </th>
            </tr>
          ) : (
            <tr key={y.year} className={y.year === selected ? 'selected' : undefined}>
              <th scope="row">{y.year}年</th>
              <td className="num">
                <Money v={y.depreciationAmount} />
              </td>
              <td className="num">
                <Money v={y.businessAmount} />
              </td>
              <td className="num">
                <Money v={y.closingBookValue} zero="0" />
              </td>
            </tr>
          ),
        )}
      </tbody>
    </table>
  )
}
