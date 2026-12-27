/**
 * 銀行・カードの明細の文字を、見比べられる形にそろえる（照合だけに使い、保存する値は変えない）。
 *
 * 明細は半角カナで届くことが多く、小さい字（ッ・ョ）が大きい字になり、長音がハイフンになる。
 * 「ｽﾀ-ﾊﾞﾂｸｽ」と「スターバックス」を同じ文字列にする。
 */
export function foldBankText(text: string): string {
  return text
    .normalize('NFKC')
    .toUpperCase()
    .replace(/[ァィゥェォッャュョヮヵヶ]/g, (c) => LARGE_KANA[c])
    .replace(/[-‐‑‒–—−ー]/g, 'ー')
    .replace(/[\s・.,'’"“”]/g, '')
}

const LARGE_KANA: Record<string, string> = {
  ァ: 'ア',
  ィ: 'イ',
  ゥ: 'ウ',
  ェ: 'エ',
  ォ: 'オ',
  ッ: 'ツ',
  ャ: 'ヤ',
  ュ: 'ユ',
  ョ: 'ヨ',
  ヮ: 'ワ',
  ヵ: 'カ',
  ヶ: 'ケ',
}

/** 振込の名義に付く法人の略号と、会社名に付く法人格。名前どうしを比べるときは外す。 */
const CORPORATE =
  /株式会社|有限会社|合同会社|合資会社|合名会社|一般社団法人|一般財団法人|公益社団法人|特定非営利活動法人|NPO法人|医療法人|税理士法人|カブシキガイシヤ|ユウゲンガイシヤ|ゴウドウガイシヤ|イツパンシヤダンホウジン|㈱|㈲|\((株|有|同|資|名|社|財|カ|ユ|ド|シヤ|ザイ)\)?|^(カ|ユ|ド|シヤ|ザイ)\)|\((カ|ユ|ド|シヤ|ザイ)$/g

/** 会社や人の名前を、法人格を外して比べられる形にする。 */
export const foldName = (name: string): string =>
  foldBankText(name.replace(/㈱|㈲/g, '')).replace(CORPORATE, '').replace(/[()]/g, '')

/** 銀行が摘要の頭に付ける、振込の印（「振込 ﾌﾘｺﾐ ﾄﾞ)ｿﾗ」のように重なることもある）。 */
const HEAD = /^(?:(?:フリコミ|振込入金|振込|入金)\s*)+/

/**
 * 振込の摘要（「フリコミ カ)ソラノワ」）に名前が現れる相手を探す。2文字までの名前は、偶然の一致を避けて丸ごと同じときだけ。
 * 明細の数だけ呼ぶので、相手の名前は先に1度だけそろえておく。
 */
export function nameFinder<T>(
  items: readonly T[],
  namesOf: (item: T) => readonly (string | null | undefined)[],
): (description: string) => T[] {
  const known = items.map((item) => ({
    item,
    names: namesOf(item).flatMap((n) => (n && foldName(n)) || []),
  }))
  return (description) => {
    const text = foldName(description.normalize('NFKC').replace(HEAD, ''))
    return known
      .filter(({ names }) => names.some((n) => (n.length >= 3 ? text.includes(n) : text === n)))
      .map(({ item }) => item)
  }
}

/** 振込の摘要に、この名前のどれかが現れるか。 */
export const mentionsName = (
  description: string,
  names: readonly (string | null | undefined)[],
): boolean => nameFinder([names], (n) => n)(description).length > 0
