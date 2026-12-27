import {
  useEffect,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type InputHTMLAttributes,
  type Key,
  type KeyboardEvent,
  type Ref,
  type RefObject,
} from 'react'
import { yen, type Yen } from '@kanean/shared'
import { useDraft } from '../lib/draft.js'
import { addDays, parseDateInput, parseMonthInput, slashDate, todayIso } from '../lib/date.js'
import { readMoney } from '../lib/format.js'
import { ranker } from '../lib/kana.js'
import { Icon } from './Icon.js'
import { useFieldProblem } from './layout.js'
import { toastError, useAnchored } from './overlay.js'

/** 帳簿の入力欄（金額・日付・候補から選ぶ欄）。どれも全角のまま打てて、キーボードだけで進められる。 */

type NativeInput = Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'type'> & {
  'data-autofocus'?: true
}

/** 日本語入力の変換を確定する Enter は、欄の操作として扱わない。 */
export const isPlainEnter = (e: KeyboardEvent): boolean =>
  e.key === 'Enter' && !e.nativeEvent.isComposing

/** 読み取れない文字が残っている間は、フォームを送らせない（送ると、打つ前の値で登録してしまう）。理由は欄の下に出す。 */
function useValidity(input: RefObject<HTMLInputElement | null>, problem: string | null) {
  useFieldProblem(problem)
  useLayoutEffect(() => {
    const el = input.current
    if (!el) return
    el.setCustomValidity(problem ?? '')
    // ブラウザの吹き出しは、下の欄に重なって数秒で消えるので出さない。欄へ移るだけにする。
    const onInvalid = (e: Event) => {
      e.preventDefault()
      if (el.form?.querySelector(':is(input, select, textarea):invalid') === el) el.focus()
    }
    el.addEventListener('invalid', onInvalid)
    return () => el.removeEventListener('invalid', onInvalid)
  }, [input, problem])
}

/**
 * 円の整数。打ちながら3桁ごとに区切る。「1,200+300」のような式も打てて、欄を離れると答えになる。空は null。
 * 読めない文字（小数や、許していないマイナス）のあいだは null と理由を渡し、打った文字は残す。
 */
export function MoneyInput({
  value,
  onChange,
  negative = false,
  ref,
  className = '',
  ...rest
}: NativeInput & {
  value: number | null
  onChange: (value: number | null, problem: string | null) => void
  negative?: boolean
  ref?: Ref<HTMLInputElement>
}) {
  const inner = useRef<HTMLInputElement>(null)
  const [draft, setDraft] = useState<string | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  useValidity(inner, problem)
  // 読めない文字を打ったあとで、外から額が入った（過去の仕訳を写したなど）。打った文字は捨てて、入った額を見せる。
  const [seen, setSeen] = useState(value)
  if (seen !== value) {
    setSeen(value)
    if (problem !== null && value !== null) {
      setProblem(null)
      setDraft(null)
    }
  }
  const caret = useRef<number | null>(null)
  const format = (n: number | null): string =>
    n == null ? '' : n < 0 ? `-${(-n).toLocaleString()}` : n.toLocaleString()

  const take = (text: string, cursor: number | null) => {
    const digitsRight = text.slice(cursor ?? text.length).replace(/\D/g, '').length
    const { value: next, problem, raw } = readMoney(text, negative)
    setProblem(problem)
    if (raw) {
      setDraft(text)
      onChange(next, problem)
      return
    }
    const shown = format(next)
    // 区切りが増減しても、打っている位置より右の数字の個数は変わらない。
    let at = shown.length
    for (let left = digitsRight; left > 0 && at > 0; at--) if (/\d/.test(shown[at - 1])) left--
    caret.current = at
    setDraft(shown)
    onChange(next, null)
  }
  useLayoutEffect(() => {
    if (caret.current == null || document.activeElement !== inner.current) return
    inner.current?.setSelectionRange(caret.current, caret.current)
    caret.current = null
  })

  return (
    <input
      {...rest}
      ref={(el) => {
        inner.current = el
        if (typeof ref === 'function') ref(el)
        else if (ref) ref.current = el
      }}
      inputMode="numeric"
      autoComplete="off"
      className={`num ${className}`}
      aria-invalid={problem ? true : rest['aria-invalid']}
      title={problem ?? rest.title}
      value={draft ?? format(value)}
      onFocus={(e) => {
        e.currentTarget.select()
        rest.onFocus?.(e)
      }}
      onChange={(e) => {
        if ((e.nativeEvent as InputEvent).isComposing) setDraft(e.target.value)
        else take(e.target.value, e.target.selectionStart)
      }}
      onCompositionEnd={(e) => take(e.currentTarget.value, null)}
      onBlur={(e) => {
        // 読めなかった文字は、直せるように残す。
        if (!problem) setDraft(null)
        rest.onBlur?.(e)
      }}
    />
  )
}

