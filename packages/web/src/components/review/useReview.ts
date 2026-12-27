import { useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { api, type DraftView, type SplitLine, type WithholdingSaleInput } from '../../api.js'
import { accountKey, defaultTaxCategory, parseAccountKey, useMasters } from '../../lib/masters.js'
import { notifyChanged, useKept, useQuery, type Query } from '../../lib/query.js'
import { inlineLines, similarDrafts } from '../../lib/review.js'
import { toast, toastError } from '../../ui/overlay.js'

/** 書き込みの結果が届く前から、直した科目を画面に出しておくための控え。 */
interface Edit {
  account?: string
  taxCategoryId?: number | null
}

type Undo = (drafts: readonly DraftView[]) => Promise<unknown>

/** 1回の片づけ。戻せるように、片づけたときの姿と戻し方を持つ。 */
export interface Act {
  id: number
  drafts: readonly DraftView[]
  /** 行に出す、どう片づけたか。 */
  label: string
  /** 渡した下書きの分を元に戻す。書き込みが終わるまでは null。 */
  undo: Undo | null
  /** 2行で1つの片づけ（口座間の振替）。1行だけは戻せない。 */
  paired?: boolean
  /** 戻し終えて、下書きが届き直すのを待っている。 */
  undone?: boolean
  /** 一覧から外した。確認待ちから消えたと分かるまでは、また現れないように覚えておく。 */
  hidden?: boolean
}

/** 書き込んだ結果。failures は、書き込めなかった下書きとその理由。 */
interface Written {
  undo: Undo
  paired?: boolean
  failures?: ReadonlyMap<number, string>
}

export interface Review {
  query: Query<DraftView[]>
  /** 確認待ちの下書き。片づけた行も、{@link sweep} するまでは同じ場所に残る。 */
  drafts: readonly DraftView[]
  /** 片づけた行（下書きの id ごと）。 */
  done: ReadonlyMap<number, Act>
  /** 画面で科目などを直した下書き。絞り込みの条件から外れても、絞り込み直すまでは一覧に残す。 */
  touched: ReadonlySet<number>
  /** 確定などに失敗した理由（下書きの id ごと）。 */
  errors: ReadonlyMap<number, string>
  setAccount: (drafts: readonly DraftView[], account: string) => void
  setTax: (draft: DraftView, taxCategoryId: number | null) => void
  /** 候補があれば候補どおりに片づけ、無ければいまの科目で確定する。 */
  accept: (draft: DraftView) => Promise<void>
  acceptAll: (drafts: readonly DraftView[]) => Promise<void>
  exclude: (drafts: readonly DraftView[]) => Promise<void>
  /** 相手の科目を分けて確定する。書き込めなければ投げる。 */
  split: (draft: DraftView, lines: readonly SplitLine[]) => Promise<void>
  /** 源泉徴収された売上の入金として確定する。書き込めなければ投げる。 */
  recordWithheld: (draft: DraftView, input: WithholdingSaleInput) => Promise<void>
  /** 片づけた1行を元に戻す。まとめて片づけた行も、押した行だけを戻す。 */
  undoRow: (draft: DraftView) => Promise<void>
  undoLast: () => Promise<void>
  /** いちばん新しく元に戻した行。 */
  undone: RefObject<DraftView | null>
  /** 候補を使わず、ふつうに科目を選ぶ。 */
  dismiss: (draft: DraftView) => void
  /** 片づけた行を一覧から外す。 */
  sweep: () => void
  /** 絞り込みを変えたとき。直した行・片づけた行を、一覧に残しておくのをやめる。 */
  release: () => void
}

const without = <K, V>(map: ReadonlyMap<K, V>, keys: Iterable<K>): ReadonlyMap<K, V> => {
  const next = new Map(map)
  for (const k of keys) next.delete(k)
  return next
}
const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e))
let nextActId = 1
const CONFIRMED = '確定済み'

/** 知らせに出す、片づけた明細の名前。額と科目は、一覧の行に残る。 */
const nameOf = ({ description: text }: DraftView): string =>
  !text ? '1件' : `「${text.length > 18 ? `${text.slice(0, 17)}…` : text}」`

/**
 * 確認待ちの下書きと、その片づけ方。
 * 片づけた行はすぐに消さず、その場に残して印を付ける。消すと下の行が同じ場所へ上がってきて、
 * 続けて押したときに別の取引を確定してしまう。
 */
