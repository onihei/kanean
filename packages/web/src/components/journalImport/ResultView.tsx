import type { JournalImportResult } from '@kanean/shared'
import type { ReactNode } from 'react'
import { navigate, type Route } from '../../nav/route.js'
import { Icon } from '../../ui/Icon.js'

/** 取り込んだ結果と、次にすること。 */
export function ResultView({
  result: r,
  onClose,
}: {
  result: JournalImportResult
  onClose: () => void
}) {
  const made = [
    [r.made.accounts, '科目'],
    [r.made.subAccounts, '補助科目'],
    [r.made.partners, '取引先'],
    [r.made.departments, '部門'],
  ].filter(([n]) => Number(n) > 0)
  const first = r.years[0].year
  const handover = r.years.filter((y) => y.filed).map((y) => y.year)
  const go = (route: Route) => () => {
    navigate(route)
    onClose()
  }
  const next: {
    key: string
    title: string
    detail: ReactNode
    action: string
    main?: boolean
    open: () => void
  }[] =
    handover.length > 0
      ? [
          {
            key: 'handover',
            title: `${handover.map((y) => `${y}年度`).join('と')}の引き継ぎを終える`,
            detail: `${r.needsOpening ? '開始残高を入れ、' : ''}前の会計ソフトと数字が同じか${r.hasAssets ? '、固定資産が台帳にあるか' : ''}を確かめて、年度を締めます。手順は「決算整理」に並んでいて、あとからでも続けられます。`,
            action: '引き継ぎを進める',
            main: true,
            open: go({ tab: 'closing', year: handover[0] }),
          },
        ]
      : [
          ...(r.needsOpening
            ? [
                {
                  key: 'opening',
                  title: `${first}年度の開始残高を入力する`,
                  detail: `前の会計ソフトの、${first}年の期首の残高を写します。${r.years.length > 1 ? 'あとの年度の開始残高は、自動で決まります。' : 'その年に始めた事業なら、要りません。'}`,
                  action: '入力する',
                  main: true,
                  open: go({ tab: 'settings', settingsSection: 'opening', year: first }),
                },
              ]
            : []),
          {
            key: 'trial',
            title: '試算表を、前の会計ソフトと見比べる',
            detail: '科目ごとの残高が同じなら、正しく移せています。',
            action: '試算表を見る',
            main: !r.needsOpening,
            open: go({ tab: 'trial', year: first }),
          },
          ...(r.hasAssets
            ? [
                {
                  key: 'assets',
                  title: '固定資産を台帳に追加する',
                  detail:
                    '減価償却の計算と決算書に使います。前の会計ソフトの、期首の未償却残高を写します。',
                  action: '台帳を開く',
                  open: go({ tab: 'assets', year: r.years.at(-1)!.year }),
                },
              ]
            : []),
        ]
  return (
    <div className="stack">
      <ul className="import-years">
        {r.years.map((y) => (
          <li key={y.year}>
            <span>{y.year}年度</span>
            <span className="num">{y.count.toLocaleString()}件</span>
            <span className="muted small">
              {[y.isNew && '年度を新しく作りました', y.filed && '前の会計ソフトで申告ずみ']
                .filter(Boolean)
                .join('・')}
            </span>
          </li>
        ))}
      </ul>
      <p className="small sub">
        {made.length > 0 &&
          `${made.map(([n, label]) => `${label}${n}`).join('・')}を新しく作りました。`}
        {r.learned > 0 && 'これから取り込む明細の科目は、この仕訳帳の付け方に合わせて推測します。'}
        {r.directMethod &&
          '減価償却の仕訳は、この仕訳帳と同じく、資産の科目から直接引く付け方（直接法）で入れます。'}
        取り込みは、設定の「データの保管」から取り消せます。
      </p>
      <section>
        <h3>次にすること</h3>
        <ul className="todo import-next">
          {next.map((n) => (
            <li key={n.key}>
              <Icon name="circle" />
              <span className="grow">
                <b>{n.title}</b>
                <span className="muted">{n.detail}</span>
              </span>
              <button
                type="button"
                className={n.main ? 'btn btn-sm btn-primary' : 'btn btn-sm'}
                onClick={n.open}
              >
                {n.action}
              </button>
            </li>
          ))}
        </ul>
      </section>
    </div>
  )
}
