import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { App, OpenDialogOptions } from 'electron'

/** 開いてから、最初に控えるまでの間。画面の読み込みと重ならないようにする。 */
const FIRST_MS = 10_000
/** 開いたままにしているときに、控える間隔。 */
const EVERY_MS = 6 * 60 * 60 * 1000
/** 終わるときに、控えを待つ長さの上限。置き場所の返事が無くても、終われなくならないようにする。 */
const LIMIT_MS = 60_000

/**
 * 帳簿の控えを取る時機（desktop-app spec「閉じるときに控える」）。
 *
 * - 閉じるとき …… ふだんはここで足りる。窓を先に消し、控え終えてからプロセスを終える
 * - 開いたあと …… 前回が強制終了だったときの取りこぼしを拾う
 * - 開いている間 …… 何日も閉じない人のため
 *
 * どれも変わった帳簿だけを控えるので、重ねて呼んでも害は無い。
 */
export function scheduleBackups(
  app: Pick<App, 'on' | 'exit' | 'relaunch'>,
  backup: () => Promise<void>,
): void {
  const run = () => backup().catch((e: unknown) => console.error('[desktop] 控えられません', e))
  setTimeout(run, FIRST_MS)
  setInterval(run, EVERY_MS)

  app.on('will-quit', (event) => {
    event.preventDefault()
    // 控えている間に、もう一度開こうとした。二重には起動できないので、終えてから開き直す。
    let again = false
    const reopen = () => (again = true)
    app.on('activate', reopen)
    app.on('second-instance', reopen)
    void Promise.race([run(), new Promise((resolve) => setTimeout(resolve, LIMIT_MS))]).then(() => {
      if (again) app.relaunch()
      app.exit()
    })
  })
}

/** 控えの置き場所を選ぶか、別のパソコンで取った控えを探すか。 */
export type FolderPurpose = 'keep' | 'find'

/** フォルダを選ぶダイアログ。Mac の外にも残るように、使えるなら iCloud Drive から始める。 */
export function folderDialog(purpose: FolderPurpose, home = os.homedir()): OpenDialogOptions {
  const cloud = path.join(home, 'Library/Mobile Documents/com~apple~CloudDocs')
  return {
    ...(fs.existsSync(cloud) && { defaultPath: cloud }),
    ...(purpose === 'keep'
      ? {
          message: '控えを置くフォルダを選んでください（中に「Kanean の控え」を作ります）',
          buttonLabel: 'ここに置く',
          properties: ['openDirectory', 'createDirectory'],
        }
      : {
          message: '「Kanean の控え」のフォルダを選んでください',
          buttonLabel: 'この中を探す',
          properties: ['openDirectory'],
        }),
  }
}