/** 小数も使う数（数量など）。digits は小数点から先の桁数。空は null。 */
export function DecimalInput({
  value,
  onChange,
  digits,
  className = '',
  ...rest
}: NativeInput & {
  value: number | null
  onChange: (value: number | null) => void
  digits: number
}) {
  const [draft, setDraft] = useState<string | null>(null)
  const take = (text: string) => {
    const [, whole = '', fraction] =
      /^[^\d.]*(\d*)(?:\.(\d*))?/.exec(text.normalize('NFKC').replaceAll(',', '')) ?? []
    const shown = fraction === undefined ? whole : `${whole}.${fraction.slice(0, digits)}`
    setDraft(shown)
    onChange(/\d/.test(shown) ? Number(shown) : null)
  }
  return (
    <input
      {...rest}
      inputMode="decimal"
      autoComplete="off"
      className={`num ${className}`}
      value={draft ?? value?.toLocaleString(undefined, { maximumFractionDigits: digits }) ?? ''}
      onFocus={(e) => {
        e.currentTarget.select()
        rest.onFocus?.(e)
      }}
      onChange={(e) => {
        if ((e.nativeEvent as InputEvent).isComposing) setDraft(e.target.value)
        else take(e.target.value)
      }}
      onCompositionEnd={(e) => take(e.currentTarget.value)}
      onBlur={(e) => {
        setDraft(null)
        rest.onBlur?.(e)
      }}
    />
  )
}

/** 欄を離れたとき（Enter でも）に保存する金額。onSave が false を返したら、打つ前の値に戻す。 */
export function SavedMoney({
  value,
  onSave,
  ...rest
}: Omit<NativeInput, 'onBlur' | 'onKeyDown'> & {
  value: number | null
  onSave: (value: Yen | null) => Promise<boolean>
  negative?: boolean
}) {
  const { shown, edited, edit, drop } = useDraft(value)
  /** 読めないまま離れたら、欄を作り直して保存してある額に戻す。 */
  const [turn, setTurn] = useState(0)
  const unread = useRef<string | null>(null)
  return (
    <MoneyInput
      {...rest}
      key={turn}
      value={shown}
      onChange={(next, problem) => {
        unread.current = problem
        if (!problem) edit(next)
      }}
      onBlur={() => {
        if (unread.current) {
          toastError(new Error(`${unread.current}。元の額に戻しました`))
          unread.current = null
          drop()
          setTurn(turn + 1)
        } else if (edited)
          void onSave(shown === null ? null : yen(shown)).then((ok) => ok || drop())
      }}
      onKeyDown={(e) => {
        if (isPlainEnter(e)) e.currentTarget.blur()
      }}
    />
  )
}

/** 打ち終わってから読み取る欄。読めなければ印を付け、打った文字は残す。 */
function useTyped(
  value: string,
  parse: (text: string) => string | null,
  onChange: (value: string) => void,
) {
  const [draft, setDraft] = useState<string | null>(null)
  const [bad, setBad] = useState(false)
  return {
    draft,
    bad,
    edit: (text: string) => {
      setBad(false)
      setDraft(text)
    },
    drop: () => setDraft(null),
    /** 読めたら（空でも）true。 */
    commit: (): boolean => {
      if (draft === null) return true
      const next = draft.trim() === '' ? '' : parse(draft)
      setBad(next === null)
      if (next === null) return false
      setDraft(null)
      if (next !== value) onChange(next)
      return true
    },
  }
}

