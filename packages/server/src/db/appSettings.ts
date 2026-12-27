import { eq } from 'drizzle-orm'
import { appSettings } from './control/schema.js'
import type { DbRouter } from './router.js'

/** アプリ全体の設定（control plane の app_settings）。妥当かどうかは、使う側が確かめる。 */
export function readSetting(router: DbRouter, key: string): string | null {
  return (
    router.controlDb().select().from(appSettings).where(eq(appSettings.key, key)).get()?.value ??
    null
  )
}

/** value が null なら、設定を消す（既定に戻す）。 */
export function writeSetting(
  router: DbRouter,
  key: string,
  value: string | null,
  updatedAt = new Date().toISOString(),
): void {
  const control = router.controlDb()
  if (value === null) {
    control.delete(appSettings).where(eq(appSettings.key, key)).run()
    return
  }
  control
    .insert(appSettings)
    .values({ key, value, updatedAt })
    .onConflictDoUpdate({ target: appSettings.key, set: { value, updatedAt } })
    .run()
}
