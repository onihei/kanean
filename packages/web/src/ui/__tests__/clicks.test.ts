import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { ignoreStrayClicks } from '../clicks.js'

describe('ignoreStrayClicks', () => {
  let pressed: string[] = []
  let now = 0
  const press = (el: Element, after: number, detail = 1) => {
    now += after
    const event = new MouseEvent('click', {
      bubbles: true,
      cancelable: true,
      clientX: 10,
      clientY: 10,
      detail,
    })
    Object.defineProperty(event, 'timeStamp', { value: now })
    el.dispatchEvent(event)
  }
  const button = (text: string, once = false) => {
    const el = document.createElement('button')
    el.textContent = text
    if (once) el.dataset.once = ''
    el.addEventListener('click', () => pressed.push(text))
    document.body.append(el)
    return el
  }

  beforeAll(ignoreStrayClicks)
  beforeEach(() => {
    pressed = []
    now += 10_000
  })
  afterEach(() => document.body.replaceChildren())

  it('押したあとに同じ場所へ現れた別のボタンは、二度押しの2回目では押さない', () => {
    press(button('発行する'), 0)
    const save = button('PDF を保存')
    press(save, 120)
    expect(pressed).toEqual(['発行する'])
    press(save, 500)
    expect(pressed).toEqual(['発行する', 'PDF を保存'])
  })

  const row = (text: string) => {
    const table = document.createElement('table')
    table.innerHTML = '<tbody><tr><td></td></tr></tbody>'
    const cell = table.querySelector('td')!
    cell.textContent = text
    table.querySelector('tr')!.addEventListener('click', () => pressed.push(text))
    document.body.append(table)
    return cell
  }

  it('窓を閉じたあとに現れた表の行も、二度押しの2回目では開かない', () => {
    press(button('削除'), 0)
    const next = row('12/20 家賃')
    press(next, 150)
    expect(pressed).toEqual(['削除'])
    press(next, 500)
    press(next, 150)
    expect(pressed).toEqual(['削除', '12/20 家賃', '12/20 家賃'])
  })

  it('ラベルを押して続けて届く、中のチェックの click は止めない', () => {
    const label = document.createElement('label')
    label.innerHTML = '仕事だけに使う<input type="checkbox">'
    document.body.append(label)
    press(button('割合を足す'), 0)
    press(label, 150)
    expect(label.querySelector('input')!.checked).toBe(true)
  })

  it('同じボタンを続けて押す操作は通す', () => {
    const next = button('次のページ')
    press(next, 0)
    press(next, 120)
    expect(pressed).toEqual(['次のページ', '次のページ'])
  })

  it('窓やファイルを出すボタンは、二度押しでも1回だけ動かす', () => {
    const csv = button('CSV', true)
    press(csv, 0)
    press(csv, 120)
    expect(pressed).toEqual(['CSV'])
    press(csv, 900)
    expect(pressed).toEqual(['CSV', 'CSV'])
  })

  it('キーを押し続けても、窓やファイルを出すのは1回だけ', () => {
    const csv = button('CSV', true)
    press(csv, 0, 0)
    for (let i = 0; i < 20; i++) press(csv, 60, 0)
    expect(pressed).toEqual(['CSV'])
  })
})
