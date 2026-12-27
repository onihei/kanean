import type { ImportBookResult, ImportConflict, ImportMode } from '@kanean/shared'
export type { ImportBookResult }
import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { ulid } from 'ulid'
import { forgetWatermarks } from '../acquisition/watermark.js'
import { dataDir, tmpDir, bookDbPath, attachmentDir } from '../config.js'
import { migrateBookDb, type DbRouter } from '../db/router.js'
import { books } from '../db/control/schema.js'
import { findBook } from '../books/resolve.js'
import { checkSqliteIntegrity, stamp } from './backup.js'
import { countEntriesIn, moveDbWithWal, sha256File } from './fsops.js'
import { ULID_RE } from '../db/ids.js'
import { openZip, ZipFormatError, type ZipReader, type ZipReadEntry } from './zip.js'

/**
 * 帳簿の取り込み（restorable-export）。書き出した zip（exportBook.ts の対）と、自動の控え（bookBackups.ts）の
 * どちらからでも、同じ手順で置く。**「エクスポートが復元可能である」を成立させる側**。
 *
 * エクスポート zip は帳簿1冊ぶん（DB＋証憑＋manifest）で、**control plane を含まない**
 * （design.md §1: control はその環境の帳簿レジストリであり、持ち出し対象ではない）。
 * したがって data plane を置くだけでは帳簿レジストリに載らず、画面から不可視のままになる。
 * ここが行うのは「置く」ではなく「**登録して**置く」である。
 *
 * ops/restore.ts との違い（design.md §3）:
 *   restore … バックアップ世代（control ＋ 全帳簿）を**同一環境**へ巻き戻す。サーバ停止中の運用作業。
 *   import  … エクスポート zip（帳簿1冊）を**別環境**へ持ち込む。アプリを開いたまま実行できる。
 *
 * 手順は「全部 tmp に組み立てて検証し、通ったものだけを置く」。検証で落ちた時点では
 * $DATA_DIR/books/ に一切触れていないので、既存の帳簿は常に無傷である。
 */

const SHA256_RE = /^[0-9a-f]{64}$/
/** manifest.json をメモリに読む上限（実物は 1KB 未満。桁違いの入力を読む前に弾く）。 */
const MAX_MANIFEST_BYTES = 1024 * 1024
/** 取り込む zip の展開後合計サイズの上限。ディスクを埋め尽くす入力を配置前に止める。 */
const MAX_TOTAL_BYTES = 8 * 1024 * 1024 * 1024

/** 取り込みの扱い。`auto`=衝突したら中止して利用者に選ばせる（既定）。design.md §5。 */
export type { ImportMode }

/** 取り込む帳簿1冊分の中身。どこから取り出すか（zip・控えのフォルダ）は、作る側が決める。 */
export interface BookSource {
  bookId: string
  bookName: string | null
  /** 書き出した（控えた）日時（ISO8601）。記録が無ければ null。 */
  takenAt: string | null
  /** 入っている仕訳の件数。記録が無ければ null。 */
  entryCount: number | null
  /** 書き出したときの、帳簿の DB の SHA-256。 */
  sha256: string
  /** 帳簿の DB を dest に置く。 */
  extractDb: (dest: string) => Promise<void>
  /** 証憑を dir の下に置き、その数を返す。db は、もう置いてある帳簿の DB。 */
  extractAttachments: (dir: string, db: string) => Promise<number>
  /** 中身が壊れていて取り込めないときのエラー。 */
  broken: (what: string, cause?: unknown) => ImportValidationError
}

/** 取り込めない入力（壊れた zip・manifest 不備・sha256 不一致）。既存データには触れていない。文は画面にそのまま出し、技術的な理由は cause に残す。 */
export class ImportValidationError extends Error {
  constructor(message: string, cause?: unknown) {
    super(message, { cause })
    this.name = 'ImportValidationError'
  }
}

const NOT_OURS = 'Kanean の「この帳簿を書き出す」で作った zip ではありません'
const broken = (what: string, cause?: unknown): ImportValidationError =>
  new ImportValidationError(`zip が壊れているので、取り込めません（${what}）`, cause)

/**
 * 取り込もうとした bookId が既に登録済み。**黙って置換も採番もしない**ための中断で、
 * 利用者が `new`（別IDで取り込む）か `replace`（明示的に置換）を選ぶまで何もしない。
 */
export class ImportConflictError extends Error {
  constructor(readonly conflict: ImportConflict) {
    super(`帳簿ID ${conflict.bookId} は既に登録されています`)
    this.name = 'ImportConflictError'
  }
}

/** manifest.json を読んで形を検証する。想定外の形は全てここで弾く。 */
function readManifest(zip: ZipReader): Pick<
  BookSource,
  'bookId' | 'bookName' | 'takenAt' | 'entryCount' | 'sha256'
