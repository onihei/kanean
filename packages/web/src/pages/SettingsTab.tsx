import type { ComponentType } from 'react'
import { AccountsSection } from '../components/settings/AccountsSection.js'
import { AiSection } from '../components/settings/AiSection.js'
import { BooksSection } from '../components/settings/BooksSection.js'
import { BusinessSection } from '../components/settings/BusinessSection.js'
import { CounterpartiesSection } from '../components/settings/CounterpartiesSection.js'
import { DataSection } from '../components/settings/DataSection.js'
import { DepartmentsSection } from '../components/settings/DepartmentsSection.js'
import { ItemsSection } from '../components/settings/ItemsSection.js'
import { OpeningSection } from '../components/settings/OpeningSection.js'
import { RulesSection } from '../components/settings/RulesSection.js'
import { ServicesSection } from '../components/settings/ServicesSection.js'
import { SETTINGS } from '../nav/nav.js'
import { formatHash } from '../nav/route.js'
import { Page } from '../ui/layout.js'

const SECTIONS: Record<string, ComponentType> = {
  business: BusinessSection,
  opening: OpeningSection,
  accounts: AccountsSection,
  counterparties: CounterpartiesSection,
  items: ItemsSection,
  departments: DepartmentsSection,
  services: ServicesSection,
  rules: RulesSection,
  books: BooksSection,
  data: DataSection,
  ai: AiSection,
}

/** 前の版の URL で使っていた名前。 */
const RENAMED: Record<string, string> = {
  subAccounts: 'accounts',
  mode: 'books',
  formats: 'services',
}

/** 設定。左の一覧から項目を選び、右で直す。どの項目を開いているかは URL が持つ（知らない名前なら事業者情報）。 */
export function SettingsTab({ section = '' }: { section?: string }) {
  const wanted = RENAMED[section] ?? section
  const key = Object.hasOwn(SECTIONS, wanted) ? wanted : 'business'
  const Section = SECTIONS[key]
  return (
    <Page title="設定">
      <div className="with-list settings">
        <nav className="side-list" aria-label="設定の項目">
          {SETTINGS.map((g) => (
            <div key={g.group}>
              <h3>{g.group}</h3>
              {g.items.map((s) => (
                <a
                  key={s.key}
                  href={formatHash({ tab: 'settings', settingsSection: s.key })}
                  className={s.key === key ? 'active' : undefined}
                  aria-current={s.key === key ? 'page' : undefined}
                >
                  {s.label}
                </a>
              ))}
            </div>
          ))}
        </nav>
        <div className="grow">
          <Section key={key} />
        </div>
      </div>
    </Page>
  )
}
