import { Hono } from 'hono'
import type { BookVariables } from '../../books/middleware.js'
import type { DbRouter } from '../../db/router.js'
import { buildHome } from '../../home/home.js'
import { bookHelpers } from '../helpers.js'

/** ホームに出す「やること」・口座の残高・入金の予定。 */
export function homeRoutes(router: DbRouter): Hono<{ Variables: BookVariables }> {
  const app = new Hono<{ Variables: BookVariables }>()
  const { withYearOrNull } = bookHelpers(router)

  app.get('/home', (c) => c.json({ home: withYearOrNull(c, (db, fyId) => buildHome(db, fyId)) }))

  return app
}