> & {
  dbPath: string
} {
  const entry = zip.entry('manifest.json')
  if (!entry) throw new ImportValidationError(NOT_OURS)
  let parsed: unknown
  try {
    parsed = JSON.parse(zip.readEntry(entry, MAX_MANIFEST_BYTES).toString('utf8'))
  } catch (e) {
    throw broken('目録を読めません', e)
  }
  const m = parsed as {
    format?: unknown
    formatVersion?: unknown
    bookId?: unknown
    bookName?: unknown
    exportedAt?: unknown
    entryCount?: unknown
    database?: { path?: unknown; sha256?: unknown }
  } | null
  if (!m || typeof m !== 'object' || m.format !== 'kanean-export')
    throw new ImportValidationError(NOT_OURS)
  // 未知の新しい版は読まない（知らないフィールドを黙って捨てて取り込んだことにしない）。
  if (m.formatVersion !== 1) {
    throw new ImportValidationError(
      'もっと新しい版の Kanean で書き出した zip です。アプリを新しくしてから取り込んでください',
      `formatVersion=${String(m.formatVersion)}`,
    )
  }
  const unreadable = (cause: string) => broken('目録の中身が正しくありません', cause)
  if (typeof m.bookId !== 'string' || !ULID_RE.test(m.bookId)) throw unreadable('bookId')
  const db = m.database
  if (!db || typeof db !== 'object') throw unreadable('database')
  if (typeof db.sha256 !== 'string' || !SHA256_RE.test(db.sha256))
    throw unreadable('database.sha256')
  if (db.path !== `books/${m.bookId}.sqlite`) throw unreadable('database.path')
  return {
    bookId: m.bookId,
    bookName: typeof m.bookName === 'string' ? m.bookName.trim() || null : null,
    takenAt:
      typeof m.exportedAt === 'string' && !Number.isNaN(Date.parse(m.exportedAt))
        ? m.exportedAt
        : null,
    entryCount: Number.isInteger(m.entryCount) ? (m.entryCount as number) : null,
    sha256: db.sha256,
    dbPath: db.path,
  }
}

/** staging の置き場所。tmp（検証用）と退避先（置換時の復元元）。 */
interface StagePaths {
  stageDir: string
  stagedDb: string
  stagedAttachments: string
  preImportDir: string
}

/** zip の中身を取り込み元にする。取り込む対象を特定し、展開後の大きさを確かめておく。 */
function zipSource(zip: ZipReader): BookSource {
  const { dbPath, ...manifest } = readManifest(zip)
  const dbEntry = zip.entry(dbPath)
  if (!dbEntry) throw broken('帳簿のデータが入っていません', dbPath)
  // 証憑は zip 内で DB と同じ配置（books/{bookId}/attachments/...）に並ぶ。
  const attachPrefix = `books/${manifest.bookId}/attachments/`
  const attachEntries: ZipReadEntry[] = zip.under(attachPrefix)
  const totalBytes = [dbEntry, ...attachEntries].reduce((sum, e) => sum + e.size, 0)
  if (totalBytes > MAX_TOTAL_BYTES) {
    throw new ImportValidationError('zip の中身が大きすぎて、取り込めません')
  }
  return {
    ...manifest,
    broken,
    extractDb: (dest) => zip.extractTo(dbEntry, dest),
    extractAttachments: async (dir) => {
      for (const entry of attachEntries) {
        // extractTo は書き込み先を組み立てる前に openZip 側で名前検証済み（'..' を含まない）。
        await zip.extractTo(entry, path.join(dir, entry.name.slice(attachPrefix.length)))
      }
      return attachEntries.length
    },
  }
}

/** 取り込み先の帳簿IDと扱いを決める。ここで throw する経路は $DATA_DIR/books/ に未接触。 */
function resolveTarget(
  router: DbRouter,
  source: BookSource,
  mode: ImportMode,
): { targetBookId: string; outcome: ImportBookResult['outcome'] } {
  const sourceBookId = source.bookId
  const existing = findBook(router, sourceBookId)
  let targetBookId = sourceBookId
  let outcome: ImportBookResult['outcome'] = 'same-id'
  if (mode === 'new') {
    targetBookId = ulid()
    outcome = 'new-id'
  } else if (existing) {
    if (mode !== 'replace') {
      throw new ImportConflictError({
        bookId: sourceBookId,
        incomingName: source.bookName ?? existing.name,
        existingName: existing.name,
        exportedAt: source.takenAt,
        incomingEntries: source.entryCount,
        existingEntries: countEntriesIn(bookDbPath(sourceBookId)),
      })
    }
    outcome = 'replaced'
  }
  // レジストリに無くても data plane のファイルだけが残っている状態（過去の手動コピー・
  // アーカイブ運用の残骸）はありうる。黙って踏まない。
  if (outcome !== 'replaced' && fs.existsSync(bookDbPath(targetBookId))) {
    throw new ImportValidationError(
      `同じ帳簿のファイル（${path.basename(bookDbPath(targetBookId))}）が、データのフォルダに残っています。別の場所へ移してから取り込んでください`,
    )
  }
  return { targetBookId, outcome }
}

