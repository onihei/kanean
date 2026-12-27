import { api, type BusinessSettingsView } from '../../api.js'
import { useQuery } from '../../lib/query.js'
import { DateInput } from '../../ui/inputs.js'
import { Field, Loaded, Panel } from '../../ui/layout.js'
import { attempt } from '../../ui/overlay.js'
import { SavedField } from '../../ui/SavedField.js'
import { RegistrationLink } from '../RegistrationLink.js'
import { Section } from './layout.js'
import { Seal } from './Seal.js'
import { TaxProfilePanel } from './TaxProfilePanel.js'

/** 事業者の名前・住所と、申告のしかた。申告書・請求書・消費税の計算の前提になる。 */
export function BusinessSection() {
  const query = useQuery('businessSettings', null, api.businessSettings, true)
  return (
    <Section
      title="事業者情報"
      lead="申告書・青色申告決算書・請求書に、ここに入れた内容が載ります。入力した内容は、欄を離れると保存されます。"
    >
      <Loaded query={query}>
        {(settings) => (
          <>
            <Profile settings={settings} />
            <InvoiceProfile settings={settings} />
            <TaxProfilePanel />
          </>
        )}
      </Loaded>
    </Section>
  )
}

type TextKey =
  | 'businessName'
  | 'ownerName'
  | 'ownerNameKana'
  | 'industry'
  | 'postalCode'
  | 'address'
  | 'phone'
  | 'email'
  | 'taxOffice'
  | 'invoiceRegNo'
  | 'bankAccount'

/** 文字の欄に渡す、いまの値と保存のしかた。 */
const textOf = (settings: BusinessSettingsView, key: TextKey) => ({
  value: settings[key],
  onSave: async (text: string) => (await api.updateBusinessSettings({ [key]: text }))[key],
})

function Profile({ settings }: { settings: BusinessSettingsView }) {
  return (
    <Panel title="事業者">
      <div className="grid-2">
        <SavedField
          label="屋号"
          placeholder="無ければ空けておきます"
          {...textOf(settings, 'businessName')}
        />
        <SavedField
          label="業種"
          placeholder="例 ソフトウェア開発"
          hint="申告書の「職業」と、決算書の「業種名」に載ります"
          {...textOf(settings, 'industry')}
        />
        <SavedField label="氏名" placeholder="例 青葉 太郎" {...textOf(settings, 'ownerName')} />
        <SavedField
          label="フリガナ"
          placeholder="例 アオバ タロウ"
          {...textOf(settings, 'ownerNameKana')}
        />
        <SavedField
          label="郵便番号"
          placeholder="例 100-0001"
          inputMode="numeric"
          {...textOf(settings, 'postalCode')}
        />
        <SavedField
          label="電話番号"
          type="tel"
          placeholder="例 03-1234-5678"
          {...textOf(settings, 'phone')}
        />
        <div className="wide">
          <SavedField
            label="住所"
            placeholder="例 東京都千代田区丸の内1-1-1"
            hint="申告する場所（納税地）の住所です"
            {...textOf(settings, 'address')}
          />
        </div>
        <SavedField label="メール" type="email" {...textOf(settings, 'email')} />
        <SavedField
          label="提出先の税務署"
          placeholder="例 麹町"
          hint={
            <>
              納税地を受け持つ税務署です（
              <a
                href="https://www.nta.go.jp/about/organization/access/map.htm"
                target="_blank"
                rel="noreferrer"
              >
                国税庁のサイトで調べる
              </a>
              ）
            </>
          }
          {...textOf(settings, 'taxOffice')}
        />
        <Field label="開業日" hint="開業届に書いた日。開業した年の計算に使います">
          <DateInput
            value={settings.openedOn ?? ''}
            placeholder="例 2026/4/1"
            onChange={(openedOn) =>
              openedOn !== settings.openedOn &&
              void attempt(() => api.updateBusinessSettings({ openedOn }))
            }
          />
        </Field>
      </div>
    </Panel>
  )
}

function InvoiceProfile({ settings }: { settings: BusinessSettingsView }) {
  return (
    <Panel title="請求書に載せるもの">
      <div className="grid-2">
        <SavedField
          label="登録番号（インボイス）"
          placeholder="例 T1234567890123"
          hint={
            settings.invoiceRegNo ? (
              <RegistrationLink regNo={settings.invoiceRegNo} />
            ) : (
              '無いと、請求書は適格請求書になりません'
            )
          }
          {...textOf(settings, 'invoiceRegNo')}
        />
        <SavedField
          label="振込先"
          rows={3}
          placeholder={'例 青葉銀行 本店 普通 1234567\nアオバ タロウ'}
          {...textOf(settings, 'bankAccount')}
        />
        <Seal />
      </div>
    </Panel>
  )
}
