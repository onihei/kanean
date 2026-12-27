import { useSyncExternalStore } from 'react'
import { Icon } from '../ui/Icon.js'

const subscribe = (onChange: () => void) => {
  navigation.addEventListener('currententrychange', onChange)
  return () => navigation.removeEventListener('currententrychange', onChange)
}

/** 窓の上端（macOS のデスクトップ版）。左に信号機ボタンが重なり、つかんで窓を動かせる。右は、ブラウザの代わりの「戻る・進む」。 */
export function WindowBar() {
  const back = useSyncExternalStore(subscribe, () => navigation.canGoBack)
  const forward = useSyncExternalStore(subscribe, () => navigation.canGoForward)
  return (
    <div className="window-bar">
      <button
        type="button"
        className="btn btn-icon btn-sm btn-ghost"
        aria-label="戻る"
        title="戻る（⌘[）"
        disabled={!back}
        onClick={() => history.back()}
      >
        <Icon name="left" />
      </button>
      <button
        type="button"
        className="btn btn-icon btn-sm btn-ghost"
        aria-label="進む"
        title="進む（⌘]）"
        disabled={!forward}
        onClick={() => history.forward()}
      >
        <Icon name="right" />
      </button>
    </div>
  )
}
