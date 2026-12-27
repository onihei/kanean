import fs from 'node:fs'
import path from 'node:path'
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { FILING_PART_LABELS, FILING_PARTS } from '@kanean/shared'
import { z } from 'zod'
import type {
  FilingInstructionSheet,
  FilingPrecheck,
  FilingRecord,
  FilingSheetGroup,
} from '../apiTypes.js'
import { ok, problem } from '../result.js'
import { bookArg, defineTool, query, yearArg, type ToolDeps } from './register.js'

/**
 * 申告の提出支援（filing spec / mcp-server spec「申告の準備」「申告の完了記録」）。
 *
 * 読み: precheck（前提の不備）と入力指示書（作成コーナー転記値）。
 * 書き: 完了記録の作成＋控えの添付だけ。記録の削除・設定の変更はここからはできない。
 * どの応答も「提出可能」を宣言しない——判定はいつも人（と税理士）の側にある。
 */

/** 控えファイルの拡張子 → Content-Type（本体の受理形式と同じ集合）。 */
const CONTENT_TYPES: Record<string, string> = {
  '.pdf': 'application/pdf',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.heic': 'image/heic',
  '.heif': 'image/heif',
}

const screenName = ({ screen, subject }: FilingSheetGroup): string =>
  subject ? `${screen}（${subject}）` : screen

/** 始める前に見る全体。画面の一覧と、帳簿に無いので利用者に聞くこと。 */
const overviewOf = ({
  year,
  groups,
  checksum,
  consumptionApplicable,
  disclaimer,
}: FilingInstructionSheet) => ({
  year,
  parts: FILING_PARTS.map((part) => ({
    part,
    label: FILING_PART_LABELS[part],
    screens: groups.filter((g) => g.part === part).map(screenName),
  })).filter((p) => p.screens.length > 0),
  askFirst: groups.flatMap((g) =>
    g.items
      .filter((i) => i.kind === 'ask')
      .map((i) => ({
        part: g.part,
        screen: screenName(g),
        field: i.field,
        note: i.note ?? undefined,
      })),
  ),
  checksum,
  consumptionApplicable,
  disclaimer,
})

/** 転記に要ることだけの、画面1つ分。0円の欄はコーナーでも空欄のままでよいので出さない。 */
const screenOf = (g: FilingSheetGroup) => ({
  screen: screenName(g),
  guide: g.guide ?? undefined,
  items: g.items
    .filter((i) => i.kind !== 'input' || i.amount !== 0)
    .map(({ kind, field, value, note }) => ({
      kind,
      field,
      value: kind === 'ask' ? undefined : value,
      note: note ?? undefined,
    })),
})

