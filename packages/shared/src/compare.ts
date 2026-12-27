import type { CompareCell } from './api/reports.js'
import { yen } from './money.js'

/** 増減率を書く上限（%）。前期の額がごく小さいと何千%にもなり、読んでも比べたことにならない。 */
const PCT_LIMIT = 1000

/**
 * 当期と前期の比較。増減率は増減 ÷ 前期を小数1桁に丸める。
 * 前期が0以下のとき（0・赤字）と、上限に届くときは、率では比べられないので null にする。
 */
export function compareCell(current: number, prior: number): CompareCell {
  const delta = current - prior
  const magnitude = prior > 0 ? Math.round((Math.abs(delta) / prior) * 1000) / 10 : PCT_LIMIT
  const deltaPct =
    magnitude >= PCT_LIMIT ? null : magnitude === 0 ? 0 : delta < 0 ? -magnitude : magnitude
  return { current: yen(current), prior: yen(prior), delta: yen(delta), deltaPct }
}
