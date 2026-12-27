import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { attachments, fixedAssets, journalEntries } from '../../db/data/schema.js'
import { advanceWatermark, getWatermark } from '../../acquisition/watermark.js'
import {
  deleteAttachmentFile,
  readAttachmentFile,
  writeAttachmentFile,
} from '../../attachments/storage.js'
import { archiveBook, createBook, listBooks, renameBook } from '../../books/resolve.js'
import { attachmentDir, bookDbPath } from '../../config.js'
import { DbRouter, migrateControlDb, type DataDb } from '../../db/router.js'
import { createInitialFiscalYear } from '../../fiscalYear/setup.js'
import {
  backupBooks,
  changeBackupFolder,
  findBackups,
  folderLabel,
  FOLDER_NAME,
  importBackup,
  keptCopies,
  listBackups,
  restoreBackup,
} from '../bookBackups.js'
import { ImportConflictError } from '../importBook.js'

let mac: string
let disk: string
beforeEach(() => {
  mac = fs.mkdtempSync(path.join(os.tmpdir(), 'kanean-mac-'))
  disk = fs.mkdtempSync(path.join(os.tmpdir(), 'kanean-disk-'))
})
afterEach(() => {
  vi.restoreAllMocks()
  for (const dir of [mac, disk]) fs.rmSync(dir, { recursive: true, force: true })
})

/** dataDir の環境でアプリを起動したときの状態。 */
function start(dataDir = mac): DbRouter {
  process.env.DATA_DIR = dataDir
  migrateControlDb()
  return new DbRouter()
}

const at = (time: string) => new Date(`2026-12-${time}`)
const names = (db: DataDb) =>
  db
    .select()
    .from(fixedAssets)
    .all()
    .map((a) => a.name)
const addAsset = (db: DataDb, name: string) =>
  db
    .insert(fixedAssets)
    .values({
      name,
      acquisitionCost: 100,
      depreciationMethod: 'straight_line',
      createdAt: 'x',
      updatedAt: 'x',
    })
    .run()
const addReceipt = (db: DataDb, bookId: string, text: string) => {
  const { storedName } = writeAttachmentFile(bookId, Buffer.from(text))
  db.insert(attachments)
    .values({
      targetType: 'journal_entry',
      targetId: 1,
      fileName: `${text}.pdf`,
      storagePath: storedName,
    })
    .run()
  return storedName
}
const copiesOf = async (router: DbRouter, bookId: string) =>
  (await listBackups(router, bookId)).copies