export function useReview(): Review {
  const query = useQuery('drafts', null, () => api.drafts(), true)
  const masters = useMasters()
  const [edits, setEdits] = useState<ReadonlyMap<number, Edit>>(new Map())
  const [acts, setActs] = useState<readonly Act[]>([])
  const [touched, setTouched] = useState<ReadonlySet<number>>(new Set())
  const [errors, setErrors] = useState<ReadonlyMap<number, string>>(new Map())
  const [dismissed, setDismissed] = useKept<ReadonlySet<number>>('review/dismissed', new Set())
  const latestDismissed = useRef(dismissed)
  latestDismissed.current = dismissed
  /** 書き込み中の科目変更。確定はこれを待ってから送る。 */
  const saving = useRef(new Map<number, Promise<unknown>>())
  /** 新しいものが最後。「元に戻す」は、ここから1つずつ戻す。 */
  const history = useRef<Act[]>([])
  const undoing = useRef(Promise.resolve())
  const undone = useRef<DraftView | null>(null)
  const { data } = query

  // 届いた値に反映された控えは捨てる。残すと、あとから別の場所で変わった科目を隠してしまう。
  useEffect(() => {
    if (!data) return
    const byId = new Map(data.map((d) => [d.id, d]))
    setEdits((current) => {
      const settled = [...current].filter(([id, edit]) => {
        const counter = byId.get(id)?.lines[1]
        return (
          !counter ||
          ((edit.account ?? accountKey(counter)) === accountKey(counter) &&
            (edit.taxCategoryId === undefined || edit.taxCategoryId === counter.taxCategoryId))
        )
      })
      return settled.length > 0
        ? without(
            current,
            settled.map(([id]) => id),
          )
        : current
    })
    // 戻した行が届き直したら印を外し、外した行が確認待ちから消えたら忘れる。
    const waiting = (a: Act) =>
      a.drafts.some((d) =>
        data.some((x) => x.id === d.id || (d.rawId !== null && x.rawId === d.rawId)),
      )
    setActs((current) => {
      const left = current.filter((a) => (a.undone ? !waiting(a) : !a.hidden || waiting(a)))
      return left.length === current.length ? current : left
    })
  }, [data])

  const done = useMemo(
    () => new Map(acts.flatMap((a) => a.drafts.map((d) => [d.id, a] as const))),
    [acts],
  )
  const drafts = useMemo(() => {
    const names = new Map(masters.accounts.map((a) => [a.id, a.name]))
    const subs = new Map(masters.subAccounts.map((s) => [s.id, s.name]))
    const waiting = (data ?? [])
      .filter((d) => !done.has(d.id))
      .map((d): DraftView => {
        const shown = dismissed.has(d.id) ? { ...d, suggestion: null } : d
        const edit = edits.get(d.id)
        const lines = edit && inlineLines(d)
        if (!edit || !lines) return shown
        const ref = edit.account ? parseAccountKey(edit.account) : lines.counter
        const taxCategoryId =
          edit.taxCategoryId !== undefined
            ? edit.taxCategoryId
            : edit.account
              ? defaultTaxCategory(masters, ref, d.entryDate)
              : lines.counter.taxCategoryId
        const counter = {
          ...lines.counter,
          ...ref,
          taxCategoryId,
          accountName: names.get(ref.accountId) ?? '',
          subAccountName: ref.subAccountId === null ? null : (subs.get(ref.subAccountId) ?? null),
        }
        return { ...shown, edited: true, lines: [lines.own, counter] }
      })
    return [...waiting, ...acts.flatMap((a) => (a.hidden ? [] : a.drafts))]
  }, [data, done, acts, dismissed, edits, masters])

  /** 片づけた印を付けてから書き込む。1件も書き込めなければ印を外し、投げる。 */
  const perform = async (
    targets: readonly DraftView[],
    label: string,
    text: string,
    work: () => Promise<Written>,
  ) => {
    const act: Act = { id: nextActId++, drafts: targets, label, undo: null }
    const ids = targets.map((d) => d.id)
    setErrors((e) => without(e, ids))
    setActs((a) => [...a, act])
    try {
      await Promise.all(ids.map((id) => saving.current.get(id)))
      const { undo, paired, failures = new Map<number, string>() } = await work()
      const written: Act = {
        ...act,
        undo,
        paired,
        drafts: targets.filter((d) => !failures.has(d.id)),
      }
      setErrors((e) => new Map([...e, ...failures]))
      if (written.drafts.length === 0) throw new Error('確定できませんでした')
      history.current.push(written)
      setActs((a) => a.map((x) => (x.id === act.id ? written : x)))
      const said =
        failures.size === 0
          ? text
          : `${written.drafts.length}件を確定しました。${failures.size}件は確定できなかったので残しています`
      toast(said, { key: 'review', label: '元に戻す', onSelect: () => void undoLast() })
    } catch (e) {
      setActs((a) => a.filter((x) => x.id !== act.id))
      throw e
    } finally {
      notifyChanged()
    }
  }
  /** {@link perform} して、書き込めなかった理由は行に出す。 */
  const finish = (...args: Parameters<typeof perform>): Promise<void> =>
    perform(...args).catch((e: unknown) =>
      setErrors((m) => new Map([...m, [args[0][0].id, messageOf(e)]])),
    )

  const undo = async (act: Act, rows: readonly DraftView[]) => {
    if (!act.undo) return
    try {
      await act.undo(rows)
    } catch (e) {
      toastError(e)
      return
    }
    const minus = (all: readonly Act[]): Act[] =>
      all
        .map((a) =>
          a.id === act.id ? { ...a, drafts: a.drafts.filter((d) => !rows.includes(d)) } : a,
        )
        .filter((a) => a.drafts.length > 0)
    history.current = minus(history.current)
    undone.current = rows[0]
    setActs((a) => [...minus(a), { ...act, id: nextActId++, drafts: rows, undone: true }])
    notifyChanged()
    toast(
      rows.length > 1
        ? `${rows.length}件を確認待ちに戻しました`
        : `${nameOf(rows[0])}を確認待ちに戻しました`,
      {
        key: 'review',
        ...(history.current.length > 0 && {
          label: 'もう1つ前も戻す',
          onSelect: () => void undoLast(),
        }),
      },
    )
  }
  /** 続けて押されても、1つずつ順に戻す。 */
  const inTurn = (work: () => Promise<void> | undefined): Promise<void> =>
    (undoing.current = undoing.current.then(work))
  const undoLast = () =>
    inTurn(() => {
      const last = history.current.at(-1)
      return last && undo(last, last.drafts)
    })
  const undoRow = (d: DraftView) =>
    inTurn(() => {
      const act = history.current.find((a) => a.drafts.some((x) => x.id === d.id))
      return act && undo(act, act.paired ? act.drafts : act.drafts.filter((x) => x.id === d.id))
    })

  const save = (draft: DraftView, edit: Edit) => {
    const lines = inlineLines(draft)
    if (!lines) return
    setEdits(
      (m) => new Map([...m, [draft.id, { ...(edit.account ? {} : m.get(draft.id)), ...edit }]]),
    )
    setTouched((t) => new Set([...t, draft.id]))
    setErrors((e) => without(e, [draft.id]))
    const before = saving.current.get(draft.id) ?? Promise.resolve()
    const work = before
      .catch(() => {})
      .then(() =>
        api.setLine(
          lines.counter.id,
          edit.account ? parseAccountKey(edit.account) : { taxCategoryId: edit.taxCategoryId },
        ),
      )
    saving.current.set(draft.id, work)
    work
      .catch((e: unknown) => {
        setEdits((m) => without(m, [draft.id]))
        setErrors((m) => new Map([...m, [draft.id, messageOf(e)]]))
      })
      .finally(() => {
        if (saving.current.get(draft.id) === work) saving.current.delete(draft.id)
        notifyChanged()
      })
  }

  const setAccount = (targets: readonly DraftView[], account: string) => {
    for (const d of targets) save(d, { account })
    if (targets.length !== 1) return
    const rest = similarDrafts(
      targets[0],
      drafts.filter((d) => !done.has(d.id)),
    ).filter((d) => accountKey(d.lines[1]) !== account)
    if (rest.length === 0) return
    const name = masters.accounts.find((a) => a.id === parseAccountKey(account).accountId)?.name
    toast(`同じ摘要があと${rest.length}件あります`, {
      key: 'similar',
      label: `${name}にする`,
      onSelect: () => rest.forEach((d) => save(d, { account })),
    })
  }

  /** 帳簿に載せない。もう帳簿にある取引なら、その仕訳をこの明細の口座のものにして、残高が合うようにする。 */
  const exclude = (targets: readonly DraftView[]) =>
    finish(
      targets,
      '載せない',
      targets.length === 1
        ? `帳簿に載せない明細にしました（${targets[0].description ?? ''}）`
        : `${targets.length}件を帳簿に載せない明細にしました`,
      async () => {
        const moved = new Map<number, readonly number[]>()
        for (const { id, rawId, suggestion } of targets) {
          if (rawId === null) continue
          if (suggestion?.kind === 'recorded')
            moved.set(id, (await api.dropDuplicate(id, suggestion.entryId)).logIds)
          else await api.ignoreRaw(rawId)
        }
        return {
          undo: async (rows) => {
            for (const { id, rawId, edited, lines } of rows) {
              const [, counter] = lines
              if (rawId !== null)
                await api.restoreRaw(
                  rawId,
                  edited && lines.length === 2
                    ? {
                        accountId: counter.accountId,
                        subAccountId: counter.subAccountId,
                        taxCategoryId: counter.taxCategoryId,
                      }
                    : undefined,
                )
              const logIds = moved.get(id) ?? []
              if (logIds.length > 0) await api.bulkRevert([...logIds])
            }
          },
        }
      },
    )

  const asImported = (id: number) => api.unconfirmEntry(id, null, { asImported: true })
  const splitting = (d: DraftView, lines: readonly SplitLine[]): Parameters<typeof perform> => [
    [d],
    CONFIRMED,
    `${nameOf(d)}を確定しました`,
    async () => {
      await api.splitDraft(d.id, [...lines])
      return { undo: () => asImported(d.id) }
    },
  ]

  const accept = (d: DraftView): Promise<void> => {
    const s = d.suggestion
    if (s?.kind === 'recorded') return exclude([d])
    if (s?.kind === 'split') return finish(...splitting(d, s.lines))
    if (s?.kind === 'invoice') {
      return finish([d], '入金済み', `入金済みにしました（${s.label}）`, async () => {
        await api.settleDraft(d.id, s.documentIds)
        return { undo: () => asImported(d.id) }
      })
    }
    if (s?.kind === 'transfer') {
      return finish(
        drafts.filter((x) => x.rawId === s.outRawId || x.rawId === s.inRawId),
        CONFIRMED,
        '口座間の振替として確定しました',
        async () => {
          const entryId = await api.linkTransfer(s.outRawId, s.inRawId)
          await api.confirm(entryId)
          return {
            paired: true,
            undo: async () => {
              await api.unconfirmEntry(entryId)
              await api.unlinkTransfer(s.outRawId)
            },
          }
        },
      )
    }
    return finish([d], CONFIRMED, `${nameOf(d)}を確定しました`, async () => {
      await api.confirm(d.id)
      return { undo: () => api.unconfirmEntry(d.id) }
    })
  }

  const recordWithheld = (d: DraftView, input: WithholdingSaleInput) => {
    // 候補の無い入金から入れたときも、片づけた行には売上として入れたことを出す。
    const shown: DraftView = {
      ...d,
      suggestion: { kind: 'split', reason: 'withheld', lines: [], ready: true, confidence: 'high' },
    }
    return perform([shown], CONFIRMED, `${nameOf(shown)}を確定しました`, async () => {
      const { entryId, saleEntryId } = await api.postWithholdingSale({ ...input, draftId: d.id })
      return {
        undo: async () => {
          await asImported(entryId)
          if (saleEntryId !== null) await api.deleteEntry(saleEntryId)
        },
      }
    })
  }

  const acceptAll = (targets: readonly DraftView[]) =>
    perform(targets, CONFIRMED, `${targets.length}件を確定しました`, async () => {
      const results = await api.confirmBatch(targets.map((d) => d.id))
      return {
        failures: new Map(
          results.filter((r) => !r.ok).map((r) => [r.id, r.error ?? '確定できませんでした']),
        ),
        undo: async (rows) => {
          for (const { id } of rows) await api.unconfirmEntry(id)
        },
      }
    }).catch(toastError)

  const sweep = () =>
    setActs((a) =>
      a.some((x) => x.undo && !x.hidden) ? a.map((x) => (x.undo ? { ...x, hidden: true } : x)) : a,
    )

  return {
    query,
    drafts,
    done,
    touched,
    errors,
    setAccount,
    setTax: (d, taxCategoryId) => save(d, { taxCategoryId }),
    accept,
    acceptAll,
    exclude,
    split: (d, lines) => perform(...splitting(d, lines)),
    recordWithheld,
    undoRow,
    undoLast,
    undone,
    dismiss: (d) => {
      setTouched((t) => new Set([...t, d.id]))
      setDismissed(new Set([...dismissed, d.id]))
      toast('候補を使わず、科目を選びます', {
        key: 'dismiss',
        label: '候補に戻す',
        onSelect: () =>
          setDismissed(new Set([...latestDismissed.current].filter((id) => id !== d.id))),
      })
    },
    sweep,
    release: () => {
      setTouched(new Set())
      sweep()
    },
  }
}
