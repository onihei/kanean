import { useState } from 'react'
import { api, type AppMode } from '../api.js'
import { APP_MODE_CHOICES } from '../lib/labels.js'
import { Icon } from '../ui/Icon.js'
import { toastError } from '../ui/overlay.js'
import { Welcome } from '../ui/Welcome.js'

/**
 * アプリモードの初回選択（app-mode spec）。役割ではなく「何をしたいか」で聞く。
 * 選び間違いを恐れずに済むよう、あとから変えられることも伝える。
 */
export function ModeSetup({ onDone }: { onDone: (mode: AppMode) => void }) {
  const [busy, setBusy] = useState(false)
  const choose = (mode: AppMode) => {
    setBusy(true)
    api
      .setAppMode(mode)
      .then(onDone)
      .catch((e: unknown) => {
        toastError(e)
        setBusy(false)
      })
  }
  return (
    <Welcome
      title="どちらの使い方をしますか？"
      lead="起動したときの画面と、表示するメニューが変わります。あとから設定の「アプリモード」で変えられます。"
    >
      {APP_MODE_CHOICES.map((c) => (
        <button
          key={c.mode}
          type="button"
          className="choice"
          disabled={busy}
          onClick={() => choose(c.mode)}
        >
          <Icon name={c.mode === 'personal' ? 'journal' : 'building'} size={22} />
          <span className="grow">
            <strong>{c.action}</strong>
            <span className="sub small">{c.detail}</span>
          </span>
          <Icon name="right" />
        </button>
      ))}
    </Welcome>
  )
}