/** 中身を tmp に展開し、sha256・integrity・スキーマ更新まで検証する（既存データに未接触）。置いた証憑の数を返す。 */
async function stageAndVerify(source: BookSource, stage: StagePaths): Promise<number> {
  fs.mkdirSync(stage.stageDir, { recursive: true })
  await source.extractDb(stage.stagedDb)

  // sha256 は書き出したときとの突合（zip の CRC-32 とは別）。
  const actual = sha256File(stage.stagedDb)
  if (actual !== source.sha256) {
    throw source.broken('帳簿のデータが、もとの内容と違います', `sha256 ${actual}`)
  }
  const integrity = checkSqliteIntegrity(stage.stagedDb)
  if (integrity !== 'ok') {
    throw source.broken('帳簿のデータを読めません', integrity)
  }
  // 旧バージョンで書き出した帳簿を、配置**前**に最新スキーマへ上げる。
  // 失敗しても tmp の中で終わり、$DATA_DIR/books/ は無傷のまま中止できる。
  try {
    migrateBookDb(stage.stagedDb)
  } catch (e) {
    throw new ImportValidationError('古い版の帳簿を、いまの版に合わせられませんでした', e)
  }
  return source.extractAttachments(stage.stagedAttachments, stage.stagedDb)
}

/** 置換: 既存の帳簿ファイル一式を preImportDir へ退避する（失敗時の復元元になる）。 */
function moveAside(router: DbRouter, targetBookId: string, preImportDir: string): void {
  // 置換対象が開かれていると、その下でファイルを差し替えることになる（WAL 破損）。先に閉じる。
  router.closeBook(targetBookId)
  if (fs.existsSync(preImportDir)) throw new Error(`退避先が既に存在します: ${preImportDir}`)
  fs.mkdirSync(preImportDir, { recursive: true })
  moveDbWithWal(bookDbPath(targetBookId), preImportDir)
  const oldAttachments = attachmentDir(targetBookId)
  if (fs.existsSync(oldAttachments)) {
    fs.mkdirSync(path.join(preImportDir, targetBookId), { recursive: true })
    fs.renameSync(oldAttachments, path.join(preImportDir, targetBookId, 'attachments'))
  }
}

/** 検証済みの staging を $DATA_DIR へ配置する。置いたパスを placed に積む（失敗時の撤去用）。 */
function placeStaged(
  stage: StagePaths,
  targetBookId: string,
  hasAttachments: boolean,
  placed: string[],
): void {
  // $DATA_DIR/tmp と $DATA_DIR/books は同一FS なので rename（原子的・コピー無し）。
  fs.mkdirSync(path.dirname(bookDbPath(targetBookId)), { recursive: true })
  fs.renameSync(stage.stagedDb, bookDbPath(targetBookId))
  placed.push(bookDbPath(targetBookId))
  if (hasAttachments) {
    fs.mkdirSync(path.dirname(attachmentDir(targetBookId)), { recursive: true })
    fs.renameSync(stage.stagedAttachments, attachmentDir(targetBookId))
    placed.push(attachmentDir(targetBookId))
  }
}

/** 帳簿レジストリへ登録する（restorable-export change の眼目。置くだけでは一覧に載らない）。 */
function register(
  router: DbRouter,
  targetBookId: string,
  outcome: ImportBookResult['outcome'],
  name: string,
  now: string,
): void {
  const control = router.controlDb()
  if (outcome === 'replaced') {
    // 置換は中身の差し替えであって、帳簿の作り直しではない（createdAt は保つ）。
    // アーカイブ済みへ取り込んだ場合は参照できる状態に戻す（archivedAt を解除）。
    control
      .update(books)
      .set({ name, updatedAt: now, archivedAt: null })
      .where(eq(books.id, targetBookId))
      .run()
  } else {
    control.insert(books).values({ id: targetBookId, name, createdAt: now, updatedAt: now }).run()
  }
}

/** 一覧に出す名前。同じ帳簿を2冊持つことになるときは、いつの控えかを付けて見分けられるようにする。 */
function nameOf({ bookName, takenAt }: BookSource, outcome: ImportBookResult['outcome']): string {
  const name = bookName ?? '取り込んだ帳簿'
  if (outcome !== 'new-id') return name
  const day = takenAt && new Date(takenAt)
  return `${name}（${day ? `${day.getFullYear()}年${day.getMonth() + 1}月${day.getDate()}日の` : ''}控え）`
}

