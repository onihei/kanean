import { BrowserWindow, Menu, screen, shell, type WebContents } from 'electron'
import { screenLink, type OpenableTab } from '@kanean/shared'
import { linkTarget } from './links.js'
import { contextMenu, type MenuActions } from './menus.js'
import { MIN_SIZE, openingBounds, readWindowState, writeWindowState } from './windowState.js'

/** 業務の窓。1つだけ開き、閉じたらアプリも終わる（desktop-app spec「アプリ寿命に閉じたプロセス」）。 */

/** 証憑や印刷の仕上がりを見せる窓。PDF の表示には、Chromium 内蔵のビューア（plugins）が要る。 */
const VIEWER = {
  width: 900,
  height: 1000,
  webPreferences: { plugins: true, spellcheck: false },
} as const

/** 確定申告書等作成コーナー。 */
const CORNER_URL = 'https://www.keisan.nta.go.jp/'

/** 画面の地の色（web の --c-bg）。描画が済むまでと、窓を広げた瞬間に、白く光らせない。 */
const BACKGROUND = '#f5f7f4'

export function createMainWindow({
  stateFile,
  tab,
}: {
  stateFile: string
  tab: OpenableTab | null
}): BrowserWindow {
  const saved = readWindowState(stateFile)
  const primary = screen.getPrimaryDisplay()
  const workAreas = [primary, ...screen.getAllDisplays().filter((d) => d.id !== primary.id)].map(
    (d) => d.workArea,
  )
  const win = new BrowserWindow({
    ...openingBounds(saved, workAreas),
    minWidth: MIN_SIZE.width,
    minHeight: MIN_SIZE.height,
    show: false,
    title: 'Kanean',
    backgroundColor: BACKGROUND,
    // macOS では窓の枠を出さず、サイドバーの上端に信号機ボタンを重ねる（web の WindowBar と対）。
    ...(process.platform === 'darwin'
      ? { titleBarStyle: 'hidden', trafficLightPosition: { x: 15, y: 14 } }
      : {}),
    webPreferences: { contextIsolation: true, nodeIntegration: false, spellcheck: false },
  })
  if (saved?.maximized) win.maximize()
  // 保存ボタンの無い欄に打ったばかりの内容を、送り終えてから閉じる（web の lib/unsaved.ts）。
  let written = false
  win.on('close', (e) => {
    writeWindowState(stateFile, { ...win.getNormalBounds(), maximized: win.isMaximized() })
    if (written) return
    e.preventDefault()
    void askPage(win, 'finishWriting').then(() => {
      written = true
      win.close()
    })
  })
  win.once('ready-to-show', () => win.show())
  guard(win.webContents)
  loadHash(win, tab)
  return win
}

/** 画面の側の用意（web の lib/unsaved.ts）が済むのを待つ。返事が無くても、3秒で先へ進む。 */
const askPage = (win: BrowserWindow, name: 'finishWriting' | 'leaveScreen'): Promise<unknown> =>
  Promise.race([
    win.webContents.executeJavaScript(`window.${name}?.()`).catch(() => {}),
    new Promise((r) => setTimeout(r, 3000)),
  ])

/** いまの画面を離れる。打ったばかりの内容を保存してから移り、書きかけのダイアログが残るときは移らない。 */
async function leaveThen(win: BrowserWindow, move: () => void): Promise<void> {
  const stay = !win.webContents.isLoading() && (await askPage(win, 'leaveScreen')) === false
  if (!stay && !win.isDestroyed()) move()
}

/** 開いている窓で、画面を移る。 */
export const openScreen = (win: BrowserWindow, hash: string | null): void =>
  void leaveThen(win, () => loadHash(win, hash))

/** 印刷の仕上がりを見せる窓。path はアプリ内配信のパス。 */
export function openViewer(path: string): BrowserWindow {
  const win = new BrowserWindow(VIEWER)
  guard(win.webContents)
  win
    .loadURL(new URL(path, screenLink()).href)
    .catch((e: Error) => console.error(`[desktop] ${path} を開けませんでした: ${e.message}`))
  return win
}

/**
 * 画面遷移。`loadURL` は別ナビゲーションによる打ち切り等で reject しうるため、必ずここで受ける。
 * 受けないと unhandledRejection（＝「起動に失敗しました」＋ `app.exit(1)`）へ流れ、
 * 稼働中のリンク遷移の失敗でアプリごと落ちてしまう（issue #243。#148 と同種の未捕捉 Promise）。
 * ERR_ABORTED は Playwright でも成功扱いの正常系（runtime/electron.mjs の goto と同じ規約）。
 */
function loadHash(win: BrowserWindow, hash: string | null): void {
  const url = hash ? `${screenLink()}#${hash}` : screenLink()
  win.loadURL(url).catch((e: unknown) => {
    const code = String((e as { code?: unknown })?.code ?? (e as Error)?.message ?? e)
    if (!/ERR_ABORTED/.test(code)) console.error(`[desktop] 画面遷移に失敗: ${url}（${code}）`)
  })
}

/** 窓の中身がアプリの外へ出ないようにし、右クリックのメニューを付ける。証憑などの別窓にも同じことをする。 */
function guard(contents: WebContents): void {
  contents.setWindowOpenHandler(({ url }) => {
    const target = linkTarget(url)
    if (target === 'browser') void shell.openExternal(url)
    if (target !== 'app') return { action: 'deny' }
    return { action: 'allow', overrideBrowserWindowOptions: VIEWER }
  })
  contents.on('did-create-window', (child) => guard(child.webContents))
  // ファイルを画面に落としたときなど、アプリの外への移動は止める。
  contents.on('will-navigate', (e) => {
    if (linkTarget(e.url) !== 'app') e.preventDefault()
  })
  contents.on('context-menu', (_e, params) => {
    const items = contextMenu(params)
    if (items.length > 0) Menu.buildFromTemplate(items).popup()
  })
}

/** メニューから、いまの窓を操作する。 */
export function windowActions(
  current: () => BrowserWindow | null,
  {
    printPreview,
    showDataFolder,
  }: { printPreview: (win: BrowserWindow) => void; showDataFolder: () => void },
): MenuActions {
  const withWindow = (work: (win: BrowserWindow) => void) => {
    const win = current()
    if (!win) return
    if (win.isMinimized()) win.restore()
    win.focus()
    work(win)
  }
  return {
    open: (hash) => withWindow((win) => openScreen(win, hash)),
    press: (key) =>
      withWindow(
        (win) =>
          void win.webContents.executeJavaScript(
            `(document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', { key: '${key}', metaKey: true, bubbles: true, cancelable: true }))`,
          ),
      ),
    print: () => {
      const win = BrowserWindow.getFocusedWindow()
      // 証憑や仕上がりの窓は、いま見えているものがそのまま刷るもの。
      if (win && win !== current()) win.webContents.print()
      else withWindow(printPreview)
    },
    back: () =>
      withWindow((win) => void leaveThen(win, () => win.webContents.navigationHistory.goBack())),
    forward: () =>
      withWindow((win) => void leaveThen(win, () => win.webContents.navigationHistory.goForward())),
    reload: () => withWindow((win) => void leaveThen(win, () => win.webContents.reload())),
    openCorner: () => void shell.openExternal(CORNER_URL),
    showDataFolder,
  }
}
