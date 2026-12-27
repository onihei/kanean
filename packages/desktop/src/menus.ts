import type { ContextMenuParams, MenuItemConstructorOptions } from 'electron'
import { SCREEN_LABELS, type OpenableTab } from '@kanean/shared'

/**
 * メニューバーと右クリックのメニュー。
 * Electron の既定は英語で、開発者向けの項目が並び、右クリックには何も出ない。
 */

export interface MenuActions {
  /** 画面を開く。`journal` のほか、`invoices/new/invoice` のような画面の中の場所も指せる。 */
  open: (hash: string) => void
  /** 画面が自分で持っているショートカットを、メニューから選んだときに伝える（K=検索・移動 / F=この画面で検索）。 */
  press: (key: 'k' | 'f') => void
  print: () => void
  back: () => void
  forward: () => void
  reload: () => void
  openCorner: () => void
  showDataFolder: () => void
}

const separator: MenuItemConstructorOptions = { type: 'separator' }

/** 「移動」に並べる画面。サイドバーと同じ順で、よく使うものに番号のショートカットを付ける。 */
const SCREENS: readonly (readonly (readonly [OpenableTab, number?])[])[] = [
  [['home', 1]],
  [['services', 2], ['raw'], ['reconcile'], ['entry', 3], ['invoices', 4]],
  [
    ['journal', 5],
    ['ledger', 6],
  ],
  [['trial'], ['pl', 7], ['bs', 8], ['trend'], ['dept']],
  [['assets'], ['closing', 9], ['proration'], ['statement'], ['incometax'], ['tax'], ['filing', 0]],
]

export function appMenu(
  actions: MenuActions,
  { dev }: { dev: boolean },
): MenuItemConstructorOptions[] {
  const screen = ([tab, n]: readonly [OpenableTab, number?]): MenuItemConstructorOptions => ({
    label: SCREEN_LABELS[tab],
    accelerator: n === undefined ? undefined : `CmdOrCtrl+${n}`,
    click: () => actions.open(tab),
  })
  return [
    {
      label: 'Kanean',
      submenu: [
        { label: 'Kanean について', role: 'about' },
        separator,
        { label: '設定…', accelerator: 'CmdOrCtrl+,', click: () => actions.open('settings') },
        separator,
        { label: 'サービス', role: 'services' },
        separator,
        { label: 'Kanean を非表示', role: 'hide' },
        { label: 'ほかを非表示', role: 'hideOthers' },
        { label: 'すべてを表示', role: 'unhide' },
        separator,
        { label: 'Kanean を終了', role: 'quit' },
      ],
    },
    {
      label: 'ファイル',
      submenu: [
        { label: '仕訳を入力', accelerator: 'CmdOrCtrl+N', click: () => actions.open('entry') },
        {
          label: '請求書を作る',
          accelerator: 'Shift+CmdOrCtrl+N',
          click: () => actions.open('invoices/new/invoice'),
        },
        separator,
        { label: 'プリント…', accelerator: 'CmdOrCtrl+P', click: actions.print },
        separator,
        { label: 'ウインドウを閉じる', role: 'close' },
      ],
    },
    {
      label: '編集',
      submenu: [
        ...editItems,
        separator,
        { label: 'この画面で検索', accelerator: 'CmdOrCtrl+F', click: () => actions.press('f') },
        { label: '検索・移動…', accelerator: 'CmdOrCtrl+K', click: () => actions.press('k') },
      ],
    },
    {
      label: '表示',
      submenu: [
        { label: '戻る', accelerator: 'CmdOrCtrl+[', click: actions.back },
        { label: '進む', accelerator: 'CmdOrCtrl+]', click: actions.forward },
        { label: '読み込み直す', accelerator: 'CmdOrCtrl+R', click: actions.reload },
        separator,
        { label: '実際のサイズ', role: 'resetZoom' },
        { label: '拡大', role: 'zoomIn' },
        { label: '縮小', role: 'zoomOut' },
        separator,
        { label: 'フルスクリーンの切り替え', role: 'togglefullscreen' },
        ...(dev ? [separator, { label: '開発者ツール', role: 'toggleDevTools' } as const] : []),
      ],
    },
    {
      label: '移動',
      submenu: SCREENS.flatMap((group, i) => [...(i > 0 ? [separator] : []), ...group.map(screen)]),
    },
    {
      label: 'ウインドウ',
      role: 'window',
      submenu: [
        { label: 'しまう', role: 'minimize' },
        { label: '拡大／縮小', role: 'zoom' },
        separator,
        { label: 'すべてを手前に移動', role: 'front' },
      ],
    },
    {
      label: 'ヘルプ',
      role: 'help',
      submenu: [
        { label: '確定申告書等作成コーナーを開く', click: actions.openCorner },
        { label: 'データの保管場所を開く', click: actions.showDataFolder },
      ],
    },
  ]
}

const editItems: readonly MenuItemConstructorOptions[] = [
  { label: '取り消す', role: 'undo' },
  { label: 'やり直す', role: 'redo' },
  separator,
  { label: 'カット', role: 'cut' },
  { label: 'コピー', role: 'copy' },
  { label: 'ペースト', role: 'paste' },
  { label: 'すべてを選択', role: 'selectAll' },
]

/** 右クリックのメニュー。入力欄では編集、選んだ文字の上ではコピー。どちらでもなければ出さない。 */
export function contextMenu(
  p: Pick<ContextMenuParams, 'isEditable' | 'selectionText' | 'editFlags'>,
): MenuItemConstructorOptions[] {
  if (p.isEditable) {
    return [
      { label: 'カット', role: 'cut', enabled: p.editFlags.canCut },
      { label: 'コピー', role: 'copy', enabled: p.editFlags.canCopy },
      { label: 'ペースト', role: 'paste', enabled: p.editFlags.canPaste },
      separator,
      { label: 'すべてを選択', role: 'selectAll', enabled: p.editFlags.canSelectAll },
    ]
  }
  return p.selectionText.trim() === '' ? [] : [{ label: 'コピー', role: 'copy' }]
}
