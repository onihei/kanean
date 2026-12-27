import {
  isDate,
  RAW_STATES,
  RAW_STATUSES,
  type CsvImportResult,
  type DraftCount,
  type RawListFilter,
} from '@kanean/shared'
import { Hono } from 'hono'
import { z } from 'zod'
import type { DbRouter } from '../../db/router.js'
import type { BookVariables } from '../../books/middleware.js'
import { parseFile } from '../../import/dispatch.js'
import { SOURCE_TYPES, customFormatId, type SourceType } from '../../import/types.js'
import { importRows } from '../../import/importer.js'
import { layoutFrom } from '../../import/layout.js'
import { adoptUnsplit, breakBefore, reconcileBalances } from '../../import/reconcile.js'
import { listImportRuns, undoImport } from '../../import/runs.js'
import {
  listRawTransactions,
  ignoreRawTransaction,
  restoreRawTransaction,
} from '../../import/rawStatus.js'
import {
  listTransferCandidates,
  listLinkedTransfers,
  linkTransfer,
  unlinkTransfer,
} from '../../import/settlement.js'
import { journalizeBatch } from '../../journal/journalize.js'
import { countEntries, countTypedDrafts, listDrafts } from '../../journal/confirm.js'
import { withSuggestions } from '../../journal/draftSuggestions.js'
import { collectionFor } from '../../journal/collection.js'
import { dropDuplicate } from '../../journal/duplicates.js'
import { confirmSplit } from '../../journal/split.js'
import type { ManualEntryLineInput } from '../../journal/manualEntry.js'
import { settleDeposit } from '../../documents/receivables.js'
import { layoutOfFormat } from '../../masters/importFormats.js'
import { ensureLinkedSubAccount } from '../../masters/subAccounts.js'
import { syncCarryForward } from '../../closing/carryForward.js'
import { validationError } from '../errors.js'
import { isoDate, yenAmount } from '../fields.js'
import { bookHelpers, intParam } from '../helpers.js'
import { openFiscalYears, requireFiscalYear, requireOpenFiscalYear } from '../../db/lookups.js'

/**
 * 取込ルート（CSV 取込・draft レビュー・取込明細の状態・突合・口座間振替の名寄せ）。
 * issue #114 で api.ts から分割（ハンドラは逐語移動・挙動不変）。
 */

const DEFAULT_SOURCE_ACCOUNT: Record<SourceType, string> = {
  bank_ufj: '普通預金',
  bank_shinsei: '普通預金',
  card_mufg_visa: '未払金',
}

const collectionQuery = z.object({
  counterpartyId: z.coerce.number().int().positive(),
  date: isoDate,
  amount: z.coerce
    .number()
    .pipe(yenAmount)
    .optional()
    .transform((v) => v || null),
})

/** 載せないことにする前に選んであった、相手の科目。 */
const restoreSchema = z.object({
  counter: z
    .object({
      accountId: z.number().int().positive(),
      subAccountId: z.number().int().positive().nullable(),
      taxCategoryId: z.number().int().positive().nullable(),
    })
    .optional(),
})