/** 日付。「25」「1225」「12/25」のように省いて打てる。↑↓ で1日ずつ動かし、右端の印でカレンダーを開く。 */
export function DateInput({
  value,
  onChange,
  base,
  ref,
  ...rest
}: NativeInput & {
  value: string
  onChange: (iso: string) => void
  /** 省いた年・月を補う日付。既定は今の値か今日。 */ base?: string
  ref?: Ref<HTMLInputElement>
}) {
  const input = useRef<HTMLInputElement>(null)
  const picker = useRef<HTMLInputElement>(null)
  const typed = useTyped(
    value,
    (text) => parseDateInput(text, value || base || todayIso()),
    onChange,
  )
  useImperativeHandle(ref, () => input.current!)
  /** ↑↓ で動かしたら、続けて打った文字が後ろに足されないように、全部を選んだままにする。 */
  const stepped = useRef(false)
  useLayoutEffect(() => {
    if (stepped.current && document.activeElement === input.current) input.current?.select()
    stepped.current = false
  })
  useValidity(input, typed.bad ? '「12/25」のように入れてください' : null)
  return (
    <span className="control date-input">
      <input
        {...rest}
        ref={input}
        inputMode="numeric"
        autoComplete="off"
        aria-invalid={typed.bad || undefined}
        placeholder={rest.placeholder ?? '例 12/25'}
        value={typed.draft ?? (value ? slashDate(value) : '')}
        onFocus={(e) => {
          e.currentTarget.select()
          rest.onFocus?.(e)
        }}
        onChange={(e) => typed.edit(e.target.value)}
        onBlur={(e) => {
          typed.commit()
          rest.onBlur?.(e)
        }}
        onKeyDown={(e) => {
          if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && value) {
            e.preventDefault()
            typed.drop()
            onChange(addDays(value, e.key === 'ArrowUp' ? 1 : -1))
            stepped.current = true
            return
          }
          if (isPlainEnter(e) && !typed.commit()) {
            e.preventDefault()
            return
          }
          rest.onKeyDown?.(e)
        }}
      />
      <button
        type="button"
        tabIndex={-1}
        aria-label="カレンダーから選ぶ"
        disabled={rest.disabled}
        onClick={() => picker.current?.showPicker()}
      >
        <Icon name="calendar" size={14} />
      </button>
      <input
        ref={picker}
        type="date"
        tabIndex={-1}
        aria-hidden="true"
        className="date-native"
        value={value}
        onChange={(e) => e.target.value && onChange(e.target.value)}
      />
    </span>
  )
}

/** 年月（YYYY-MM）。車検証のとおりに「R2/4」とも打てる。 */
export function MonthInput({
  value,
  onChange,
  ...rest
}: NativeInput & { value: string; onChange: (month: string) => void }) {
  const input = useRef<HTMLInputElement>(null)
  const typed = useTyped(value, parseMonthInput, onChange)
  useValidity(input, typed.bad ? '「2020/4」のように入れてください' : null)
  return (
    <input
      {...rest}
      ref={input}
      autoComplete="off"
      aria-invalid={typed.bad || undefined}
      placeholder="例 2020/4、R2/4"
      value={typed.draft ?? (value ? value.replace(/^(\d+)-0?(\d+)$/, '$1年$2月') : '')}
      onFocus={(e) => e.currentTarget.select()}
      onChange={(e) => typed.edit(e.target.value)}
      onBlur={typed.commit}
      onKeyDown={(e) => {
        if (isPlainEnter(e) && !typed.commit()) e.preventDefault()
      }}
    />
  )
}

export interface ComboOption {
  key: string
  label: string
  /** 右端の添え書き（分類など）。 */
  hint?: string
  /** 検索の対象（{@link searchTarget} で作る）。 */
  search: string
  /** 名前では見つからないときに見る、普段の言葉。 */
  words?: readonly { label: string; search: string }[]
  /** 当たった、普段の言葉（{@link findOptions} が入れる）。 */
  matched?: string
  /** 当たり具合が同じときに、先に出す重み（使った回数など）。 */
  weight?: number
  /** めったに選ばないもの。当たっても、ほかの候補の後ろに出す。 */
  rare?: boolean
  /** 使わないことにしたもの。候補には出さず、もう入っている値の名前を見せるときだけに使う。 */
  retired?: boolean
}

/**
 * 打った文字に当たる候補を、よく当たる順に並べる。語の頭に当たったものが先で、当たり方が同じなら、普段の言葉より名前に当たったもの。
 * 1つも無ければ、濁点のゆれを見ずに探し直す。
 */
export function findOptions<T extends ComboOption>(
  options: readonly T[],
  text: string,
): readonly T[] {
  for (const loose of [false, true]) {
    const rank = ranker(text, loose)
    const hits = options.flatMap((o) => {
      const byName = rank(o.search)
      const [word] = (o.words ?? [])
        .flatMap(({ label, search }) => {
          const score = rank(search)
          return score === null ? [] : [{ label, score: score + 0.5 }]
        })
        .sort((a, b) => a.score - b.score)
      if (byName === null && !word) return []
      const score = Math.min(byName ?? Infinity, word?.score ?? Infinity) + (o.rare ? 1 : 0)
      return [{ o: byName === null ? { ...o, matched: word.label } : o, score }]
    })
    if (hits.length > 0)
      return hits
        .sort((a, b) => a.score - b.score || (b.o.weight ?? 0) - (a.o.weight ?? 0))
        .map(({ o }) => o)
  }
  return []
}

