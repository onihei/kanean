import { useEffect, useId, useRef, useState } from 'react'
import { axisLabel, chartScale, columnPath, columnX } from '../lib/chart.js'
import { yenText } from '../lib/format.js'

export interface ChartSeries {
  label: string
  /** CSS の色（var(--viz-1) など）。 */
  color: string
  /** labels と同じ長さ。null は値なし（まだ来ていない月）。 */
  values: readonly (number | null)[]
  /** 既定は棒。line は棒の上に重ねる線。 */
  kind?: 'column' | 'line'
}

const PAD = { top: 12, right: 4, bottom: 24, left: 50 }
/** 横軸の文字1つに要る幅。 */
const LABEL_WIDTH = 34

/**
 * 月（年）ごとの金額のグラフ（棒と線。どれも同じ縦軸で読む）。
 * 月の帯に触れるか、左右のキーで動かすと、その月の値がすべて出る。値は隣の表でも読める前提で使う。
 */
export function MonthlyChart({
  labels,
  series,
  height = 220,
  title,
}: {
  labels: readonly string[]
  series: readonly ChartSeries[]
  height?: number
  title: string
}) {
  const box = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  const [active, setActive] = useState<number | null>(null)
  const describedBy = useId()
  useEffect(() => {
    const el = box.current
    if (!el) return
    const observer = new ResizeObserver(([entry]) => setWidth(Math.round(entry.contentRect.width)))
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  const scale = chartScale(
    series.flatMap((s) => s.values.filter((v) => v !== null)),
    PAD.top,
    height - PAD.bottom,
  )
  const band = Math.max(0, width - PAD.left - PAD.right) / Math.max(1, labels.length)
  const center = (i: number) => PAD.left + band * (i + 0.5)
  // 長く使う資産のように列が多いと文字が重なるので、読める間隔に間引く
  const every = Math.max(1, Math.ceil(LABEL_WIDTH / band))
  const columns = series.filter((s) => s.kind !== 'line')
  const lines = series.filter((s) => s.kind === 'line')
  const move = (step: number) =>
    setActive((i) =>
      Math.min(
        labels.length - 1,
        Math.max(0, i === null ? (step > 0 ? 0 : labels.length - 1) : i + step),
      ),
    )

  return (
    <div className="chart">
      {series.length > 1 && (
        <div className="chart-legend">
          {series.map((s) => (
            <span key={s.label}>
              <i
                className={s.kind === 'line' ? 'line' : undefined}
                style={{ background: s.color }}
              />
              {s.label}
            </span>
          ))}
        </div>
      )}
      <div
        ref={box}
        className="chart-plot"
        style={{ height }}
        tabIndex={0}
        role="img"
        aria-label={title}
        aria-describedby={describedBy}
        onKeyDown={(e) => {
          if (e.key === 'ArrowRight') move(1)
          else if (e.key === 'ArrowLeft') move(-1)
          else if (e.key === 'Escape') setActive(null)
          else return
          e.preventDefault()
        }}
        onBlur={() => setActive(null)}
        onPointerLeave={() => setActive(null)}
        onPointerMove={(e) => {
          const x = e.clientX - e.currentTarget.getBoundingClientRect().left - PAD.left
          const i = Math.floor(x / band)
          setActive(i >= 0 && i < labels.length ? i : null)
        }}
      >
        {width > 0 && (
          <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-hidden>
            {active !== null && (
              <rect
                className="band"
                x={PAD.left + band * active}
                y={0}
                width={band}
                height={height - PAD.bottom}
                rx={4}
              />
            )}
            {scale.ticks.map((t) => (
              <g key={t}>
                <line
                  className={t === 0 ? 'zero' : 'grid'}
                  x1={PAD.left}
                  x2={width - PAD.right}
                  y1={scale.toY(t)}
                  y2={scale.toY(t)}
                />
                <text x={PAD.left - 8} y={scale.toY(t) + 4} textAnchor="end">
                  {axisLabel(t)}
                </text>
              </g>
            ))}
            {labels.map(
              (l, i) =>
                i % every === 0 && (
                  <text
                    key={l}
                    className={i === active ? 'on' : undefined}
                    x={center(i)}
                    y={height - 7}
                    textAnchor="middle"
                  >
                    {l}
                  </text>
                ),
            )}
            {columns.map((s, j) =>
              s.values.map((v, i) => {
                if (!v) return null
                const { x, w } = columnX(i, j, columns.length, band, PAD.left)
                // 小さな値も、あることが分かる高さにする
                const y = scale.toY(v)
                return (
                  <path
                    key={`${j}-${i}`}
                    style={{ fill: s.color }}
                    d={columnPath(
                      x,
                      w,
                      scale.zeroY,
                      Math.abs(scale.zeroY - y) < 1.5 ? scale.zeroY - Math.sign(v) * 1.5 : y,
                    )}
                  />
                )
              }),
            )}
            {lines.map((s) => {
              const points = s.values.flatMap((v, i) =>
                v === null ? [] : [{ i, x: center(i), y: scale.toY(v) }],
              )
              return (
                <g key={s.label}>
                  <polyline
                    className="series"
                    style={{ stroke: s.color }}
                    points={points.map((p) => `${p.x},${p.y}`).join(' ')}
                  />
                  {points.map((p) => (
                    <circle
                      key={p.i}
                      className="dot"
                      style={{ fill: s.color }}
                      cx={p.x}
                      cy={p.y}
                      r={p.i === active ? 5 : 4}
                    />
                  ))}
                </g>
              )
            })}
          </svg>
        )}
        {active !== null && (
          <div
            className="chart-tip"
            style={
              center(active) > width / 2
                ? { right: width - center(active) + band / 2 + 6 }
                : { left: center(active) + band / 2 + 6 }
            }
          >
            <strong>{labels[active]}</strong>
            {series.map((s) => (
              <div key={s.label}>
                <i style={{ background: s.color }} />
                <b>{s.values[active] === null ? '—' : yenText(s.values[active]!)}</b>
                <span>{s.label}</span>
              </div>
            ))}
          </div>
        )}
      </div>
      <p id={describedBy} className="visually-hidden" aria-live="polite">
        {active !== null &&
          `${labels[active]} ${series.map((s) => `${s.label} ${s.values[active] === null ? '値なし' : `${yenText(s.values[active]!)}円`}`).join('、')}`}
      </p>
    </div>
  )
}
