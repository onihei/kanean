import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { App } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { folderDialog, scheduleBackups } from '../backups.js'
import { desktopRoutes } from '../desktopRoutes.js'
import { desktopEnv } from './env.js'

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

/** 終わり方だけを持つ、アプリの代わり。 */
function fakeApp() {
  const app = Object.assign(new EventEmitter(), { exit: vi.fn(), relaunch: vi.fn() })
  const quit = () => {
    const event = { preventDefault: vi.fn() }
    app.emit('will-quit', event)
    return event
  }
  return { app: app as unknown as App & EventEmitter, quit }
}

describe('控えを取る時機', () => {
  it('開いたあとと、開いている間に取る。失敗しても続ける', async () => {
    const { app } = fakeApp()
    const backup = vi.fn().mockRejectedValue(new Error('x'))
    vi.spyOn(console, 'error').mockImplementation(() => {})
    scheduleBackups(app, backup)
    expect(backup).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(backup).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1000)
    expect(backup).toHaveBeenCalledTimes(5)
  })

  it('閉じるときは、控え終えてから終わる', async () => {
    const { app, quit } = fakeApp()
    let done = () => {}
    scheduleBackups(app, () => new Promise((resolve) => (done = resolve)))
    expect(quit().preventDefault).toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(100)
    expect(app.exit).not.toHaveBeenCalled()
    done()
    await vi.advanceTimersByTimeAsync(0)
    expect(app.exit).toHaveBeenCalledOnce()
    expect(app.relaunch).not.toHaveBeenCalled()
  })

  it('置き場所の返事が無くても、1分で終わる。その間に開こうとしていたら、開き直す', async () => {
    const { app, quit } = fakeApp()
    scheduleBackups(app, () => new Promise(() => {}))
    quit()
    app.emit('activate')
    await vi.advanceTimersByTimeAsync(59_000)
    expect(app.exit).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(app.relaunch).toHaveBeenCalledOnce()
    expect(app.exit).toHaveBeenCalledOnce()
  })
})

describe('フォルダを選ぶダイアログ', () => {
  it('iCloud Drive が使えるなら、そこから始める', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'kanean-home-'))
    expect(folderDialog('keep', home)).not.toHaveProperty('defaultPath')
    const cloud = path.join(home, 'Library/Mobile Documents/com~apple~CloudDocs')
    fs.mkdirSync(cloud, { recursive: true })
    expect(folderDialog('find', home)).toMatchObject({
      defaultPath: cloud,
      properties: ['openDirectory'],
    })
    fs.rmSync(home, { recursive: true })
  })
})

describe('控えの操作（/api/desktop）', () => {
  it('選んだフォルダを返す。やめたときは null', async () => {
    const chooseFolder = vi
      .fn()
      .mockResolvedValueOnce('/Volumes/BACKUP')
      .mockResolvedValueOnce(null)
    const showBackupFolder = vi.fn()
    const routes = desktopRoutes(desktopEnv({ chooseFolder, showBackupFolder }))
    const choose = async () =>
      (
        await routes.request('/desktop/choose-folder', {
          method: 'POST',
          body: JSON.stringify({ purpose: 'keep' }),
        })
      ).json()
    expect(await choose()).toEqual({ path: '/Volumes/BACKUP' })
    expect(await choose()).toEqual({ path: null })
    expect(chooseFolder).toHaveBeenCalledWith('keep')
    await routes.request('/desktop/backup-folder/show', { method: 'POST' })
    expect(showBackupFolder).toHaveBeenCalledOnce()
  })
})