describe('自動の控え', () => {
  it('変わった帳簿だけを控え、証憑は1つを使い回す', async () => {
    const router = start()
    const book = createBook(router, 'マイ帳簿')
    const db = router.bookDb(book.id)
    addReceipt(db, book.id, '領収書')
    expect(await listBackups(router, book.id)).toMatchObject({
      lastAt: null,
      failure: null,
      copies: [],
      folder: { chosen: false },
    })

    await backupBooks(router, at('27 22:10:00'))
    await backupBooks(router, at('27 23:00:00')) // 何も変えていない
    addAsset(db, 'パソコン')
    await backupBooks(router, at('28 05:38:12'))

    const { copies, lastAt } = await listBackups(router, book.id)
    expect(copies!.map((c) => c.file)).toEqual([
      '2026-12-28 05-38-12.sqlite',
      '2026-12-27 22-10-00.sqlite',
    ])
    expect(lastAt).toBe(at('28 05:38:12').toISOString())
    const dir = path.join(mac, 'backups', 'マイ帳簿')
    expect(fs.readdirSync(dir).sort()).toEqual([
      '2026-12-27 22-10-00.sqlite',
      '2026-12-28 05-38-12.sqlite',
      'attachments',
      'kanean.json',
    ])
    expect(fs.readdirSync(path.join(dir, 'attachments'))).toHaveLength(1)
    expect(fs.readdirSync(path.join(mac, 'tmp'))).toEqual([])
  })

  it('仕訳の件数が、控えごとに分かる', async () => {
    const router = start()
    const book = createBook(router, 'マイ帳簿')
    const db = router.bookDb(book.id)
    createInitialFiscalYear(db, 2026)
    db.insert(journalEntries)
      .values({
        fiscalYearId: 1,
        entryDate: '2026-12-01',
        source: 'manual',
        status: 'confirmed',
        createdAt: 'x',
        updatedAt: 'x',
      })
      .run()
    await backupBooks(router)
    expect((await copiesOf(router, book.id))![0]).toMatchObject({ entryCount: 1 })
  })

  it('アーカイブした帳簿も控え、同じ名前の帳簿は別のフォルダにする', async () => {
    const router = start()
    const [a, b] = [createBook(router, '帳簿/A'), createBook(router, '帳簿/A')]
    archiveBook(router, a.id)
    await backupBooks(router)
    expect(fs.readdirSync(path.join(mac, 'backups')).sort()).toEqual(['帳簿_A', '帳簿_A 2'])
    expect(await copiesOf(router, a.id)).toHaveLength(1)
    // 名前を変えても、同じフォルダに続ける
    renameBook(router, b.id, '帳簿B')
    addAsset(router.bookDb(b.id), 'パソコン')
    await backupBooks(router)
    expect(await copiesOf(router, b.id)).toHaveLength(2)
    expect(fs.readdirSync(path.join(mac, 'backups'))).toHaveLength(2)
  })

  it('壊れた帳簿は控えず、そのことを残す。控えに戻せる', async () => {
    const router = start()
    const book = createBook(router, 'マイ帳簿')
    addAsset(router.bookDb(book.id), 'パソコン')
    await backupBooks(router, at('27 10:00'))
    router.closeBook(book.id)
    const bytes = fs.readFileSync(bookDbPath(book.id))
    bytes.fill(0xff, 4096, 4096 * 6)
    fs.writeFileSync(bookDbPath(book.id), bytes)

    vi.spyOn(console, 'error').mockImplementation(() => {})
    await backupBooks(router, at('28 10:00'))
    const { copies, failure, lastAt } = await listBackups(router, book.id)
    expect(failure).toMatch(/壊れたところがあります/)
    expect(lastAt).toBe(at('27 10:00').toISOString())

    // アプリが「どこまで取ったか」の記録は、戻した帳簿の中身と合わないので捨てる。
    advanceWatermark(mac, book.id, 'bank_ufj', { since: '2026-01-01', until: '2026-12-27' })
    expect(await restoreBackup(router, book.id, copies![0].file, at('28 11:00'))).toEqual({
      madeAt: at('27 10:00').toISOString(),
      before: null,
    })
    expect(getWatermark(mac, book.id, 'bank_ufj')).toBeNull()
    expect(names(router.bookDb(book.id))).toEqual(['パソコン'])
    await backupBooks(router, at('28 12:00'))
    expect((await listBackups(router, book.id)).failure).toBeNull()
  })

  it('読めないファイルになっていても、理由を言い、戻せば知らせは消える', async () => {
    const router = start()
    const book = createBook(router, 'マイ帳簿')
    addAsset(router.bookDb(book.id), 'パソコン')
    await backupBooks(router)
    router.closeBook(book.id)
    const file = bookDbPath(book.id)
    for (const rest of ['-wal', '-shm']) fs.rmSync(file + rest, { force: true })
    fs.writeFileSync(file, 'x'.repeat(8192))
    await backupBooks(router)
    const { failure, copies } = await listBackups(router, book.id)
    expect(failure).toMatch(/壊れたところがあります/)
    expect(await restoreBackup(router, book.id, copies![0].file)).toMatchObject({ before: null })
    expect(names(router.bookDb(book.id))).toEqual(['パソコン'])
    expect((await listBackups(router, book.id)).failure).toBeNull()
  })
})

describe('keptCopies（残す控え）', () => {
  const kept = (...days: string[]) =>
    keptCopies(days.map((d) => ({ madeAt: new Date(d).toISOString(), d }))).map((c) => c.d)

  it('同じ日は最後の1つ。ただし、新しい3つは残す', () => {
    expect(
      kept(
        '2026-12-27 09:00',
        '2026-12-27 10:00',
        '2026-12-28 09:00',
        '2026-12-28 10:00',
        '2026-12-28 11:00',
        '2026-12-28 12:00',
      ),
    ).toEqual(['2026-12-28 12:00', '2026-12-28 11:00', '2026-12-28 10:00', '2026-12-27 10:00'])
  })

  it('日ごとに14日分、それより前は月ごとに12か月分', () => {
    const days = Array.from({ length: 500 }, (_, i) => new Date(2026, 11, 28 - i, 12).toString())
    const result = kept(...days).map((d) => new Date(d))
    expect(result).toHaveLength(14 + 11)
    expect(result.at(-1)!.getMonth()).toBe(0) // 1月末
    expect(result.at(-1)!.getDate()).toBe(31)
  })
})

