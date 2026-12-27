import { HOST, SCHEME } from './protocol.js'

/**
 * 画面に置いたリンクの行き先（desktop-app spec「外部サイトへのリンク」）。
 *
 * アプリの窓で開くのは自分の配信だけ。外のサイトは既定のブラウザに渡すが、渡すのも国税庁のサイトに限る
 * ＝取引先名や摘要に紛れ込んだ URL から、どこかへ飛ばされることはない。
 */

/** 国税庁のサイト（確定申告書等作成コーナー・適格請求書発行事業者公表サイト・タックスアンサー）。 */
const OFFICIAL_DOMAIN = 'nta.go.jp'

export type LinkTarget = 'app' | 'browser' | 'none'

export function linkTarget(raw: string): LinkTarget {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return 'none'
  }
  if (url.protocol === `${SCHEME}:`) return url.hostname === HOST ? 'app' : 'none'
  const official = url.hostname === OFFICIAL_DOMAIN || url.hostname.endsWith(`.${OFFICIAL_DOMAIN}`)
  return url.protocol === 'https:' && official ? 'browser' : 'none'
}
