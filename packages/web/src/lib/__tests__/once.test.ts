import { describe, expect, it, vi } from 'vitest'
import { once } from '../once.js'

/** 答えを好きなときに返せる送信。 */
function slow(body: string) {
  let answer = () => {}
  const send = vi.fn(
    () => new Promise<Response>((resolve) => (answer = () => resolve(new Response(body)))),
  )
  return { send, answer: () => answer() }
}

describe('同じ書き込みを続けて送らない', () => {
  it('終わる前にもう一度押しても1回だけ送り、どちらにも答えを返す', async () => {
    const a = slow('a')
    const both = [once('a', a.send), once('a', a.send)]
    expect(a.send).toHaveBeenCalledTimes(1)
    a.answer()
    expect(await Promise.all(both.map(async (r) => (await r).text()))).toEqual(['a', 'a'])
  })

  it('終わったあとなら、同じ内容でも送る。失敗したあともやり直せる', async () => {
    const send = vi.fn(async () => new Response('ok'))
    await once('a', send)
    await once('a', send)
    expect(send).toHaveBeenCalledTimes(2)
    await expect(once('b', () => Promise.reject(new Error('だめ')))).rejects.toThrow('だめ')
    expect(await (await once('b', send)).text()).toBe('ok')
  })

  it('間に別の書き込みを挟んだら送る（入れて、外して、また入れる）', () => {
    const on = slow('on')
    const off = slow('off')
    void once('on', on.send)
    void once('off', off.send)
    void once('on', on.send)
    expect(on.send).toHaveBeenCalledTimes(2)
  })
})