/**
 * 候補から1つ選ぶ。文字で絞り込み、↑↓ と Enter（または Tab）で決める。
 * 決めずに離れたら、1つに絞れていればそれを選ぶ。絞れていなければ元の値に戻し、元の値が無ければ打った文字を残して印を付ける。
 */
export function Combo({
  value,
  options,
  top = [],
  more = [],
  onChange,
  onEnter,
  create,
  ref,
  ...rest
}: NativeInput & {
  value: string | null
  options: readonly ComboOption[]
  /** 何も打っていないときに先頭へ出す候補（よく使うもの）。 */
  top?: readonly ComboOption[]
  /** 打って探したときにだけ出す候補（ふだんは選ばないもの）。 */
  more?: readonly ComboOption[]
  onChange: (key: string | null) => void
  /** 決まったあと次の欄へ移るときに使う。chose は、その Enter で候補を選んだところか。 */
  onEnter?: (chose: boolean) => void
  /** 候補に無いものを、その場で登録する。打っていた文字を渡す。 */
  create?: { label: string; onSelect: (text: string) => void }
  ref?: Ref<HTMLInputElement>
}) {
  const listId = useId()
  const box = useRef<HTMLSpanElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const [text, showText] = useState<string | null>(null)
  /** 選んだ直後に欄を離れることがあるので、描き直しを待たずに読めるようにする。 */
  const typed = useRef<string | null>(null)
  const setText = (next: string | null) => {
    typed.current = next
    showText(next)
  }
  const [lost, setLost] = useState(false)
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)
  const popover = useAnchored(box, open)
  const selected = [...options, ...more].find((o) => o.key === value)
  const listed = (rows: readonly ComboOption[]) => rows.filter((o) => !o.retired)
  const hits = text
    ? findOptions(listed([...options, ...more]), text)
    : [...top, ...listed(options)]

  const show = () => {
    setOpen(true)
    setActive(Math.max(0, text ? 0 : hits.findIndex((o) => o.key === value)))
  }
  const close = () => {
    setOpen(false)
    setText(null)
    setLost(false)
  }
  useImperativeHandle(ref, () => input.current!)
  useValidity(input, lost ? '候補から選んでください' : null)
  /** 候補の最後の1つ先は「新しく登録」。 */
  const last = create ? hits.length : hits.length - 1
  const choose = (index: number) => {
    if (hits[index]) onChange(hits[index].key)
    else if (index === hits.length) create?.onSelect(text?.trim() ?? '')
    close()
  }
  useLayoutEffect(() => {
    if (open)
      popover.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [open, active, popover])

  return (
    <span ref={box} className="control combo">
      <input
        {...rest}
        ref={input}
        aria-invalid={lost || rest['aria-invalid'] || undefined}
        role="combobox"
        autoComplete="off"
        aria-expanded={open}
        aria-controls={listId}
        title={selected?.label}
        value={text ?? selected?.label ?? ''}
        onFocus={(e) => {
          e.currentTarget.select()
          rest.onFocus?.(e)
        }}
        onClick={show}
        onChange={(e) => {
          setText(e.target.value)
          setLost(false)
          setActive(0)
          setOpen(true)
        }}
        onBlur={(e) => {
          const left = typed.current?.trim()
          const only = left && (hits.length === 1 ? hits[0] : hits.find((o) => o.label === left))
          if (left === '') onChange(null)
          else if (only) onChange(only.key)
          if (left && !only && !selected) {
            setOpen(false)
            setLost(true)
          } else close()
          rest.onBlur?.(e)
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return
          rest.onKeyDown?.(e)
          if (e.defaultPrevented) return
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault()
            if (!open) show()
            else setActive((i) => Math.max(0, Math.min(last, i + (e.key === 'ArrowDown' ? 1 : -1))))
          } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
            // 送るのはフォームに任せる
            if (open && hits[active]) choose(active)
          } else if (e.key === 'Enter') {
            e.preventDefault()
            if (open) choose(active)
            if (!open || hits[active]) onEnter?.(open)
          } else if (e.key === 'Tab') {
            if (open && text && hits[active]) choose(active)
          } else if (e.key === 'Escape' && open) {
            e.preventDefault()
            e.stopPropagation()
            close()
          }
        }}
      />
      {open && (
        <div ref={popover} id={listId} popover="manual" role="listbox" className="combo-list">
          {hits.length === 0 && !create && (
            <div className="combo-option muted">条件に合う候補はありません</div>
          )}
          {hits.map((o, i) => (
            <div
              // よく使う候補は、下の全体の並びにも同じ key で出る
              key={!text && i < top.length ? `top ${o.key}` : o.key}
              role="option"
              aria-selected={i === active}
              className={!text && i === top.length && i > 0 ? 'combo-option ruled' : 'combo-option'}
              // クリックで入力欄の焦点を失わない（blur で閉じる前に選べるように）
              onMouseDown={(e) => {
                e.preventDefault()
                choose(i)
              }}
              onMouseMove={() => i !== active && setActive(i)}
            >
              {o.label}
              {(o.matched ?? o.hint) && <span className="muted">{o.matched ?? o.hint}</span>}
            </div>
          ))}
          {create && (
            <div
              role="option"
              aria-selected={active === hits.length}
              className="combo-option create"
              onMouseDown={(e) => {
                e.preventDefault()
                choose(hits.length)
              }}
              onMouseMove={() => active !== hits.length && setActive(hits.length)}
            >
              <Icon name="plus" size={13} />
              {text?.trim() ? `「${text.trim()}」を${create.label}` : `${create.label}…`}
            </div>
          )}
        </div>
      )}
    </span>
  )
}

