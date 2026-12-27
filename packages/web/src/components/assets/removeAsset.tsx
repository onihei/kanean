import { api, type FixedAssetView } from '../../api.js'
import { ask, attempt } from '../../ui/overlay.js'

const purchaseText = ({ intake, purchaseEntryId }: FixedAssetView): string =>
  intake
    ? '台帳に追加したときに作った事業主借の仕訳も消えます。'
    : purchaseEntryId === null
      ? ''
      : '買ったときの仕訳は残ります。'

/** 台帳から消す。消したら true。 */
export async function removeAsset(asset: FixedAssetView): Promise<boolean> {
  const { ok } = await ask({
    title: `「${asset.name}」を台帳から消しますか？`,
    body: `償却の計算と、入れてある償却の仕訳がなくなります。${purchaseText(asset)}手放したのなら、消さずに除却・売却を記録してください。`,
    okLabel: '台帳から消す',
    danger: true,
  })
  return ok && attempt(() => api.deleteAsset(asset.id), '台帳から消しました')
}