describe('控えに戻す', () => {
  it('その時点の仕訳と証憑に戻り、戻す前の内容にも戻れる', async () => {
    const router = start()
    const book = createBook(router, 'マイ帳簿')
    const receipt = addReceipt(router.bookDb(book.id), book.id, '領収書')
    addAsset(router.bookDb(book.id), 'パソコン')
    await backupBooks(router, at('20 10:00'))

    // 控えた後に、領収書を消して、別のものを足す
    const db = router.bookDb(book.id)
    db.delete(attachments).run()
    deleteAttachmentFile(book.id, receipt)
    addAsset(db, '机')
    const later = addReceipt(db, book.id, '請求書')

    const [old] = (await copiesOf(router, book.id))!
    const { before } = await restoreBackup(router, book.id, old.file, at('21 09:00'))
    expect(names(router.bookDb(book.id))).toEqual(['パソコン'])
    expect(readAttachmentFile(book.id, receipt).toString()).toBe('領収書')
    expect(fs.readdirSync(attachmentDir(book.id))).toEqual([receipt])
    expect(before).toBe('2026-12-21 09-00-00.sqlite')

    await restoreBackup(router, book.id, before!, at('21 09:01'))
    expect(names(router.bookDb(book.id))).toEqual(['パソコン', '机'])
    expect(fs.readdirSync(attachmentDir(book.id))).toEqual([later])
  })

  it('いまの帳簿の名前は変えない', async () => {
    const router = start()
    const book = createBook(router, 'マイ帳簿')
    await backupBooks(router)
    renameBook(router, book.id, '青葉デザイン')
    await restoreBackup(router, book.id, (await copiesOf(router, book.id))![0].file)
    expect(listBooks(router).map((b) => b.name)).toEqual(['青葉デザイン'])
  })

  it('入れ替わりで消えるはずの控えにも戻せる', async () => {
    const router = start()
    const book = createBook(router, 'マイ帳簿')
    for (const time of ['09', '10', '11', '12']) {
      addAsset(router.bookDb(book.id), `${time}時`)
      await backupBooks(router, at(`27 ${time}:00`))
    }
    addAsset(router.bookDb(book.id), 'その後')
    const oldest = (await copiesOf(router, book.id))!.at(-1)!
    expect(oldest.file).toBe('2026-12-27 10-00-00.sqlite')
    await restoreBackup(router, book.id, oldest.file, at('27 13:00'))
    expect(names(router.bookDb(book.id))).toEqual(['09時', '10時'])
  })

  it('書き換わった控えには戻さず、いまの帳簿はそのまま', async () => {
    const router = start()
    const book = createBook(router, 'マイ帳簿')
    await backupBooks(router)
    const [copy] = (await copiesOf(router, book.id))!
    addAsset(router.bookDb(book.id), 'パソコン')
    fs.appendFileSync(path.join(mac, 'backups', 'マイ帳簿', copy.file), 'x')
    await expect(restoreBackup(router, book.id, copy.file)).rejects.toThrow(
      '控えが壊れているので、戻せません',
    )
    expect(names(router.bookDb(book.id))).toEqual(['パソコン'])
    await expect(restoreBackup(router, book.id, '2020-01-01 00-00-00.sqlite')).rejects.toThrow(
      'その控えが見つかりません',
    )
  })
})

