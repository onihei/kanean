import { Hono } from 'hono'
import type {
  AssetPreviewInput,
  AssetPurchase,
  DisposalInput,
  FixedAssetInput,
  OutsideChoice,
} from '@kanean/shared'
import type { DbRouter } from '../../db/router.js'
import type { BookVariables } from '../../books/middleware.js'
import { requireFiscalYear } from '../../db/lookups.js'
import { assetRegister, setNotAsset } from '../../fixedAssets/books.js'
import { disposeFixedAsset, previewDisposal, undoDisposal } from '../../fixedAssets/disposal.js'
import { cancelDepreciation, postDepreciation } from '../../fixedAssets/posting.js'
import {
  createFixedAsset,
  deleteFixedAsset,
  fixedAssetSchedule,
  linkPurchase,
  previewAsset,
  setChosenAmount,
  updateFixedAsset,
} from '../../fixedAssets/register.js'
import { DomainError } from '../errors.js'
import { bookHelpers, intParam, type YearContext } from '../helpers.js'

type JsonContext = YearContext & {
  req: { json: () => Promise<unknown>; param: (name: string) => string | undefined }
}

const bodyOf = async <T>(c: JsonContext): Promise<T> => {
  const body = await c.req.json().catch(() => null)
  if (typeof body !== 'object' || body === null) throw new DomainError('JSON body が必要')
  return body as T
}

const idOf = (c: JsonContext, name = 'id'): number => {
  const id = intParam(c, name)
  if (id === null) throw new DomainError('id が不正')
  return id
}

/** 固定資産のルート（台帳・試算・償却の仕訳・除却と売却・帳簿との照合）。 */
export function fixedAssetsRoutes(router: DbRouter): Hono<{ Variables: BookVariables }> {
  const app = new Hono<{ Variables: BookVariables }>()
  const { dbOf, withYearOrNull, requireYear, requireOpenYear } = bookHelpers(router)
  /** 選んだ年度の年分。 */
  const selectedYear = (c: YearContext): number => {
    const { db, fyId } = requireYear(c)
    return Number(requireFiscalYear(db, fyId).startDate.slice(0, 4))
  }

  app.get('/fixed-assets', (c) =>
    c.json({ register: withYearOrNull(c, (db, fyId) => assetRegister(db, fyId)) }),
  )
  app.get('/fixed-assets/:id/schedule', (c) =>
    c.json({ schedule: fixedAssetSchedule(dbOf(c), idOf(c), selectedYear(c)) }),
  )
  // 選べる償却のしかたごとの、今年の経費。台帳は変えない。
  app.post('/fixed-assets/preview', async (c) => {
    const { id, ...input } = await bodyOf<AssetPreviewInput & { id?: number }>(c)
    return c.json({ preview: previewAsset(dbOf(c), input, selectedYear(c), id) })
  })
  app.post('/fixed-assets', async (c) => {
    const { purchase, bookIntake, ...input } = await bodyOf<
      FixedAssetInput & { purchase?: AssetPurchase; bookIntake?: boolean }
    >(c)
    return c.json({ id: createFixedAsset(dbOf(c), input, { purchase, bookIntake }) }, 201)
  })
  // 選んだ年度の償却を仕訳に入れる（入っていれば入れ替える）・取り消す。/:id より先に置く（あとに置くと、id とみなされて届かない）。
  app.post('/fixed-assets/post-depreciation', async (c) => {
    const { outside } =
      ((await c.req.json().catch(() => null)) as { outside?: OutsideChoice } | null) ?? {}
    if (outside !== undefined && outside !== 'replace' && outside !== 'keep')
      throw new DomainError('outside は replace か keep で指定してください')
    const { db, fyId } = requireOpenYear(c)
    return c.json({ result: postDepreciation(db, fyId, outside) })
  })
  app.delete('/fixed-assets/post-depreciation', (c) => {
    const { db, fyId } = requireOpenYear(c)
    cancelDepreciation(db, fyId)
    return c.json({ ok: true })
  })

  app.put('/fixed-assets/:id', async (c) => {
    updateFixedAsset(dbOf(c), idOf(c), await bodyOf<FixedAssetInput>(c))
    return c.json({ ok: true })
  })
  app.delete('/fixed-assets/:id', (c) => {
    deleteFixedAsset(dbOf(c), idOf(c))
    return c.json({ ok: true })
  })
  // 任意償却の資産で、選んだ年度に償却する額。
  app.put('/fixed-assets/:id/chosen-amount', async (c) => {
    const { amount } = await bodyOf<{ amount: number }>(c)
    const { db } = requireOpenYear(c)
    setChosenAmount(db, idOf(c), selectedYear(c), amount)
    return c.json({ ok: true })
  })
  app.put('/fixed-assets/:id/purchase', async (c) => {
    linkPurchase(dbOf(c), idOf(c), await bodyOf<AssetPurchase>(c))
    return c.json({ ok: true })
  })

  // 除却・売却。年度は、手放した日で決まる。
  app.post('/fixed-assets/:id/disposal/preview', async (c) =>
    c.json({ preview: previewDisposal(dbOf(c), idOf(c), await bodyOf<DisposalInput>(c)) }),
  )
  app.post('/fixed-assets/:id/disposal', async (c) => {
    disposeFixedAsset(dbOf(c), idOf(c), await bodyOf<DisposalInput>(c))
    return c.json({ ok: true })
  })
  app.delete('/fixed-assets/:id/disposal', (c) => {
    undoDisposal(dbOf(c), idOf(c))
    return c.json({ ok: true })
  })

  // 台帳に無い購入の候補から、固定資産ではないものを外す（戻す）。
  app.put('/fixed-assets/candidates/:entryId', async (c) => {
    const { notAsset } = await bodyOf<{ notAsset: boolean }>(c)
    const { db, fyId } = requireOpenYear(c)
    setNotAsset(db, fyId, idOf(c, 'entryId'), notAsset === true)
    return c.json({ ok: true })
  })

  return app
}
