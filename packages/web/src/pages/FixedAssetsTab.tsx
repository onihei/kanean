import { AssetDetail } from '../components/assets/AssetDetail.js'
import { AssetList } from '../components/assets/AssetList.js'

/** 固定資産。一覧（台帳）と、1件ごとの償却。 */
export function FixedAssetsTab({ scheduleId }: { scheduleId?: number }) {
  return scheduleId === undefined ? <AssetList /> : <AssetDetail key={scheduleId} id={scheduleId} />
}