/**
 * 配置の巻き戻し。outcome に関わらず**置いたもの（placed）を撤去**し、置換なら退避から復元する。
 * 撤去しないと、レジストリに載らない孤児 DB が残って画面から不可視のまま、次回の取り込みも
 * 「帳簿ファイルが既に存在します」で塞がる（issue #140。旧実装は置換経路しか巻き戻さなかった）。
 */
function rollbackPlacement(
  placed: string[],
  movedAside: boolean,
  preImportDir: string,
  targetBookId: string,
): void {
  try {
    for (const p of placed) {
      fs.rmSync(p, { recursive: true, force: true })
      // DB 本体なら WAL/SHM の残骸も一緒に消す（次回取り込みの rename を塞がない）。
      if (p.endsWith('.sqlite')) for (const s of ['-wal', '-shm']) fs.rmSync(p + s, { force: true })
    }
    if (movedAside) {
      // 退避まで進んで配置・登録で落ちた場合、元のファイルを戻して「取り込む前」に復帰させる。
      moveDbWithWal(
        path.join(preImportDir, `${targetBookId}.sqlite`),
        path.dirname(bookDbPath(targetBookId)),
      )
      const savedAttachments = path.join(preImportDir, targetBookId, 'attachments')
      if (fs.existsSync(savedAttachments))
        fs.renameSync(savedAttachments, attachmentDir(targetBookId))
      fs.rmSync(preImportDir, { recursive: true, force: true })
    }
  } catch (e) {
    // 巻き戻しに失敗しても退避物は preImportDir に残っている。場所を必ず伝える。
    const hint = movedAside
      ? `退避データは ${preImportDir} にあります`
      : `取り込み先: ${bookDbPath(targetBookId)}`
    console.error(`[import] 巻き戻しに失敗しました。${hint}`, e)
  }
}

/**
 * エクスポート zip を取り込み、帳簿として開ける状態にする。
 *
 * 手順: 検証（zip/manifest/対象）→ ① tmp で組み立てて検証 → ② 配置 → ③ レジストリ登録。
 * ①までの失敗は既存データに未接触。②③で失敗したら placed の撤去＋（置換なら）退避からの
 * 復元で「取り込む前」へ戻す。
 *
 * @param mode `auto`（既定）は bookId 衝突で ImportConflictError。`new` は別 ULID を採番、
 *             `replace` は既存を `$DATA_DIR/pre-import-{stamp}/` へ退避してから置換する。
 */
export async function importBookData(
  router: DbRouter,
  zipPath: string,
  opts: { mode?: ImportMode; now?: Date } = {},
): Promise<ImportBookResult> {
  try {
    return await placeBook(
      router,
      zipSource(openZip(zipPath)),
      opts.mode ?? 'auto',
      opts.now ?? new Date(),
    )
  } catch (e) {
    if (e instanceof ZipFormatError)
      throw new ImportValidationError(
        'zip として読めません。壊れているか、zip ではないファイルです',
        e,
      )
    throw e
  }
}

/** 取り込み元の中身を検証してから、帳簿として置く。 */
export async function placeBook(
  router: DbRouter,
  source: BookSource,
  mode: ImportMode,
  now: Date,
): Promise<ImportBookResult> {
  const { targetBookId, outcome } = resolveTarget(router, source, mode)

  const stageDir = path.join(tmpDir(), `import-${randomUUID()}`)
  const stage: StagePaths = {
    stageDir,
    stagedDb: path.join(stageDir, 'book.sqlite'),
    stagedAttachments: path.join(stageDir, 'attachments'),
    preImportDir: path.join(dataDir(), `pre-import-${stamp(now)}`),
  }
  const placed: string[] = []
  let committed = false
  let movedAside = false
  try {
    // ① tmp に組み立てて検証する（ここまでは既存データに一切触れない）
    const attachmentCount = await stageAndVerify(source, stage)

    // ② 配置（ここから既存に触れる。失敗したら finally で巻き戻す）
    if (outcome === 'replaced') {
      moveAside(router, targetBookId, stage.preImportDir)
      movedAside = true
    }
    placeStaged(stage, targetBookId, attachmentCount > 0, placed)

    // ③ 帳簿レジストリへ登録
    const name = nameOf(source, outcome)
    register(router, targetBookId, outcome, name, now.toISOString())

    committed = true
    forgetWatermarks(dataDir(), targetBookId)
    return {
      bookId: targetBookId,
      bookName: name,
      sourceBookId: source.bookId,
      outcome,
      attachmentCount,
      preImportDir: outcome === 'replaced' ? stage.preImportDir : null,
    }
  } finally {
    if (!committed) rollbackPlacement(placed, movedAside, stage.preImportDir, targetBookId)
    fs.rmSync(stage.stageDir, { recursive: true, force: true })
  }
}
