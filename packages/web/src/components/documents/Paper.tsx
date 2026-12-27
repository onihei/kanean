import { useState } from 'react'
import { Callout } from '../../ui/layout.js'
import { Dialog } from '../../ui/overlay.js'
import { usePdfSheets } from '../pdfSheets.js'

/**
 * 書類の紙面。渡されるのは送る PDF そのもの。押すと大きく見られる。
 * @param slot 書類を開いた画面ごとの名前。発行して画面が変わっても、同じ紙面を出し続ける。
 */
export function Paper({
  slot,
  bytes,
  error,
  name,
}: {
  slot: string
  bytes: Uint8Array | undefined
  error?: string
  name: string
}) {
  const [large, setLarge] = useState(false)
  return (
    <>
      {error && <Callout kind="error">{error}</Callout>}
      <button
        type="button"
        className="paper panel"
        aria-label={`${name}を大きく見る`}
        disabled={!bytes}
        onClick={() => setLarge(true)}
      >
        <Sheets slot={slot} bytes={bytes} pixelsPerPoint={2} />
      </button>
      {large && (
        <Dialog title={name} variant="modal wide" onClose={() => setLarge(false)}>
          <Sheets slot={slot} bytes={bytes} pixelsPerPoint={3} />
        </Dialog>
      )}
    </>
  )
}

function Sheets({
  slot,
  bytes,
  pixelsPerPoint,
}: {
  slot: string
  bytes: Uint8Array | undefined
  pixelsPerPoint: number
}) {
  const { holder, failed } = usePdfSheets(bytes, pixelsPerPoint, { slot })
  return (
    <>
      <div ref={holder} className="paper-sheets" />
      {failed && <span className="error-text small">{failed}</span>}
    </>
  )
}
