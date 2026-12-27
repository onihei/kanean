/** 減価償却費の計算の表に書く文字（決算書の新旧の様式で共通）。 */

/** 償却方法の略称。一括償却・少額特例・任意償却には書かない。 */
export const METHOD_SHORT: Readonly<Record<string, string>> = {
  straight_line: '定額',
  declining_balance: '定率',
  old_straight_line: '旧定額',
  old_declining_balance: '旧定率',
}

export function ratioText(ratio: number): string {
  return Number.isInteger(ratio) ? String(ratio) : ratio.toFixed(1)
}
