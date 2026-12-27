import type {
  BackupFolder,
  BookBackups,
  BookCopy,
  BookInfo,
  FoundBackup,
  ImportBookResult,
  ImportMode,
  RestoreResult,
} from '@kanean/shared'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import Database from 'better-sqlite3'
import { eq } from 'drizzle-orm'
import { z } from 'zod'
import { findBook, listBooks } from '../books/resolve.js'
import { attachmentDir, bookDbPath, dataDir, tmpDir } from '../config.js'
import { readSetting, writeSetting } from '../db/appSettings.js'
import { backupStatus } from '../db/control/schema.js'
import { ULID_RE } from '../db/ids.js'
import { localToday } from '../db/lookups.js'
import type { DbRouter } from '../db/router.js'
import { BrokenDbError, snapshotDb } from './backup.js'
import { listAttachmentFiles } from './exportBook.js'
import { countEntriesIn, safeFileName, sha256File } from './fsops.js'
import { ImportValidationError, placeBook, type BookSource } from './importBook.js'

/**
 * 帳簿の自動の控え（data-ops spec「自動の控え」）。アプリを閉じるときなどに、内容の変わった帳簿だけを控える。
 *
 * 置き場所の中は、帳簿ごとに1つのフォルダに分ける。
 *
 *   マイ帳簿/
 *     kanean.json                  … どの帳簿の、いつの控えがあるか。ほかの Mac でも、これだけで読める
 *     2026-12-28 05-38-12.sqlite   … その時点の帳簿
 *     attachments/                 … 証憑。中身が変わらないので、どの控えからも同じ1つを使う
 *
 * 書き出しの zip のように毎回まるごと写すと、領収書が増えるほど終了が遅くなり、クラウドのフォルダに
 * 置いたときの通信も増える。控えるのは帳簿の内容（ふつう数MB）と、新しい証憑だけにする。
 */

/** 選んだフォルダの中に作る、控えのフォルダの名前。 */
export const FOLDER_NAME = 'Kanean の控え'
const FOLDER_KEY = 'backup_folder'
const INDEX_FILE = 'kanean.json'
const ATTACHMENTS = 'attachments'

const indexSchema = z.object({
  format: z.literal('kanean-backup'),
  formatVersion: z.literal(1),
  bookId: z.string().regex(ULID_RE),
  bookName: z.string(),
  /** 新しい順。 */
  copies: z.array(
    z.object({
      // このフォルダの外を指せない形だけを受け付ける。
      file: z.string().regex(/^[\d -]+\.sqlite$/),
      madeAt: z.iso.datetime(),
      entryCount: z.int().nonnegative(),
      byteSize: z.int().nonnegative(),
      sha256: z.string().regex(/^[0-9a-f]{64}$/),
    }),
  ),
})
type BackupIndex = z.infer<typeof indexSchema>
type StoredCopy = BackupIndex['copies'][number]

/** ある帳簿の控えが入っているフォルダと、その目録。 */
interface BookFolder {
  dir: string
  index: BackupIndex
}

let last: Promise<unknown> = Promise.resolve()
/** 控えの読み書きを1つずつ行う。自動の控えと画面からの操作が重なっても、目録を取り合わない。 */
function inTurn<T>(work: () => Promise<T>): Promise<T> {
  const mine = last.then(work, work)
  last = mine
  return mine
}

// ---- 置き場所 ----

/** 控えの置き場所。選んでいなければ、データのフォルダの中。 */
export const backupFolder = (router: DbRouter): string =>
  readSetting(router, FOLDER_KEY) ?? path.join(dataDir(), 'backups')

/** つながっているか。外付けのディスクを外したときや、クラウドの同期をやめたときは false。 */
const isReachable = (folder: string): boolean => fs.existsSync(path.dirname(folder))

function describeFolder(router: DbRouter): BackupFolder {
  const chosen = readSetting(router, FOLDER_KEY)
  return {
    path: backupFolder(router),
    label:
      chosen === null ? 'この Mac の Kanean のフォルダの中' : folderLabel(chosen, os.homedir()),
    chosen: chosen !== null,
  }
}

