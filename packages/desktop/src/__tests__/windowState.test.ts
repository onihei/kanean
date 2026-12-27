import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  MIN_SIZE,
  openingBounds,
  readWindowState,
  writeWindowState,
  type WindowState,
} from '../windowState.js'

const main = { x: 0, y: 33, width: 1512, height: 884 }
const second = { x: 1512, y: 0, width: 1920, height: 1080 }
const state = (over: Partial<WindowState>): WindowState => ({
  x: 100,
  y: 60,
  width: 1300,
  height: 800,
  maximized: false,
  ...over,
})

describe('開くときの位置と大きさ', () => {
  it('はじめては、主な画面の中央に開く', () => {
    expect(openingBounds(null, [main])).toEqual({ x: 116, y: 45, width: 1280, height: 860 })
  })

  it('前回の場所と大きさへ戻す', () => {
    expect(openingBounds(state({}), [main])).toEqual({ x: 100, y: 60, width: 1300, height: 800 })
    expect(openingBounds(state({ x: 1700, y: 40 }), [main, second])).toMatchObject({
      x: 1700,
      y: 40,
    })
  })

  it('つかめる場所が画面に残らないときは、既定の場所に開く', () => {
    const fallback = openingBounds(null, [main])
    expect(openingBounds(state({ x: 1700, y: 40 }), [main])).toEqual(fallback) // 外したディスプレイ
    expect(openingBounds(state({ x: -1250 }), [main])).toEqual(fallback) // 左へほとんど出ている
    expect(openingBounds(state({ y: 0 }), [main])).toEqual(fallback) // 上端がメニューバーの下
    expect(openingBounds(state({ y: 900 }), [main])).toEqual(fallback) // 下へ出ている
  })

  it('少しはみ出していても、つかめるならそのまま', () => {
    expect(openingBounds(state({ x: -300 }), [main])).toMatchObject({ x: -300 })
  })

  it('前より小さい画面では、画面の大きさに収める。ただし最小の大きさは割らない', () => {
    expect(openingBounds(state({ width: 1900, height: 1000 }), [main])).toMatchObject({
      width: 1512,
      height: 884,
    })
    const small = { x: 0, y: 0, width: 1024, height: 640 }
    expect(openingBounds(state({}), [small])).toMatchObject(MIN_SIZE)
    expect(openingBounds(null, [small])).toEqual({ x: 0, y: 0, ...MIN_SIZE })
  })
})

describe('記憶', () => {
  let file: string
  beforeEach(() => {
    file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'kanean-window-')), 'window.json')
  })
  afterEach(() => fs.rmSync(path.dirname(file), { recursive: true, force: true }))

  it('書いたものを読める', () => {
    writeWindowState(file, state({ maximized: true }))
    expect(readWindowState(file)).toEqual(state({ maximized: true }))
  })

  it('無い・壊れているときは、覚えていないのと同じ', () => {
    expect(readWindowState(file)).toBeNull()
    for (const broken of ['', '{', 'null', '{"x":1}', '{"x":"1","y":2,"width":3,"height":4}']) {
      fs.writeFileSync(file, broken)
      expect(readWindowState(file), broken).toBeNull()
    }
  })
})
