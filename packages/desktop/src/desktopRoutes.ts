import { Hono } from 'hono'
import type { FolderPurpose } from './backups.js'
import { bundleStatus, exportBundle, type BundleEnv } from './mcpBundle.js'

export interface DesktopEnv extends BundleEnv {
  /** 巡回のログイン状態を捨てる。デスクトップでしか行えない（Electron のセッション操作）。 */
  forgetAcquisitionLogins?: () => Promise<void>
  /** フォルダを選んでもらう。やめたときは null。 */
  chooseFolder: (purpose: FolderPurpose) => Promise<string | null>
  /** 控えの置き場所を Finder で開く。 */
  showBackupFolder: () => void
  /** いまの画面を、印刷の仕上がりとして別の窓で開く。 */
  print: () => Promise<void>
  /** 開いている仕上がりの PDF。窓を閉じたあとは null。 */
  printed: (id: string) => Uint8Array<ArrayBuffer> | null
}

/**
 * デスクトップ版だけが持つルート（`/api/desktop/*`）。
 *
 * UI との通信はすべて HTTP に一本化されている（preload も IPC も持たない）。
 * Finder での提示のように **Electron 側にしか無い操作**は、ここに足して同じ経路で使う（design D9）。
 *
 * 開発時（Vite + server 単体）はこのルートが存在しないので **404 になる**。
 * 設定画面はそれを見て「デスクトップ版で操作してください」と案内できる
 * ＝「押せるのに何も起きない」状態を作らずに済む。
 */
export function desktopRoutes(env: DesktopEnv): Hono {
  const app = new Hono()

  app.get('/desktop/mcp-bundle', (c) => c.json(bundleStatus(env)))

  app.post('/desktop/mcp-bundle/export', (c) => {
    try {
      return c.json(exportBundle(env))
    } catch (err) {
      return c.json({ error: (err as Error).message }, 500)
    }
  })

  // 巡回のログイン状態の破棄。**保存しているのは秘密**なので、消す導線を必ず持つ
  // （acquisition spec「巡回セッションの秘密としての扱い」）。
  app.post('/desktop/acquisition/forget-logins', async (c) => {
    if (!env.forgetAcquisitionLogins) return c.json({ error: 'このビルドでは行えません' }, 404)
    await env.forgetAcquisitionLogins()
    return c.json({ ok: true })
  })

  app.post('/desktop/choose-folder', async (c) => {
    const { purpose } = await c.req.json<{ purpose: FolderPurpose }>()
    return c.json({ path: await env.chooseFolder(purpose) })
  })
  app.post('/desktop/backup-folder/show', (c) => {
    env.showBackupFolder()
    return c.json({ ok: true })
  })

  app.post('/desktop/print', async (c) => {
    await env.print()
    return c.json({ ok: true })
  })
  app.get('/desktop/print/:id/:name', (c) => {
    const pdf = env.printed(c.req.param('id'))
    return pdf ? c.body(pdf, 200, { 'Content-Type': 'application/pdf' }) : c.notFound()
  })

  return app
}
