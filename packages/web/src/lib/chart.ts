/** グラフの目盛りと座標の計算。 */

/** 目盛り間隔を 1-2-5 系列に丸める（rough 以上で最小の切りの良い間隔）。 */
export function niceStep(rough: number): number {
  if (!Number.isFinite(rough) || rough <= 0) return 1
  const pow = Math.pow(10, Math.floor(Math.log10(rough)))
  const frac = rough / pow
  return (frac <= 1 ? 1 : frac <= 2 ? 2 : frac <= 5 ? 5 : 10) * pow
}

export interface ChartScale {
  /** 下端→上端の目盛り（0 を必ず含む）。 */
  ticks: number[]
  /** 値 → Y 座標。 */
  toY: (v: number) => number
  /** 0 の線の Y 座標。 */
  zeroY: number
}

/** 0 を含む縦の目盛りを作る。すべて0でも有効な座標を返す。 */
export function chartScale(
  values: readonly number[],
  top: number,
  bottom: number,
  tickCount = 4,
): ChartScale {
  const lo = Math.min(0, ...values)
  const hi = Math.max(0, ...values)
  const step = Math.max(1, niceStep((hi - lo) / tickCount)) // 円に端数の目盛りは要らない
  const min = Math.floor(lo / step) * step
  const max = Math.max(Math.ceil(hi / step) * step, min + step)
  const ticks = Array.from({ length: Math.round((max - min) / step) + 1 }, (_, i) => min + i * step)
  const toY = (v: number) => bottom - ((v - min) / (max - min)) * (bottom - top)
  return { ticks, toY, zeroY: toY(0) }
}

/** 目盛りの短い書き方（万・億。1万未満はそのまま）。負の数は △ を付ける。 */
export function axisLabel(v: number): string {
  const abs = Math.abs(v)
  const short = (n: number) => (Math.round(n * 10) / 10).toLocaleString()
  const text =
    abs >= 1e8
      ? `${short(abs / 1e8)}億`
      : abs >= 1e4
        ? `${short(abs / 1e4)}万`
        : abs.toLocaleString()
  return v < 0 ? `△${text}` : text
}

const GAP = 2
/** 並べた棒の X 座標と幅。棒どうしは 2px あけ、幅は 18px まで。1か月ぶんの帯の中央に寄せる。 */
export function columnX(
  index: number,
  series: number,
  seriesCount: number,
  band: number,
  left: number,
): { x: number; w: number } {
  const w = Math.min(18, Math.max(2, (band * 0.68 - GAP * (seriesCount - 1)) / seriesCount))
  const group = w * seriesCount + GAP * (seriesCount - 1)
  return { x: left + band * index + (band - group) / 2 + series * (w + GAP), w }
}

/** 0 の線から伸びる棒。値の側だけ角を丸める。 */
export function columnPath(x: number, w: number, zeroY: number, y: number): string {
  const r = Math.min(3, w / 2, Math.abs(zeroY - y))
  const s = y <= zeroY ? 1 : -1
  return `M${x},${zeroY}V${y + s * r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + s * r}V${zeroY}Z`
}
