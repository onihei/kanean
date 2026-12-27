import { registrationNumber } from '@kanean/shared'

/** 適格請求書発行事業者の登録番号を、国税庁の公表サイトで確かめる。番号の形になるまでは出さない。 */
export function RegistrationLink({ regNo }: { regNo: string | null | undefined }) {
  const number = registrationNumber(regNo ?? '')
  return (
    number && (
      <a
        href={`https://www.invoice-kohyo.nta.go.jp/regno-search/detail?selRegNo=${number.slice(1)}`}
        target="_blank"
        rel="noreferrer"
      >
        国税庁の公表サイトで確かめる
      </a>
    )
  )
}
