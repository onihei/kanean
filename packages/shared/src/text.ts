/** 文字を探したり比べたりするための形。全角と半角、大文字と小文字、ひらがなとカタカナの違いをそろえる。 */
export const foldText = (text: string): string =>
  text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60))
