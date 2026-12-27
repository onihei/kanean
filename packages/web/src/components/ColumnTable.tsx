/** 渡された CSV の列の番号。 */
export const columnsOf = (
  header: readonly string[] | null,
  rows: readonly string[][],
): number[] => [...Array(Math.max(header?.length ?? 0, ...rows.map((r) => r.length))).keys()]

/** 渡された CSV の先頭の数行と、列ごとの意味を選ぶ欄。 */
export function ColumnTable<R extends string>({
  header,
  roles,
  rows,
  groups,
  onRole,
}: {
  header: readonly string[] | null
  roles: readonly (R | null | undefined)[]
  rows: readonly string[][]
  /** 選べる意味。label を付けたものは、その見出しでまとめる。 */
  groups: readonly { label?: string; roles: readonly { role: R; label: string }[] }[]
  onRole: (column: number, role: R | null) => void
}) {
  const columns = columnsOf(header, rows)
  const optionsOf = (choices: readonly { role: R; label: string }[]) =>
    choices.map((r) => (
      <option key={r.role} value={r.role}>
        {r.label}
      </option>
    ))
  return (
    <div className="tbl-wrap">
      <table className="tbl csv-source">
        <thead>
          <tr>
            {columns.map((c) => (
              <th key={c} className={roles[c] ? 'used' : undefined}>
                <select
                  value={roles[c] ?? ''}
                  aria-label={`「${header?.[c] || `${c + 1}列目`}」の意味`}
                  onChange={(e) => onRole(c, (e.target.value || null) as R | null)}
                >
                  <option value="">使わない</option>
                  {groups.map((g) =>
                    g.label ? (
                      <optgroup key={g.label} label={g.label}>
                        {optionsOf(g.roles)}
                      </optgroup>
                    ) : (
                      optionsOf(g.roles)
                    ),
                  )}
                </select>
                {header && <span className="ellipsis">{header[c]}</span>}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr key={i}>
              {columns.map((c) => (
                <td key={c} className={roles[c] ? 'used' : undefined} title={row[c]}>
                  {row[c]}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