/** 置き場所を、Finder で見るときの名前にする（「iCloud Drive › Kanean の控え」）。 */
export function folderLabel(folder: string, home: string): string {
  const roots = [
    {
      root: path.join(home, 'Library/Mobile Documents/com~apple~CloudDocs'),
      name: ['iCloud Drive'],
    },
    { root: path.join(home, 'Library/CloudStorage'), name: [] },
    { root: '/Volumes', name: [] },
    { root: path.join(home, 'Documents'), name: ['書類'] },
    { root: path.join(home, 'Desktop'), name: ['デスクトップ'] },
    { root: home, name: ['ホーム'] },
  ]
  const at = roots.find(({ root }) => folder.startsWith(root + path.sep))
  return [
    ...(at?.name ?? []),
    ...folder
      .slice(at ? at.root.length + 1 : 0)
      .split(path.sep)
      .slice(at ? 0 : -2),
  ].join(' › ')
}

/** 控えの置き場所を変え、新しい場所にすぐ控える。前の場所の控えは、そのまま残る。 */
export function changeBackupFolder(
  router: DbRouter,
  chosen: string,
  now = new Date(),
): Promise<void> {
  return inTurn(async () => {
    const folder = path.basename(chosen) === FOLDER_NAME ? chosen : path.join(chosen, FOLDER_NAME)
    await assertWritable(folder)
    writeSetting(router, FOLDER_KEY, folder)
    await copyAll(router, now)
  })
}

async function assertWritable(folder: string): Promise<void> {
  if (!path.isAbsolute(folder) || !isReachable(folder))
    throw new Error('選んだフォルダが見つかりません')
  const probe = path.join(folder, `.${randomUUID()}`)
  try {
    await fsp.mkdir(folder, { recursive: true })
    await fsp.writeFile(probe, '')
    await fsp.rm(probe)
  } catch (e) {
    throw new Error('選んだフォルダに書き込めません。ほかのフォルダを選んでください', { cause: e })
  }
}

// ---- 目録 ----

/** 目録を読む。控えのフォルダでなければ null。クラウドから落とせないなど、あるのに読めないときは例外にする。 */
async function readIndex(dir: string): Promise<BookFolder | null> {
  let text: string
  try {
    text = await fsp.readFile(path.join(dir, INDEX_FILE), 'utf8')
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw e
  }
  try {
    return { dir, index: indexSchema.parse(JSON.parse(text)) }
  } catch {
    return null
  }
}

/** folder の直下にある、帳簿ごとの控え。 */
async function booksIn(folder: string): Promise<BookFolder[]> {
  if (!fs.existsSync(folder)) return []
  const dirs = (await fsp.readdir(folder, { withFileTypes: true })).filter((d) => d.isDirectory())
  const found = await Promise.all(dirs.map((d) => readIndex(path.join(folder, d.name))))
  return found.filter((f) => f !== null)
}

const folderOf = async (folder: string, bookId: string): Promise<BookFolder | null> =>
  (await booksIn(folder)).find((f) => f.index.bookId === bookId) ?? null

/** ファイルを写す。写しかけのものを正しい名前で残さない。同じディスクの中なら、場所も時間もとらない。 */
async function put(from: string, to: string): Promise<void> {
  const part = `${to}.part`
  await fsp.mkdir(path.dirname(to), { recursive: true })
  await fsp.copyFile(from, part, fs.constants.COPYFILE_FICLONE)
  await fsp.rename(part, to)
}

async function writeIndex(dir: string, index: BackupIndex): Promise<void> {
  const part = path.join(dir, `${INDEX_FILE}.part`)
  await fsp.writeFile(part, `${JSON.stringify(index, null, 2)}\n`)
  await fsp.rename(part, path.join(dir, INDEX_FILE))
}

/** 帳簿の名前のフォルダを作る。同じ名前の別の帳簿があれば、番号を付ける。 */
async function makeBookDir(folder: string, bookName: string): Promise<string> {
  await fsp.mkdir(folder, { recursive: true })
  const name = safeFileName(bookName)
  for (let n = 1; ; n++) {
    const dir = path.join(folder, n === 1 ? name : `${name} ${n}`)
    try {
      await fsp.mkdir(dir)
      return dir
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
    }
  }
}