describe('控えの置き場所', () => {
  it('選んだフォルダの中に専用のフォルダを作り、すぐに控える', async () => {
    const router = start()
    const book = createBook(router, 'マイ帳簿')
    await changeBackupFolder(router, disk)
    expect(await listBackups(router, book.id)).toMatchObject({
      folder: { path: path.join(disk, FOLDER_NAME), chosen: true },
      copies: [{}],
    })
    // もう一度、その中のフォルダを選んでも、入れ子にしない
    await changeBackupFolder(router, path.join(disk, FOLDER_NAME))
    expect(fs.readdirSync(path.join(disk, FOLDER_NAME))).toEqual(['マイ帳簿'])
    await expect(changeBackupFolder(router, path.join(disk, 'ない/フォルダ'))).rejects.toThrow(
      '見つかりません',
    )
  })

  it('外付けのディスクを外している間は控えられない。つなぐと、続きを控える', async () => {
    const router = start()
    const book = createBook(router, 'マイ帳簿')
    await changeBackupFolder(router, disk, at('27 10:00'))
    const away = `${disk}-away`
    fs.renameSync(disk, away)
    try {
      await backupBooks(router, at('28 10:00')) // 変わっていないので、困らない
      expect(await listBackups(router, book.id)).toMatchObject({
        failure: null,
        copies: null,
        lastAt: at('27 10:00').toISOString(),
      })
      vi.spyOn(console, 'error').mockImplementation(() => {})
      addAsset(router.bookDb(book.id), 'パソコン')
      await backupBooks(router, at('29 10:00'))
      expect(await listBackups(router, book.id)).toMatchObject({
        failure: '控えの置き場所につながりません',
        copies: null,
        lastAt: at('27 10:00').toISOString(),
      })
      expect(fs.existsSync(disk)).toBe(false)
    } finally {
      fs.renameSync(away, disk)
    }
    await backupBooks(router, at('30 10:00'))
    expect(await listBackups(router, book.id)).toMatchObject({
      failure: null,
      copies: [{}, {}],
      lastAt: at('30 10:00').toISOString(),
    })
  })

  it('場所の名前を、Finder で見る名前にする', () => {
    const label = (folder: string) => folderLabel(folder, '/Users/me')
    expect(label('/Users/me/Library/Mobile Documents/com~apple~CloudDocs/Kanean の控え')).toBe(
      'iCloud Drive › Kanean の控え',
    )
    expect(label('/Users/me/Library/CloudStorage/Dropbox/Kanean の控え')).toBe(
      'Dropbox › Kanean の控え',
    )
    expect(label('/Volumes/BACKUP/Kanean の控え')).toBe('BACKUP › Kanean の控え')
    expect(label('/Users/me/Documents/仕事/Kanean の控え')).toBe('書類 › 仕事 › Kanean の控え')
    expect(label('/opt/data/kanean/Kanean の控え')).toBe('kanean › Kanean の控え')
  })
})

describe('別のパソコンで、控えから始める', () => {
  it('どのフォルダを選んでも見つかり、続きの控えも同じ場所に取る', async () => {
    const old = start()
    const book = createBook(old, 'マイ帳簿')
    const receipt = addReceipt(old.bookDb(book.id), book.id, '領収書')
    await changeBackupFolder(old, disk, at('27 10:00'))

    const newMac = path.join(disk, 'new-mac')
    const router = start(newMac)
    const root = path.join(disk, FOLDER_NAME)
    const found = await findBackups(root)
    expect(found).toMatchObject([
      {
        bookId: book.id,
        bookName: 'マイ帳簿',
        dir: path.join(root, 'マイ帳簿'),
        copies: [{ madeAt: at('27 10:00').toISOString() }],
      },
    ])
    expect(await findBackups(disk)).toEqual(found)
    expect(await findBackups(path.join(root, 'マイ帳簿'))).toEqual(found)
    expect(await findBackups(mac)).toEqual([])

    const from = { dir: found[0].dir, file: found[0].copies[0].file }
    expect(await importBackup(router, from, 'auto')).toMatchObject({
      outcome: 'same-id',
      bookName: 'マイ帳簿',
      attachmentCount: 1,
    })
    expect(listBooks(router)).toMatchObject([{ id: book.id, name: 'マイ帳簿' }])
    expect(readAttachmentFile(book.id, receipt).toString()).toBe('領収書')
    expect(await copiesOf(router, book.id)).toHaveLength(1)

    await expect(importBackup(router, from, 'auto')).rejects.toThrow(ImportConflictError)
  })
})
