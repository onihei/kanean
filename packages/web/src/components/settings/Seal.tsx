import { useState } from 'react'
import { api } from '../../api.js'
import { useQuery } from '../../lib/query.js'
import { FileDrop } from '../../ui/FileDrop.js'
import { attempt } from '../../ui/overlay.js'

/** 請求書などに載せる、角印かロゴの画像。 */
export function Seal() {
  const seal = useQuery('seal', null, api.seal).data
  const [busy, setBusy] = useState(false)
  const set = async ([file]: File[]) => {
    setBusy(true)
    await attempt(() => api.setSeal(file), '画像を保存しました')
    setBusy(false)
  }
  return (
    <div className="field wide">
      角印・ロゴ
      <div className="seal">
        {seal && (
          <>
            <img src={api.attachmentUrl(seal.id)} alt="登録してある角印・ロゴ" />
            <button
              type="button"
              className="btn-link small"
              onClick={() => void attempt(api.removeSeal, '画像を外しました')}
            >
              外す
            </button>
          </>
        )}
        <FileDrop
          kinds="PNG か JPEG の画像"
          icon="upload"
          accept=".png,.jpg,.jpeg,image/png,image/jpeg"
          multiple={false}
          label={seal ? '別の画像を選ぶか、ここに置く' : '画像を選ぶか、ここに置く'}
          busy={busy}
          onFiles={(files) => void set(files)}
        />
      </div>
      <span className="hint">
        無くてもかまいません。請求書・見積書などの、屋号の右に重ねて載ります。背景が透明な PNG
        だと、きれいに重なります。
      </span>
    </div>
  )
}