// ---- 控える ----

/** 残す控え。新しい3つと、使った日ごとの最後の1つ（14日分）、月ごとの最後の1つ（12か月分）。 */
export function keptCopies<T extends { madeAt: string }>(copies: readonly T[]): T[] {
  const newestFirst = [...copies].sort((a, b) => b.madeAt.localeCompare(a.madeAt))
  const lastOfEach = (unit: 'day' | 'month', limit: number): T[] => {
    const seen = new Map<string, T>()
    for (const copy of newestFirst) {
      const day = localToday(new Date(copy.madeAt))
      const key = unit === 'day' ? day : day.slice(0, 7)
      if (!seen.has(key)) seen.set(key, copy)
    }
    return [...seen.values()].slice(0, limit)
  }
  const kept = new Set([
    ...newestFirst.slice(0, 3),
    ...lastOfEach('day', 14),
    ...lastOfEach('month', 12),
  ])
  return newestFirst.filter((c) => kept.has(c))
}

/** 「2026-12-28 05-38-12.sqlite」。同じ秒の控えがもうあれば、番号を付ける。 */
function newFileName(now: Date, taken: readonly StoredCopy[]): string {
  const time = [now.getHours(), now.getMinutes(), now.getSeconds()]
    .map((n) => String(n).padStart(2, '0'))
    .join('-')
  for (let n = 1; ; n++) {
    const file = `${localToday(now)} ${time}${n === 1 ? '' : ` ${n}`}.sqlite`
    if (!taken.some((c) => c.file === file)) return file
  }
}

/**
 * 帳簿を1冊控える。前の控えから変わっていなければ、新しくは作らずに前の控えを返す。
 * spare は、このあと戻すために残しておく控え。
 */
async function copyBook(
  router: DbRouter,
  book: BookInfo,
  now: Date,
  spare?: string,
): Promise<StoredCopy | null> {
  const folder = backupFolder(router)
  const snapshot = path.join(tmpDir(), `backup-${randomUUID()}.sqlite`)
  await fsp.mkdir(tmpDir(), { recursive: true })
  try {
    await snapshotDb(bookDbPath(book.id), snapshot)
    const sha256 = sha256File(snapshot)
    if (!isReachable(folder)) {
      // もう控えてある内容なら、いまつながっていなくても困らない。
      const status = statusOf(router, book.id)
      if (status?.destination === folder && status.detail === sha256) return null
      throw new BackupError('控えの置き場所につながりません')
    }

    const found = await folderOf(folder, book.id)
    const newest = found?.index.copies[0]
    if (found && newest?.sha256 === sha256 && fs.existsSync(path.join(found.dir, newest.file)))
      return newest

    const earlier = found?.index.copies ?? []
    const dir = found?.dir ?? (await makeBookDir(folder, book.name))
    await copyNewAttachments(attachmentDir(book.id), path.join(dir, ATTACHMENTS))
    const copy: StoredCopy = {
      file: newFileName(now, earlier),
      madeAt: now.toISOString(),
      entryCount: countEntriesIn(snapshot) ?? 0,
      byteSize: fs.statSync(snapshot).size,
      sha256,
    }
    await put(snapshot, path.join(dir, copy.file))
    const all = [copy, ...earlier]
    const kept = new Set(keptCopies(all))
    const copies = all.filter((c) => kept.has(c) || c.file === spare)
    await writeIndex(dir, {
      format: 'kanean-backup',
      formatVersion: 1,
      bookId: book.id,
      bookName: book.name,
      copies,
    })
    for (const c of all)
      if (!copies.includes(c)) await fsp.rm(path.join(dir, c.file), { force: true })
    return copy
  } finally {
    await fsp.rm(snapshot, { force: true })
  }
}

/** まだ写していない証憑を写す。帳簿から外した証憑も、前の控えが指しているので消さない。 */
async function copyNewAttachments(from: string, to: string): Promise<void> {
  const done = new Set(listAttachmentFiles(to).map((f) => f.rel))
  for (const { abs, rel } of listAttachmentFiles(from)) {
    if (!done.has(rel) && fs.existsSync(abs)) await put(abs, path.join(to, rel))
  }
}

