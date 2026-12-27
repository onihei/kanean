/**
 * 画面を移ったときの、縦の位置。新しく開いた画面は先頭から、戻る・進むで来た画面は前に見ていた位置から始める。
 *
 * ハッシュだけが変わる移り方では、ブラウザは位置を変えない（前の画面で送った分だけ、途中から始まってしまう）。
 * 履歴の1つずつに番号を付けて、離れたときの位置を覚えておく。
 */

interface Stamp {
  stamp: number
  /** 1つ前の履歴のハッシュ。「一覧に戻る」を、履歴を戻ることで行うのに使う。 */
  from: string | null
}
const stampOf = (state: unknown): Stamp | null =>
  typeof state === 'object' && state !== null && 'stamp' in state ? (state as Stamp) : null

const positions = new Map<number, number>()
let last = 0
let current = 0
let hash = ''

/** 前の位置まで送る。中身が届くまでは足りない高さにしか送れないので、届くまで（人が動かすまで）続ける。 */
let restoring = 0
function restore(y: number): void {
  const turn = ++restoring
  const until = performance.now() + 2000
  const step = () => {
    if (turn !== restoring) return
    window.scrollTo({ top: y, behavior: 'instant' })
    if (window.scrollY < y - 1 && performance.now() < until) requestAnimationFrame(step)
  }
  step()
}

export function trackScroll(): void {
  history.scrollRestoration = 'manual'
  // 読み込み直したときは、残っている番号に続ける。
  const known = stampOf(history.state)
  last = current = known?.stamp ?? 1
  if (!known) history.replaceState({ stamp: current, from: null } satisfies Stamp, '')
  hash = window.location.hash

  window.addEventListener('hashchange', () => {
    const before = hash
    hash = window.location.hash
    const seen = stampOf(history.state)
    if (seen) {
      if (seen.stamp === current) return // 履歴に積まない置き換え
      current = seen.stamp
      restore(positions.get(current) ?? 0)
      return
    }
    last = current = Math.max(last, current) + 1
    history.replaceState({ stamp: current, from: before } satisfies Stamp, '')
    restore(0)
  })
  window.addEventListener('scroll', () => positions.set(current, window.scrollY), { passive: true })
  for (const type of ['wheel', 'pointerdown', 'keydown', 'touchstart'] as const)
    window.addEventListener(type, () => restoring++, { passive: true, capture: true })
}

/** 「一覧に戻る」のリンクを押したとき、その画面から来ていれば履歴を戻る（見ていた位置に戻り、履歴も増えない）。戻ったら true。 */
export function backTo(href: string): boolean {
  if (stampOf(history.state)?.from !== href) return false
  history.back()
  return true
}