export function importsRoutes(router: DbRouter): Hono<{ Variables: BookVariables }> {
  const app = new Hono<{ Variables: BookVariables }>()
  const { dbOf, yearOf, requireOpenYear } = bookHelpers(router)

  // 確認待ちの件数。ナビの印には、一覧と同じく開いている年度の分をまとめた数を、帳票の断りにはその年度の数を使う。
  app.get('/drafts/count', (c) => {
    const db = dbOf(c)
    const years = openFiscalYears(db).map((y) => ({
      year: Number(y.startDate.slice(0, 4)),
      count: countEntries(db, [y.id], 'draft'),
      typed: countTypedDrafts(db, y.id),
    }))
    return c.json({ count: years.reduce((s, y) => s + y.count, 0), years } satisfies DraftCount)
  })
  app.get('/drafts', (c) => {
    const db = dbOf(c)
    // subAccountId 指定で連携サービス毎の draft に絞る（取込元行 line_no=1 の補助科目一致）。
    const subRaw = c.req.query('subAccountId')
    const subAccountId = subRaw != null && /^[1-9][0-9]*$/.test(subRaw) ? Number(subRaw) : undefined
    // 不正値は黙って全件表示に化けさせず 400（from/to/confidence と同じ契約。issue #143）。
    if (subRaw != null && subAccountId == null)
      return c.json({ error: 'subAccountId は正の整数で指定してください' }, 400)
    const limitRaw = c.req.query('limit')
    const limit = limitRaw != null && /^[1-9][0-9]*$/.test(limitRaw) ? Number(limitRaw) : undefined
    if (limitRaw != null && limit == null)
      return c.json({ error: 'limit は正の整数で指定してください' }, 400)
    // 取込レビュー用フィルタ: from/to=entry_date 範囲・q=摘要部分一致・confidence=AI仕訳の確信度。
    // 不正な値は黙って無視せず 400（打ち間違いで「全件表示」に化けると確認漏れの温床になる）。
    const from = c.req.query('from')
    const to = c.req.query('to')
    if (from != null && !isDate(from))
      return c.json({ error: 'from は YYYY-MM-DD 形式で指定してください' }, 400)
    if (to != null && !isDate(to))
      return c.json({ error: 'to は YYYY-MM-DD 形式で指定してください' }, 400)
    const confRaw = c.req.query('confidence')
    const confidence = (['high', 'medium', 'low'] as const).find((v) => v === confRaw)
    if (confRaw != null && confidence == null)
      return c.json({ error: 'confidence は high/medium/low のいずれか' }, 400)
    const q = c.req.query('q') || undefined
    // 確認待ちは、選んでいる年度によらず開いている年度の分をまとめて出す（年をまたぐ取込で見落とさないため）。
    const years = openFiscalYears(db).map((y) => y.id)
    // 前の年の売掛金が残っているかを見て候補を決めるので、開始残高を先に合わせる。
    syncCarryForward(db)
    return c.json({
      drafts: withSuggestions(
        db,
        listDrafts(db, years, { subAccountId, from, to, q, confidence, limit }),
      ),
    })
  })

  // 取り込んだ入金を、発行済みの請求書の回収として確定する。
  app.post('/drafts/:id/settle', async (c) => {
    const id = intParam(c)
    if (id == null) return c.json({ error: 'id が不正' }, 400)
    const body = (await c.req.json().catch(() => null)) as { documentIds?: unknown } | null
    const ids = body?.documentIds
    if (!Array.isArray(ids) || !ids.every((v) => Number.isInteger(v)))
      return c.json({ error: 'documentIds が必要' }, 400)
    settleDeposit(dbOf(c), id, ids as number[])
    return c.json({ ok: true })
  })

  // 取り込んだ明細と同じ取引が、もう帳簿にある。明細は載せず、その仕訳を明細の口座のものにする。
  app.post('/drafts/:id/duplicate', async (c) => {
    const id = intParam(c)
    const body = (await c.req.json().catch(() => null)) as { entryId?: unknown } | null
    if (id == null || !Number.isInteger(body?.entryId))
      return c.json({ error: 'entryId が必要' }, 400)
    return c.json(dropDuplicate(dbOf(c), id, body!.entryId as number))
  })

  // ある取引先の、入金を待っている売掛金。もう入れた売上の入金を、もう一度売上にしないための確かめに使う。
  app.get('/receivables/collection', (c) => {
    const parsed = collectionQuery.safeParse(c.req.query())
    if (!parsed.success) return c.json({ error: 'counterpartyId と date（YYYY-MM-DD）が必要' }, 400)
    return c.json({ collection: collectionFor(dbOf(c), parsed.data) })
  })

  // 取り込んだ入出金を、分けた科目で確定する。
  app.post('/drafts/:id/split', async (c) => {
    const id = intParam(c)
    if (id == null) return c.json({ error: 'id が不正' }, 400)
    const body = (await c.req.json().catch(() => null)) as { lines?: ManualEntryLineInput[] } | null
    if (!Array.isArray(body?.lines)) return c.json({ error: 'lines が必要' }, 400)
    confirmSplit(dbOf(c), id, body.lines)
    return c.json({ ok: true })
  })

  // 残高同期・突合（明細どうしのつながりと、帳簿の残高との差。選んだ年度。C-10）。
  app.get('/reports/reconciliation', (c) => {
    const year = yearOf(c)
    return c.json({ report: year ? reconcileBalances(dbOf(c), year) : { accounts: [] } })
  })
  // 口座を追加する前に入れた仕訳（補助科目が無い）のうち、明細と同じ取引を、その口座へ移す。
  app.post('/reports/reconciliation/:id/adopt', (c) => {
    const id = intParam(c)
    if (id == null) return c.json({ error: 'id が不正' }, 400)
    const { db, fyId } = requireOpenYear(c)
    return c.json({ logIds: adoptUnsplit(db, requireFiscalYear(db, fyId), id) })
  })

  // 取込明細の状態フィルタ＋退避/復帰（Phase3「未確定明細の溜め込み強化」・ignored 配線）。
  app.get('/raw-transactions', (c) => {
    const status = c.req.query('status') as RawListFilter['status']
    const int = (key: string) =>
      /^\d+$/.test(c.req.query(key) ?? '') ? Number(c.req.query(key)) : undefined
    return c.json(
      listRawTransactions(dbOf(c), {
        status:
          status && ([...RAW_STATUSES, ...RAW_STATES] as string[]).includes(status)
            ? status
            : undefined,
        // 年スコープ: 既定は選んだ会計年度に閉じる。?years=all で解除（それ以外の値は既定扱い）。
        years: c.req.query('years') === 'all' ? 'all' : 'open',
        period: yearOf(c),
        accountRef: c.req.query('accountRef'),
        q: c.req.query('q'),
        from: c.req.query('from'),
        to: c.req.query('to'),
        limit: int('limit'),
        offset: int('offset'),
      }),
    )
  })
  app.post('/raw-transactions/:id/ignore', (c) => {
    const id = intParam(c)
    if (id == null) return c.json({ error: 'id が不正' }, 400)
    ignoreRawTransaction(dbOf(c), id)
    return c.json({ ok: true })
  })
  app.post('/raw-transactions/:id/restore', async (c) => {
    const id = intParam(c)
    if (id == null) return c.json({ error: 'id が不正' }, 400)
    const body = restoreSchema.safeParse((await c.req.json().catch(() => null)) ?? {})
    if (!body.success) return c.json(validationError(body.error), 400)
    restoreRawTransaction(dbOf(c), id, body.data.counter)
    return c.json({ ok: true })
  })

  // 取込元をまたぐ決済リンク／名寄せ（口座間振替。Phase3・legalRisk:high＝候補提示＋draft のみ）。
  app.get('/settlement/transfer-candidates', (c) =>
    c.json({ candidates: listTransferCandidates(dbOf(c)) }),
  )
  app.get('/settlement/links', (c) => c.json({ links: listLinkedTransfers(dbOf(c)) }))
  app.post('/settlement/link', async (c) => {
    const body = (await c.req.json().catch(() => null)) as {
      outRawId?: number
      inRawId?: number
    } | null
    if (!body || !Number.isInteger(body.outRawId) || !Number.isInteger(body.inRawId))
      return c.json({ error: 'outRawId・inRawId が必要' }, 400)
    return c.json({ ok: true, entryId: linkTransfer(dbOf(c), body.outRawId!, body.inRawId!) })
  })
  app.post('/settlement/unlink', async (c) => {
    const body = (await c.req.json().catch(() => null)) as { rawId?: number } | null
    if (!body || !Number.isInteger(body.rawId)) return c.json({ error: 'rawId が必要' }, 400)
    unlinkTransfer(dbOf(c), body.rawId!)
    return c.json({ ok: true })
  })

  // 口座ごとの取り込みの一覧と、1回の取り込みの取り消し。
  app.get('/imports', (c) =>
    c.json({ runs: listImportRuns(dbOf(c), c.req.query('accountRef') ?? '') }),
  )
  app.delete('/imports/:id', (c) => {
    const id = intParam(c)
    if (id == null) return c.json({ error: 'id が不正' }, 400)
    undoImport(dbOf(c), c.get('bookId'), id)
    return c.json({ ok: true })
  })

  // CSV取込: ?sourceType=&accountRef=&accountName=&fileName= 、body=ファイルバイト列。
  // ?layout= に読み方の JSON を渡すと、組込の読み取りの代わりに使う（銀行が CSV の形を変えたとき）。
  // 残高が取込済みの明細とつながらなければ、取り込まずに 409 で返す。?anyway=1 なら、そのまま取り込む。
  app.post('/import', async (c) => {
    const sourceType = c.req.query('sourceType')
    const accountRef = c.req.query('accountRef')
    if (!sourceType || !accountRef) return c.json({ error: 'sourceType と accountRef が必要' }, 400)
    const db = dbOf(c)

    const formatId = customFormatId(sourceType)
    if (formatId === null && !SOURCE_TYPES.includes(sourceType as SourceType))
      return c.json({ error: `未対応の source_type: ${sourceType}` }, 400)
    // 一覧に無い銀行・カードは、登録した読み方で読む。口座は読み方と一緒に登録するので、ふつうここで作ることはない。
    const layout = c.req.query('layout')
    const how =
      layout !== undefined
        ? layoutFrom(JSON.parse(layout))
        : formatId === null
          ? (sourceType as SourceType)
          : layoutOfFormat(db, formatId)
    const accountName =
      c.req.query('accountName') ??
      (formatId === null ? DEFAULT_SOURCE_ACCOUNT[sourceType as SourceType] : '普通預金')

    const parsed = parseFile(how, Buffer.from(await c.req.arrayBuffer()))
    const { rows, errors: parseErrors } = parsed
    if (rows.length === 0) {
      // 空ファイル/明細なし（エラーも無い）: 取り込むものが無い。
      if (parseErrors.length === 0) return c.json({ error: '取込対象の明細がありません' }, 400)
      // 全行が解釈不能: バッチは作らないが、失敗内訳を ImportSummary 形で 200 返却し UI に行単位表示させる
      // （C-9・黙って落とさない。partial の 200 経路と表示を統一）。
      return c.json({
        import: {
          batchId: 0,
          inserted: 0,
          skippedDup: 0,
          skippedOutOfPeriod: 0,
          outsideYears: [],
          duplicates: [],
          errorCount: parseErrors.length,
          errors: parseErrors.slice(0, 50),
          status: 'failed' as const,
          periodStart: '',
          periodEnd: '',
        },
        journalized: { drafted: 0, skippedOutOfPeriod: 0 },
      } satisfies CsvImportResult)
    }

    // 口座マスタ未登録の自動リンク・投入・仕訳化。勘定科目名が見つからない等の入力起因失敗は
    // 素の 500 でなく 400(JSON) で返す（他ルートと同じ契約）。
    // 会計年度は初回セットアップで明示作成済みの前提（CSV先頭行からの自動確定は廃止）。
    requireOpenFiscalYear(db)
    const broken = c.req.query('anyway') === '1' ? null : breakBefore(db, accountRef, rows)
    if (broken) return c.json({ error: '残高が、取込済みの明細とつながりません', broken }, 409)
    ensureLinkedSubAccount(db, accountRef, accountName, sourceType)
    const summary = importRows(router, c.get('bookId'), {
      sourceType,
      accountRef,
      fileName: c.req.query('fileName'),
      rows,
      parseErrors,
    })
    const journalized = journalizeBatch(db, summary.batchId)
    return c.json({ import: summary, journalized } satisfies CsvImportResult)
  })

  return app
}