export function registerFilingTools(server: McpServer, deps: ToolDeps): void {
  defineTool(
    server,
    deps,
    'get_filing_precheck',
    {
      title: '申告前チェック',
      description:
        '確定申告の前提（貸借の一致・青色申告特別控除の設定・消費税の事業区分・所得控除入力・' +
        '承認待ち仕訳）を点検し、不備（blocking）と注意（warning）に区分して返す。' +
        '不備が無くても「提出可能」を意味しない。',
      inputSchema: { ...yearArg, ...bookArg },
    },
    async (_args, call) => {
      const { precheck } = await call<{ precheck: FilingPrecheck | null }>('/api/filing/precheck')
      if (!precheck) {
        return problem('開いている会計年度がありません。', {
          code: 'no_open_year',
          nextActions: ['Kanean の画面で会計年度を作成してから、やり直す'],
          openInApp: 'home',
        })
      }
      const blocking = precheck.issues.filter((i) => i.level === 'blocking')
      return ok({
        data: precheck,
        counts: {
          blocking: blocking.length,
          warning: precheck.issues.length - blocking.length,
          pendingDrafts: precheck.draftCount,
        },
        nextActions:
          blocking.length > 0
            ? ['不備（blocking）を解消してから転記に進む（各 issue の screen が該当画面）']
            : ['kanean_get_filing_sheet で入力指示書の全体を見て、転記に進める'],
        openInApp: 'filing',
      })
    },
  )

  defineTool(
    server,
    deps,
    'get_filing_sheet',
    {
      title: '入力指示書',
      description:
        '確定申告書等作成コーナーに入れる値を、コーナーの実際の画面の順に返す。' +
        'part を省くと全体（画面の一覧・利用者に先に聞くこと askFirst・検算値 checksum）、' +
        'part を指定するとその画面ごとの値を返す。' +
        '項目は input（入力する）/ select（選ぶ）/ ask（帳簿に無いので利用者が答える）/ ' +
        'verify（コーナーが計算する欄。入力せず、同じ値かを確かめる）の4種。0円の欄は省いてある（空欄のまま）。',
      inputSchema: {
        part: z
          .enum(FILING_PARTS)
          .optional()
          .describe('statement=決算書 / income_tax=所得税 / consumption=消費税。この順に進める'),
        ...yearArg,
        ...bookArg,
      },
    },
    async ({ part }, call) => {
      const { sheet } = await call<{ sheet: FilingInstructionSheet | null }>(
        '/api/filing/instruction-sheet',
      )
      if (!sheet) {
        return problem('開いている会計年度がありません。', {
          code: 'no_open_year',
          nextActions: ['Kanean の画面で会計年度を作成してから、やり直す'],
          openInApp: 'home',
        })
      }
      if (!part) {
        const overview = overviewOf(sheet)
        return ok({
          data: overview,
          counts: { screens: sheet.groups.length, askFirst: overview.askFirst.length },
          nextActions: [
            'askFirst を利用者にまとめて聞いてから始める。マイナンバー・暗証番号・口座番号は聞かず、利用者に画面へ入れてもらう',
            `part を ${overview.parts.map((p) => p.part).join(' → ')} の順に指定して、画面ごとの値を取る`,
            '送信前に checksum と作成コーナーの計算結果の一致を利用者に提示する',
          ],
        })
      }
      const groups = sheet.groups.filter((g) => g.part === part)
      if (groups.length === 0) {
        return problem(`${FILING_PART_LABELS[part]}の申告書は、この帳簿では作れません。`, {
          code: 'part_not_applicable',
          nextActions: [
            '免税か、計算に対応していない課税方式です。Kanean の「消費税」の画面で理由を確かめる',
          ],
          openInApp: 'tax',
        })
      }
      return ok({
        data: {
          year: sheet.year,
          part,
          screens: groups.map(screenOf),
          checksum: part === 'statement' ? undefined : sheet.checksum,
        },
        counts: { screens: groups.length },
        nextActions: [
          '転記する数値・選択はこの指示書のみを源とする（計算・推測・補完で値を作らない）',
          'verify の欄が一致しないときは入力を止め、欄名と両方の値を利用者に報告する',
          'ログイン・マイナンバーカードの認証（QR 読み取り）・送信の操作は利用者が行う',
          'この part を終えたら、コーナーの［ここまでの入力内容を保存する］で保存してから次へ進む',
        ],
      })
    },
  )

  defineTool(
    server,
    deps,
    'record_filing',
    {
      title: '申告の完了記録',
      description:
        '申告の提出を記録し、受信通知・申告書控え等のファイルを控えとして添付する。' +
        '検算（checksum）の一致と利用者による送信の完了を確認してから呼ぶこと。' +
        '記録は事実の記録であり、提出の有効性を判定しない。記録の削除は Kanean の画面で行う。',
      inputSchema: {
        taxKind: z.enum(['income_tax', 'consumption']).describe('税目（所得税 / 消費税）'),
        method: z
          .enum(['corner_etax', 'paper', 'other'])
          .describe('提出方法。作成コーナーからの e-Tax 送信は corner_etax'),
        submittedOn: z.string().describe('提出日 YYYY-MM-DD'),
        receiptNumber: z.string().optional().describe('受付番号（受信通知に記載）'),
        memo: z.string().optional().describe('メモ'),
        attachmentPaths: z
          .array(z.string())
          .optional()
          .describe(
            '控えファイル（PDF 等）のローカルパス。受信通知・申告書控えのダウンロード先を指定する',
          ),
        ...yearArg,
        ...bookArg,
      },
      readOnly: false,
    },
    async (args, call) => {
      // 先にファイルを読めることを確かめる（記録だけ作って添付に失敗する中途半端を避ける）。
      const files: { name: string; contentType: string; bytes: Buffer }[] = []
      for (const p of args.attachmentPaths ?? []) {
        const contentType = CONTENT_TYPES[path.extname(p).toLowerCase()]
        if (!contentType) {
          return problem(`控えとして扱えない形式です: ${p}`, {
            code: 'unsupported_attachment',
            nextActions: ['PDF / JPEG / PNG / HEIC のファイルパスを指定してやり直す'],
          })
        }
        try {
          files.push({ name: path.basename(p), contentType, bytes: fs.readFileSync(p) })
        } catch {
          return problem(`控えファイルが読めません: ${p}`, {
            code: 'attachment_unreadable',
            nextActions: ['ダウンロード先のパスを確かめてやり直す（記録はまだ作られていない）'],
          })
        }
      }

      const { record } = await call<{ record: FilingRecord }>('/api/filing/records', {
        method: 'POST',
        body: {
          taxKind: args.taxKind,
          method: args.method,
          submittedOn: args.submittedOn,
          receiptNumber: args.receiptNumber,
          memo: args.memo,
        },
      })

      let attached = 0
      for (const f of files) {
        await call(`/api/filing/records/${record.id}/attachments${query({ fileName: f.name })}`, {
          method: 'POST',
          rawBody: { bytes: f.bytes, contentType: f.contentType },
        })
        attached++
      }

      return ok({
        data: { record },
        counts: { attached },
        nextActions: [
          '記録と控えは Kanean の確定申告画面から確認できる',
          ...(args.method === 'corner_etax' && args.taxKind === 'income_tax'
            ? [
                'e-Tax 送信を記録した。青色申告特別控除（65万円）の設定が実態と合っているか、画面の案内から確認する',
              ]
            : []),
        ],
        openInApp: 'filing',
      })
    },
  )
}
