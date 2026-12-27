import { SCHEME } from '@kanean/shared'

/** デスクトップ版の窓の中か。開発中にブラウザで開いたときは false。 */
export const inDesktop = location.protocol === `${SCHEME}:`

/** 窓の上端を画面の側で描くか。macOS のデスクトップ版は枠を出さず、信号機ボタンをサイドバーの上に重ねている。 */
export const drawsWindowBar = inDesktop && navigator.userAgent.includes('Macintosh')
