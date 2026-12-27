import { describe, expect, it, vi } from 'vitest'
import type { MenuItemConstructorOptions } from 'electron'
import { OPENABLE_TABS, SCREEN_LABELS } from '@kanean/shared'
import { appMenu, contextMenu, type MenuActions } from '../menus.js'

const actions = () =>
  ({
    open: vi.fn(),
    press: vi.fn(),
    print: vi.fn(),
    back: vi.fn(),
    forward: vi.fn(),
    reload: vi.fn(),
    openCorner: vi.fn(),
    showDataFolder: vi.fn(),
  }) satisfies MenuActions
const items = (menu: MenuItemConstructorOptions[]): MenuItemConstructorOptions[] =>
  menu
    .flatMap((m) => [m, ...items((m.submenu as MenuItemConstructorOptions[] | undefined) ?? [])])
    .filter((m) => m.type !== 'separator')

describe('メニューバー', () => {
  it('すべての画面を開ける', () => {
    const a = actions()
    for (const item of items(appMenu(a, { dev: false })))
      if (item.click) (item.click as () => void)()
    for (const tab of OPENABLE_TABS) expect(a.open, SCREEN_LABELS[tab]).toHaveBeenCalledWith(tab)
  })

  it('ショートカットは重ならない', () => {
    const keys = items(appMenu(actions(), { dev: true })).flatMap((i) => i.accelerator ?? [])
    expect(new Set(keys).size).toBe(keys.length)
  })

  it('開発者ツールは、配布版には出さない', () => {
    const has = (dev: boolean) =>
      items(appMenu(actions(), { dev })).some((i) => i.role === 'toggleDevTools')
    expect(has(true)).toBe(true)
    expect(has(false)).toBe(false)
  })
})

describe('右クリックのメニュー', () => {
  const flags = {
    canUndo: false,
    canRedo: false,
    canCut: true,
    canCopy: true,
    canPaste: false,
    canDelete: false,
    canSelectAll: true,
    canEditRichly: false,
  }
  const roles = (p: { isEditable: boolean; selectionText: string }) =>
    contextMenu({ ...p, editFlags: flags }).flatMap((i) =>
      i.role ? [[i.role, i.enabled ?? true]] : [],
    )

  it('入力欄では編集の項目。できないことは選べない', () => {
    expect(roles({ isEditable: true, selectionText: '' })).toEqual([
      ['cut', true],
      ['copy', true],
      ['paste', false],
      ['selectAll', true],
    ])
  })

  it('選んだ文字の上ではコピー', () => {
    expect(roles({ isEditable: false, selectionText: '294,381' })).toEqual([['copy', true]])
  })

  it('何も無いところでは出さない', () => {
    expect(roles({ isEditable: false, selectionText: ' ' })).toEqual([])
  })
})
