/** 続けて押したとみる間隔と、指のぶれ。 */
const AGAIN_WITHIN = 400
const SAME_SPOT = 8
/** 窓やファイルを1つ出すもの。二度押しでも、出すのは1つだけ。 */
const OPENS_ONE = 'a[target=_blank], [data-once]'

/**
 * 二度押しの2回目が、別のボタンに当たるのを防ぐ。
 * 押したあとに画面が変わり、同じ場所に次のボタンが現れると（「発行する」のあとの「PDF を保存」など）、
 * 2回目の押下がそれを押してしまう。同じボタンを続けて押す操作（ページ送りなど）は、{@link OPENS_ONE} のほかは通す。
 */
export function ignoreStrayClicks(): void {
  let last: { button: Element; text: string | null; at: number; x: number; y: number } | null = null
  window.addEventListener(
    'click',
    (e) => {
      const button = (e.target as Element).closest('button, a.btn, a[target=_blank]')
      if (!button) return
      const now = { button, text: button.textContent, at: e.timeStamp, x: e.clientX, y: e.clientY }
      const again =
        last &&
        now.at - last.at < AGAIN_WITHIN &&
        Math.hypot(now.x - last.x, now.y - last.y) < SAME_SPOT
      const changed = last && (last.button !== now.button || last.text !== now.text)
      // キーで押したときは位置が無い。焦点が移った先のボタンを続けて押すのは、わざとの操作とみる。
      const byKey = e.detail === 0
      const stray =
        again && (changed ? !byKey || last?.button === now.button : button.matches(OPENS_ONE))
      if (stray) {
        e.preventDefault()
        e.stopImmediatePropagation()
      }
      // 押し続けたキーの繰り返しは、離すまで止める。
      if (!stray || !changed) last = now
    },
    true,
  )
}