/** 控えられなかった理由。文は画面にそのまま出す。 */
class BackupError extends Error {}

function explained(e: unknown): Error {
  if (e instanceof BackupError) return e
  const because = (message: string) => new BackupError(message, { cause: e })
  const broken = () =>
    because(
      '帳簿のデータに壊れたところがあります。設定の「データの保管」から、前の控えに戻してください',
    )
  if (e instanceof BrokenDbError) return broken()
  switch ((e as NodeJS.ErrnoException).code) {
    case 'SQLITE_NOTADB':
    case 'SQLITE_CORRUPT':
      return broken()
    case 'ENOSPC':
      return because('控えの置き場所に、空きがありません')
    case 'EACCES':
    case 'EPERM':
    case 'EROFS':
      return because('控えの置き場所に書き込めません')
    default:
      return because('控えを作れませんでした')
  }
}

const statusOf = (router: DbRouter, bookId: string) =>
  router.controlDb().select().from(backupStatus).where(eq(backupStatus.bookId, bookId)).get()

function saveStatus(
  router: DbRouter,
  bookId: string,
  values: Omit<typeof backupStatus.$inferInsert, 'bookId' | 'id'>,
): void {
  const control = router.controlDb()
  if (statusOf(router, bookId))
    control.update(backupStatus).set(values).where(eq(backupStatus.bookId, bookId)).run()
  else
    control
      .insert(backupStatus)
      .values({ bookId, ...values })
      .run()
}

/** いまの内容と同じ控えがあることを残す。 */
const saveCopied = (router: DbRouter, bookId: string, { madeAt, sha256 }: StoredCopy): void =>
  saveStatus(router, bookId, {
    lastBackupAt: madeAt,
    lastStatus: 'success',
    destination: backupFolder(router),
    detail: sha256,
  })

/** 帳簿を1冊控えて、結果を backup_status に残す（失敗しても、最後に控えた日時は残す）。 */
async function keepCopy(
  router: DbRouter,
  book: BookInfo,
  now: Date,
  spare?: string,
): Promise<StoredCopy | null> {
  try {
    const copy = await copyBook(router, book, now, spare)
    if (copy) saveCopied(router, book.id, copy)
    return copy
  } catch (e) {
    const reason = explained(e)
    console.error(`[backup] 帳簿 ${book.id} を控えられません`, e)
    saveStatus(router, book.id, { lastStatus: 'failed', detail: reason.message })
    throw reason
  }
}

async function copyAll(router: DbRouter, now: Date): Promise<void> {
  // 控えられなかった理由は backup_status に残してある。1冊の失敗で、ほかの帳簿の控えを止めない。
  for (const book of listBooks(router, { includeArchived: true }))
    await keepCopy(router, book, now).catch(() => null)
}

/** すべての帳簿のうち、前の控えから変わったものを控える。アプリを閉じるときと、開いている間に呼ぶ。 */
export function backupBooks(router: DbRouter, now = new Date()): Promise<void> {
  return inTurn(() => copyAll(router, now))
}

/** 帳簿を1冊、いま控える。 */
export function backupBook(router: DbRouter, book: BookInfo, now = new Date()): Promise<void> {
  return inTurn(async () => void (await keepCopy(router, book, now)))
}

// ---- 見る・戻す ----

const publicCopy = ({ file, madeAt, entryCount, byteSize }: StoredCopy): BookCopy => ({
  file,
  madeAt,
  entryCount,
  byteSize,
})

/** 帳簿の控えの一覧と、置き場所の状態。 */
export async function listBackups(router: DbRouter, bookId: string): Promise<BookBackups> {
  const folder = describeFolder(router)
  const status = statusOf(router, bookId)
  const failure = status?.lastStatus === 'failed' ? status.detail : null
  let copies: BookCopy[] | null = null
  if (isReachable(folder.path)) {
    const found = await folderOf(folder.path, bookId).catch(() => undefined)
    if (found !== undefined)
      copies = (found?.index.copies ?? [])
        .filter((c) => fs.existsSync(path.join(found!.dir, c.file)))
        .map(publicCopy)
  }
  return { folder, lastAt: copies?.[0]?.madeAt ?? status?.lastBackupAt ?? null, failure, copies }
}

