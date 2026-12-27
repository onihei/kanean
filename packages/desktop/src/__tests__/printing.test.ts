import { describe, expect, it } from 'vitest'
import { EventEmitter } from 'node:events'
import type { BrowserWindow } from 'electron'
import { desktopRoutes } from '../desktopRoutes.js'
import { desktopEnv } from './env.js'
import { fileNameOf, PrintPreviews } from '../printing.js'

function setup() {
  const paths: string[] = []
  const windows: EventEmitter[] = []
  const previews = new PrintPreviews((path) => {
    paths.push(path)
    windows.push(new EventEmitter())
    return windows.at(-1) as unknown as BrowserWindow
  })
  const screen = (title: string, body: string) =>
    ({
      getTitle: () => title,
      webContents: { printToPDF: async () => Buffer.from(body) },
    }) as unknown as BrowserWindow
  const routes = desktopRoutes(
    desktopEnv({
      print: () => previews.show(screen('試算表 2026年度 — 青葉', '%PDF-1')),
      printed: (id) => previews.read(id),
    }),
  )
  const get = (path: string) => routes.request(path.replace('/api', '').split('#')[0])
  return { previews, paths, windows, screen, routes, get }
}

describe('印刷の仕上がり', () => {
  it('いまの画面を PDF にして、別の窓で開く', async () => {
    const { routes, paths, get } = setup()
    expect((await routes.request('/desktop/print', { method: 'POST' })).status).toBe(200)
    const res = await get(paths[0])
    expect(res.headers.get('Content-Type')).toBe('application/pdf')
    expect(await res.text()).toBe('%PDF-1')
    expect(decodeURIComponent(paths[0])).toContain('/試算表 2026年度 — 青葉.pdf')
  })

  it('続けて開いても、前の仕上がりは変わらない', async () => {
    const { previews, screen, paths, get } = setup()
    await previews.show(screen('仕訳帳', 'a'))
    await previews.show(screen('試算表', 'b'))
    expect(await (await get(paths[0])).text()).toBe('a')
    expect(await (await get(paths[1])).text()).toBe('b')
  })

  it('窓を閉じたら捨てる', async () => {
    const { previews, screen, paths, windows, get } = setup()
    await previews.show(screen('仕訳帳', 'a'))
    windows[0].emit('closed')
    expect((await get(paths[0])).status).toBe(404)
  })
})

describe('保存するときのファイル名', () => {
  it('帳簿名に使えない文字があれば置き換える', () => {
    expect(fileNameOf('仕訳帳 2026年度 — A/B:C')).toBe('仕訳帳 2026年度 — A_B_C.pdf')
    expect(fileNameOf(' ')).toBe('印刷.pdf')
  })
})
