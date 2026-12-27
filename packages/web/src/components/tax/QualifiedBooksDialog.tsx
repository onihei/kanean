import { Dialog } from '../../ui/overlay.js'

const CHECK_SHEET = 'https://www.nta.go.jp/law/joho-zeikaishaku/sonota/jirei/pdf/0026011-062_01.pdf'

const GROUPS: readonly { title: string; items: readonly string[] }[] = [
  {
    title: '自分でそろえること',
    items: [
      '「国税関係帳簿の電磁的記録等による保存等に係る…特例の適用を受ける旨の届出書」を、申告の期限までに税務署へ出している',
      '1月1日から、仕訳帳と総勘定元帳をこのアプリでつけている（年の途中からの乗り換えは当てはまりません）',
      '画面と印刷の環境、アプリの操作のしかたと、記帳と保存の手順を書いたものを備えている',
      '税務調査で求められたら、帳簿のデータを渡せる',
    ],
  },
  {
    title: 'このアプリがすること',
    items: [
      '訂正と削除の履歴を、変える前の内容と一緒に残す（仕訳帳の「変更の履歴」）',
      '仕訳を登録した日時を残す（あとから変えられません）',
      '日付・金額・取引先を組み合わせて探せる。取引先の無い仕訳も探せる（仕訳帳の「絞り込み」）',
      '仕訳帳と総勘定元帳を、同じ仕訳の番号でたどれる',
      '帳簿を CSV で書き出せる（仕訳帳・総勘定元帳・設定の「データの保管」）',
    ],
  },
]

/** 優良な電子帳簿の条件。ソフトの認証が無いので、使う人が自分で確かめて選ぶ。 */
export function QualifiedBooksDialog({ onClose }: { onClose: () => void }) {
  return (
    <Dialog
      title="優良な電子帳簿の条件"
      onClose={onClose}
      foot={
        <button type="button" className="btn" onClick={onClose}>
          閉じる
        </button>
      }
    >
      <div className="stack conditions">
        <p>
          Kanean は、条件を満たすソフトとしての認証（JIIMA
          認証）を受けていません。操作説明書も付いていません。国税庁の
          <a href={CHECK_SHEET} target="_blank" rel="noreferrer">
            チェックシート
          </a>
          の「認証ソフト以外」の欄を自分で確かめ、すべて当てはまるときだけ選んでください。迷うときは、税務署か税理士に聞いてください。
        </p>
        {GROUPS.map(({ title, items }) => (
          <section key={title}>
            <h3>{title}</h3>
            <ul>
              {items.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </Dialog>
  )
}
