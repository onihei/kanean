let latest: { key: string; sent: Promise<Response> } | null = null

/**
 * 直前と同じ書き込みがまだ終わっていなければ、送らずにその答えを待つ（続けて押しても、二重に登録しない）。
 * 間に別の書き込みを挟んだものは送る（同じ値に戻す操作を落とさない）。
 */
export async function once(key: string, send: () => Promise<Response>): Promise<Response> {
  if (latest?.key !== key) {
    const mine = { key, sent: send() }
    latest = mine
    const done = () => {
      if (latest === mine) latest = null
    }
    void mine.sent.then(done, done)
  }
  return (await latest!.sent).clone()
}
