import type { ReactNode } from 'react'

/** 帳簿を開く前の画面（使い方・帳簿・年度を選ぶ、開けなかった理由を出す）の共通の枠。 */
export function Welcome({
  title,
  lead,
  children,
}: {
  title: ReactNode
  lead?: ReactNode
  children: ReactNode
}) {
  return (
    <main className="welcome">
      <div className="brand">Kanean</div>
      <h1>{title}</h1>
      {lead && <p className="sub">{lead}</p>}
      <div className="stack">{children}</div>
    </main>
  )
}
