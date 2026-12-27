/**
 * プロセス間契約（issue #167）。デスクトップ（配信・ディープリンク受理）・MCP（画面リンク提示・
 * 版ヘッダ）・server（版検査）・web（タブ定義との型接続）が**別々に持っていた定数**を1箇所に。
 * このモジュールは純粋（node 依存なし）＝web からも import できる。
 * 既定パス系（node:os/path が要る）は `@kanean/shared/node`（nodePaths.ts）にある。
 */

/** デスクトップ配信のカスタムスキームとホスト（`kanean://local/`）。 */
export const SCHEME = 'kanean'
export const HOST = 'local'

/** ローカル連携（unix socket）のファイル名。実体は `$DATA_DIR/kanean.sock`（起動中のみ・0600）。 */
export const SOCKET_FILENAME = 'kanean.sock'

/**
 * アプリの画面と、その名前。web のナビ・desktop のメニューとリンクの受理（deepLink）・
 * MCP の提示（openInApp）が、同じ画面を同じ名前で呼ぶ。
 */
export const SCREEN_LABELS = {
  home: 'ホーム',
  services: '取込と確認',
  raw: '取込明細',
  reconcile: '残高の確認',
  entry: '仕訳入力',
  invoices: '請求書',
  journal: '仕訳帳',
  ledger: '総勘定元帳',
  trial: '試算表',
  pl: '損益計算書',
  bs: '貸借対照表',
  trend: '推移表',
  dept: '部門別',
  assets: '固定資産',
  closing: '決算整理',
  proration: '家事按分',
  statement: '決算書',
  incometax: '所得税',
  tax: '消費税',
  filing: '確定申告',
  settings: '設定',
} as const

export type OpenableTab = keyof typeof SCREEN_LABELS

/** リンクで開ける画面。 */
export const OPENABLE_TABS = Object.keys(SCREEN_LABELS) as readonly OpenableTab[]

/**
 * 指定した画面を開くリンク（省略時はアプリを開くだけ）。
 * 画面は hash で指す（web のハッシュルーティングと同じ形・issue #129）。
 * 旧形式 `?tab=…` は生成しないが、受理側（desktop の parseDeepLink）は互換で読める。
 */
export function screenLink(tab?: OpenableTab | null): string {
  const base = `${SCHEME}://${HOST}/`
  return tab ? `${base}#${tab}` : base
}

/**
 * `/api/desktop/mcp-bundle` の応答（MCP バンドル書き出しの可否と導入手順）。
 * desktop（bundleStatus が生成）と web（AiLinkPanel が表示）のワイヤ型。
 */
export interface BundleStatus {
  /** この経路で書き出せるか（＝デスクトップ版で動いていて、同梱物がある）。 */
  available: boolean
  /** 導入手順。利用者にそのまま提示する。 */
  steps: string[]
}

/**
 * 対象帳簿を指定するヘッダ（books spec の解決順1）。server（解決）と web（送出）が**同じ定数**を読む。
 * 別々に文字列で持つと、片方だけ綴りがずれても帳簿が1冊の間は暗黙解決で動いてしまい、
 * 2冊目を作った瞬間に全 API が 400 になる。
 */
export const BOOK_HEADER = 'X-Book-Id'

/** MCP クライアントが版を名乗るヘッダ。値は `<name>/<version>`（解析は server/mcp/link.ts）。 */
export const CLIENT_HEADER = 'x-kanean-client'

/** `<name>/<version>` の生成（送る側はこれを使い、書式を手で組まない）。 */
export function formatClientHeader(name: string, version: string): string {
  return `${name}/${version}`
}

/** 対象の会計年度（西暦4桁）を指定するリクエストヘッダ。省略すると、開いている年度が対象になる。 */
export const FISCAL_YEAR_HEADER = 'X-Fiscal-Year'
