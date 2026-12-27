/** 続けて押したとみる間隔と、指のぶれ。 */
export const AGAIN_WITHIN = 400
const SAME_SPOT = 8
/** 押すと画面が変わるもの。表の行は、押すと詳細が開く。 */
const PRESSABLE = 'button, a, tr'
/** 入力欄。ラベルを押すと欄の click も続けて届くので、二度押しとは見分けられない。 */
const FIELD = 'label, input, select, textarea'
/** 窓やファイルを1つ出すもの。二度押しでも、出すのは1つだけ。 */
const OPENS_ONE = 'a[target=_blank], [data-once]'

/**
 * 二度押しの2回目が、別のものに当たるのを防ぐ。
 * 押したあとに画面が変わり、同じ場所に次のボタンや表の行が現れると（「発行する」のあとの「PDF を保存」、「削除」のあとの別の仕訳など）、
 * 2回目の押下がそれを押してしまう。同じものを続けて押す操作（ページ送りなど）は、{@link OPENS_ONE} のほかは通す。
 */
export function ignoreStrayClicks(): void {
  let last: { button: Element; text: string | null; at: number; x: number; y: number } | null = null
  window.addEventListener(
    'click',
    (e) => {
      const target = e.target as Element
      const button = target.closest(FIELD) ? null : target.closest(PRESSABLE)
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
