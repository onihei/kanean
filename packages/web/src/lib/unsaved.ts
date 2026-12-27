/**
 * 窓を閉じるときや、メニューから画面を移るときに、打ったばかりの内容を失わないための仕掛け。
 * 欄を離れたとき・打つそばから保存する画面には保存ボタンが無く、打った人はもう保存されたと思っている。
 * デスクトップ版は、窓を閉じる前に finishWriting を、画面を移る前に leaveScreen を呼んで待つ
 * （desktop の mainWindow.ts）。
 */

const sending = new Set<Promise<unknown>>()
const flushes = new Set<() => Promise<unknown>>()

/** 送った書き込みを、終わるまで覚えておく。 */
export function trackWrite<T>(write: Promise<T>): Promise<T> {
  const done = () => sending.delete(write)
  sending.add(write)
  write.then(done, done)
  return write
}

/** 打ち終わりを待っている保存を、すぐに送る方法を登録する。返り値で外す。 */
export function flushOnClose(flush: () => Promise<unknown>): () => void {
  flushes.add(flush)
  return () => void flushes.delete(flush)
}

/** 書きかけの欄を離れたことにして、保存がすべて終わるのを待つ。 */
export async function finishWriting(): Promise<void> {
  if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
  await new Promise((r) => setTimeout(r)) // 欄を離れたときの保存が走り出すのを待つ
  await Promise.allSettled([...flushes].map((flush) => flush()))
  await Promise.allSettled([...sending])
}

/**
 * ほかの画面へ移る用意をする。書きかけの欄を保存し、開いているダイアログを閉じる。
 * ダイアログが閉じなければ（打った内容を捨ててよいか尋ねているなど）false を返し、移るのをやめてもらう。
 */
export async function leaveScreen(): Promise<boolean> {
  for (let top = topDialog(); top; top = topDialog()) {
    top.requestClose()
    await new Promise((r) => setTimeout(r))
    if (top.open) return false
  }
  await finishWriting()
  return true
}

/** いちばん手前に開いているダイアログ。 */
export const topDialog = (): HTMLDialogElement | undefined =>
  [...document.querySelectorAll<HTMLDialogElement>('dialog[open]')].at(-1)

declare global {
  interface Window {
    finishWriting: typeof finishWriting
    leaveScreen: typeof leaveScreen
  }
}
