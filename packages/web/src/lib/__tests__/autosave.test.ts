import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AUTOSAVE_WAIT, autosaver, type SaveStatus } from '../autosave.js'

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

function setup() {
  const sent: { value: string; done: () => void; fail: (message: string) => void }[] = []
  const statuses: SaveStatus[] = []
  const saver = autosaver<string>(
    (value) =>
      new Promise((resolve, reject) =>
        sent.push({ value, done: resolve, fail: (m) => reject(new Error(m)) }),
      ),
    (s) => statuses.push(s),
  )
  return { saver, sent, statuses, values: () => sent.map((s) => s.value) }
}

describe('自動保存', () => {
  it('打っている間は待ち、止まったら最後の内容だけを送る', async () => {
    const { saver, values } = setup()
    for (const v of ['a', 'ab', 'abc']) {
      saver.queue(v)
      await vi.advanceTimersByTimeAsync(AUTOSAVE_WAIT - 1)
    }
    expect(values()).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    expect(values()).toEqual(['abc'])
  })

  it('保存中に直した分は、終わってから送る（順番が入れ替わらない）', async () => {
    const { saver, sent, values, statuses } = setup()
    saver.queue('1')
    void saver.flush()
    await vi.advanceTimersByTimeAsync(0)
    saver.queue('2')
    saver.queue('3')
    const all = saver.flush()
    await vi.advanceTimersByTimeAsync(0)
    expect(values()).toEqual(['1'])
    sent[0].done()
    await vi.advanceTimersByTimeAsync(0)
    expect(values()).toEqual(['1', '3'])
    sent[1].done()
    expect(await all).toBe(true)
    expect(statuses).toEqual([{ kind: 'saved' }, { kind: 'saved' }])
  })

  it('失敗したら知らせ、次に送るときにやり直す', async () => {
    const { saver, sent, values, statuses } = setup()
    saver.queue('1')
    const first = saver.flush()
    await vi.advanceTimersByTimeAsync(0)
    sent[0].fail('つながりません')
    expect(await first).toBe(false)
    expect(statuses).toEqual([{ kind: 'failed', message: 'つながりません' }])
    const again = saver.flush()
    await vi.advanceTimersByTimeAsync(0)
    expect(values()).toEqual(['1', '1'])
    sent[1].done()
    expect(await again).toBe(true)
  })

  it('待っている分が無ければ何も送らず、前の結果を返す', async () => {
    const { saver, values } = setup()
    expect(await saver.flush()).toBe(true)
    expect(values()).toEqual([])
  })
})
