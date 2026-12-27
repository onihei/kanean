import type { CSSProperties, ReactNode } from 'react'
import { widthOfYen } from './cols.js'
import { Money } from './Money.js'

/** 主な数字を1つ。href があれば、押すと中身の画面へ。並べるときは .kpis で包む。 */
export function Kpi({
  label,
  value,
  href,
  children,
}: {
  label: string
  value: number
  href?: string
  children: ReactNode
}) {
  const content = (
    <>
      <span className="sub small">{label}</span>
      {/* 桁が多ければ、1行に収まる大きさまで字を小さくする */}
      <span className="kpi-value" style={{ '--wide': widthOfYen(value) + 1.6 } as CSSProperties}>
        <Money v={value} unit />
      </span>
      <span className="muted small">{children}</span>
    </>
  )
  return href ? (
    <a className="kpi" href={href}>
      {content}
    </a>
  ) : (
    <div className="kpi">{content}</div>
  )
}
