import { act, StrictMode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { useFocusKeeper } from '../focusKeeper.js'

function List({ rows, done = [] }: { rows: readonly string[]; done?: readonly string[] }) {
  useFocusKeeper()
  return (
    <main>
      <h1 tabIndex={-1}>一覧</h1>
      <table>
        <tbody>
          {rows.map((r) => (
            <tr key={r}>
              <td>
                <input aria-label={`${r}の名前`} />
              </td>
              <td>
                {done.includes(r) ? (
                  <button type="button" aria-label={`${r}を戻す`} key="undo" />
                ) : (
                  <button type="button" aria-label={`${r}を消す`} key="remove" />
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </main>
  )
}

describe('焦点の置き場', () => {
  let root: Root
  const show = (rows: readonly string[], done?: readonly string[]) =>
    act(async () =>
      root.render(
        <StrictMode>
          <List rows={rows} done={done} />
        </StrictMode>,
      ),
    )
  const at = () =>
    document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.textContent
  const focus = (label: string) =>
    document.querySelector<HTMLElement>(`[aria-label="${label}"]`)!.focus()

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    const box = document.body.appendChild(document.createElement('div'))
    root = createRoot(box)
  })
  afterEach(async () => {
    await act(async () => root.unmount())
    document.body.replaceChildren()
  })

  it('消した行の代わりに、同じ位置に来た行の同じ列へ移る。最後の行なら1つ前へ', async () => {
    await show(['A', 'B', 'C'])
    focus('Bを消す')
    await show(['A', 'C'])
    expect(at()).toBe('Cを消す')
    await show(['A'])
    expect(at()).toBe('Aを消す')
    await show([])
    expect(at()).toBe('一覧')
  })

  it('行は残り、押したボタンだけが入れ替わったら、代わりのボタンへ移る', async () => {
    await show(['A', 'B'])
    focus('Aを消す')
    await show(['A', 'B'], ['A'])
    expect(at()).toBe('Aを戻す')
  })

  it('人が自分で外したあとに消えても、焦点を奪わない', async () => {
    await show(['A', 'B'])
    focus('Aを消す')
    ;(document.activeElement as HTMLElement).blur()
    await new Promise((done) => setTimeout(done))
    await show(['B'])
    expect(document.activeElement).toBe(document.body)
  })
})
