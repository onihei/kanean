import fs from 'node:fs'
import type { Rectangle } from 'electron'

/** 窓の位置と大きさの記憶。会計データではないので、データの置き場所とは別（userData）に持つ。 */
export interface WindowState extends Rectangle {
  maximized: boolean
}

/** 画面の組み立てが成り立つ、いちばん小さい窓（web の画面はこの幅で点検してある）。 */
export const MIN_SIZE = { width: 1120, height: 700 } as const
const DEFAULT_SIZE = { width: 1280, height: 860 } as const

/** 窓を動かすときにつかむ、上端の帯の高さ。 */
const GRIP = 40

/**
 * 開くときの位置と大きさ。前回の場所へ戻すが、つかめる場所が画面に残らないとき
 * （外したディスプレイに置いてあった等）は、主な画面の中央に既定の大きさで開く。
 * @param workAreas 各画面のうち、メニューバーと Dock を除いた範囲。先頭が主な画面。
 */
export function openingBounds(
  saved: WindowState | null,
  workAreas: readonly Rectangle[],
): Rectangle {
  const visible = (a: Rectangle): boolean => {
    if (!saved) return false
    const width = Math.min(saved.x + saved.width, a.x + a.width) - Math.max(saved.x, a.x)
    return width >= 160 && saved.y >= a.y && saved.y + GRIP <= a.y + a.height
  }
  const area = workAreas.find(visible)
  const fit = (want: { width: number; height: number }, a: Rectangle) => ({
    width: Math.max(MIN_SIZE.width, Math.min(want.width, a.width)),
    height: Math.max(MIN_SIZE.height, Math.min(want.height, a.height)),
  })
  if (saved && area) return { x: saved.x, y: saved.y, ...fit(saved, area) }
  const main = workAreas[0]
  const size = fit(DEFAULT_SIZE, main)
  return {
    x: main.x + Math.max(0, Math.round((main.width - size.width) / 2)),
    y: main.y + Math.max(0, Math.round((main.height - size.height) / 2)),
    ...size,
  }
}

/** 無い・壊れているときは null（既定の位置で開くだけなので、理由は問わない）。 */
export function readWindowState(file: string): WindowState | null {
  try {
    const s = JSON.parse(fs.readFileSync(file, 'utf8')) as WindowState
    return [s.x, s.y, s.width, s.height].every(Number.isFinite)
      ? { x: s.x, y: s.y, width: s.width, height: s.height, maximized: s.maximized === true }
      : null
  } catch {
    return null
  }
}

export function writeWindowState(file: string, state: WindowState): void {
  try {
    fs.writeFileSync(file, JSON.stringify(state))
  } catch (e) {
    console.error(`[desktop] 窓の位置を保存できませんでした: ${(e as Error).message}`)
  }
}