/** 控え1つを、取り込み元にする。 */
function copySource({ dir, index }: BookFolder, copy: StoredCopy, bookName: string): BookSource {
  return {
    bookId: index.bookId,
    bookName,
    takenAt: copy.madeAt,
    entryCount: copy.entryCount,
    sha256: copy.sha256,
    broken: (what, cause) =>
      new ImportValidationError(`控えが壊れているので、戻せません（${what}）`, cause),
    extractDb: (dest) => put(path.join(dir, copy.file), dest),
    extractAttachments: async (to, db) => {
      let count = 0
      for (const name of attachmentNames(db)) {
        // 控えに写す前に壊れた帳簿では、いまの証憑のほうにだけ残っていることがある。
        const from = [
          path.join(dir, ATTACHMENTS, name),
          path.join(attachmentDir(index.bookId), name),
        ].find((f) => fs.existsSync(f))
        if (!from) continue
        await put(from, path.join(to, name))
        count++
      }
      return count
    },
  }
}

/** その時点の帳簿が指している証憑のファイル名。 */
function attachmentNames(db: string): string[] {
  const sqlite = new Database(db)
  try {
    const names = sqlite
      .prepare('SELECT storage_path FROM attachments WHERE storage_path IS NOT NULL')
      .pluck()
      .all() as string[]
    return names.filter((name) => name === path.basename(name) && name !== '..')
  } finally {
    sqlite.close()
  }
}

function copyNamed(
  found: BookFolder | null,
  file: string,
): { found: BookFolder; copy: StoredCopy } {
  const copy = found?.index.copies.find((c) => c.file === file)
  if (!found || !copy) throw new Error('その控えが見つかりません。一覧を読み直してください')
  return { found, copy }
}

/** 帳簿を、控えの時点の内容に戻す。先にいまの内容を控えるので、戻す前にも戻れる。 */
export function restoreBackup(
  router: DbRouter,
  bookId: string,
  file: string,
  now = new Date(),
): Promise<RestoreResult> {
  return inTurn(async () => {
    const book = findBook(router, bookId)
    if (!book) throw new Error('帳簿が見つかりません')
    const { found, copy } = copyNamed(await folderOf(backupFolder(router), bookId), file)
    // いまの帳簿が壊れていて控えられなくても、戻すのは止めない。元のファイルは pre-import-… に残る。
    const before = await keepCopy(router, book, now, file).catch(() => null)
    await placeBook(router, copySource(found, copy, book.name), 'replace', now)
    saveCopied(router, bookId, copy)
    return { madeAt: copy.madeAt, before: before?.file ?? null }
  })
}

/** 選んだフォルダの中にある控えを、帳簿ごとに返す。控えのフォルダでも、その親でも、帳簿1冊分のフォルダでもよい。 */
export async function findBackups(chosen: string): Promise<FoundBackup[]> {
  const own = await readIndex(chosen)
  const found = own
    ? [own]
    : [...(await booksIn(chosen)), ...(await booksIn(path.join(chosen, FOLDER_NAME)))]
  return found
    .filter(({ index }) => index.copies.length > 0)
    .map(({ dir, index }) => ({
      dir,
      bookId: index.bookId,
      bookName: index.bookName,
      copies: index.copies.map(publicCopy),
    }))
}

/** 見つけた控えから、帳簿を取り込む（新しいパソコンに移ったときなど）。続きの控えも、同じ場所に取る。 */
export function importBackup(
  router: DbRouter,
  { dir, file }: { dir: string; file: string },
  mode: ImportMode,
  now = new Date(),
): Promise<ImportBookResult> {
  return inTurn(async () => {
    const { found, copy } = copyNamed(await readIndex(dir), file)
    if (mode === 'replace') await copyAll(router, now)
    const result = await placeBook(router, copySource(found, copy, found.index.bookName), mode, now)
    if (
      readSetting(router, FOLDER_KEY) === null &&
      path.basename(path.dirname(dir)) === FOLDER_NAME
    )
      writeSetting(router, FOLDER_KEY, path.dirname(dir))
    return result
  })
}
