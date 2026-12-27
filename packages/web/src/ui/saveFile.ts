import { api } from '../api.js'
import { inDesktop } from '../lib/shell.js'
import { toast, toastError } from './overlay.js'

/**
 * サーバが作るファイル（CSV・PDF）を保存する。
 * デスクトップ版では保存先を選ぶ画面が続けて出て、そこでやめることもできるので、「保存しました」とは言わない。
 */
export async function saveFile(path: string, filename: string): Promise<void> {
  try {
    const warning = await api.download(path, filename)
    if (warning) toastError(new Error(warning))
    else if (!inDesktop) toast(`${filename} を保存しました`)
  } catch (e) {
    toastError(e)
  }
}
