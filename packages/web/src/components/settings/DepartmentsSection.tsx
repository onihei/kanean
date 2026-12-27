import { api, type Department } from '../../api.js'
import { useKept, useQuery } from '../../lib/query.js'
import { formatHash } from '../../nav/route.js'
import { Icon } from '../../ui/Icon.js'
import { Loaded } from '../../ui/layout.js'
import { Menu } from '../../ui/overlay.js'
import { SavedName } from '../../ui/SavedField.js'
import { AddByName, Section, setUsed } from './layout.js'

/** 部門。店・事業・案件など、損益を分けて見たい単位。 */
export function DepartmentsSection() {
  const query = useQuery('departments', null, () => api.departments(true), true)
  return (
    <Section
      title="部門"
      lead={
        <>
          店・事業・案件など、損益を分けて見たいときに作ります。仕訳に付けた部門ごとの成績は
          <a href={formatHash({ tab: 'dept' })}>部門別損益計算書</a>で見られます。
        </>
      }
    >
      <Loaded query={query}>{(list) => <Departments list={list} />}</Loaded>
    </Section>
  )
}

function Departments({ list }: { list: readonly Department[] }) {
  const [all, setAll] = useKept('settings/departments/all', false)
  const unused = list.filter((d) => !d.isActive).length
  return (
    <section className="panel">
      <ul className="name-list">
        {list
          .filter((d) => all || d.isActive)
          .map((d) => (
            <li key={d.id} className={d.isActive ? undefined : 'muted'}>
              <SavedName
                value={d.name}
                label={`${d.name}の名前`}
                onSave={(to) => api.updateDepartment(d.id, to)}
              />
              <Menu
                button={<Icon name="more" />}
                className="btn btn-icon btn-sm btn-ghost"
                label={`${d.name}の操作`}
                align="right"
                items={[
                  {
                    label: d.isActive ? 'この部門を使わない' : 'この部門をまた使う',
                    onSelect: () =>
                      void setUsed(d.name, !d.isActive, (used) =>
                        api.setDepartmentActive(d.id, used),
                      ),
                  },
                ]}
              />
            </li>
          ))}
      </ul>
      <AddByName what="部門" onAdd={api.createDepartment}>
        {unused > 0 && (
          <label className="check" style={{ marginLeft: 'auto' }}>
            <input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} />
            使わないものも出す（{unused}）
          </label>
        )}
      </AddByName>
    </section>
  )
}