/** 自由に打てる欄。打つと候補が並び、選ぶと onChoose に渡す（中身は渡された側で入れる）。 */
export function SuggestInput<T>({
  value,
  onChange,
  find,
  describe,
  onChoose,
  whenEmpty = false,
  ...rest
}: NativeInput & {
  value: string
  onChange: (text: string) => void
  /** 打った文字に合う候補。補助なので、探せなくても入力は続けられる。 */
  find: (text: string) => Promise<readonly T[]>
  describe: (hit: T) => { key: Key; label: string; hint?: string }
  onChoose: (hit: T) => void
  /** 空の欄に入ったときも候補を出すか。 */
  whenEmpty?: boolean
}) {
  const box = useRef<HTMLSpanElement>(null)
  const [typed, setTyped] = useState<string | null>(null)
  const [hits, setHits] = useState<readonly T[]>([])
  const [active, setActive] = useState(-1)
  const latest = useRef(find)
  latest.current = find
  const open = hits.length > 0
  const popover = useAnchored(box, open)
  useEffect(() => {
    if (typed === null || (typed.trim() === '' && !whenEmpty)) {
      setHits([])
      return
    }
    let alive = true
    const timer = setTimeout(() => {
      latest.current(typed).then(
        (found) => {
          if (!alive) return
          setHits(found)
          setActive(-1)
        },
        () => {},
      )
    }, 120)
    return () => {
      alive = false
      clearTimeout(timer)
    }
  }, [typed, whenEmpty])
  const choose = (hit: T) => {
    setTyped(null)
    onChoose(hit)
  }
  return (
    <span ref={box} className="control suggest">
      <input
        {...rest}
        value={value}
        autoComplete="off"
        onFocus={(e) => {
          if (value === '') setTyped('')
          rest.onFocus?.(e)
        }}
        onChange={(e) => {
          onChange(e.target.value)
          setTyped(e.target.value)
        }}
        onBlur={(e) => {
          setTyped(null)
          rest.onBlur?.(e)
        }}
        onKeyDown={(e) => {
          if (open && !e.nativeEvent.isComposing) {
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault()
              setActive((i) =>
                Math.max(-1, Math.min(hits.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1))),
              )
              return
            }
            if (e.key === 'Enter' && hits[active]) {
              e.preventDefault()
              choose(hits[active])
              return
            }
            if (e.key === 'Escape') {
              e.preventDefault()
              e.stopPropagation()
              setTyped(null)
              return
            }
          }
          rest.onKeyDown?.(e)
        }}
      />
      {open && (
        <div ref={popover} popover="manual" className="combo-list" role="listbox">
          {hits.map((hit, i) => {
            const { key, label, hint } = describe(hit)
            return (
              <div
                key={key}
                role="option"
                aria-selected={i === active}
                className="combo-option"
                onMouseDown={(e) => {
                  e.preventDefault()
                  choose(hit)
                }}
                onMouseMove={() => i !== active && setActive(i)}
              >
                {label}
                {hint && <span className="muted">{hint}</span>}
              </div>
            )
          })}
        </div>
      )}
    </span>
  )
}
