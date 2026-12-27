import { useState } from 'react'
import type { BundleStatus } from '@kanean/shared'
import { api, apiFetch, type ClassificationPolicy } from '../../api.js'
import { useQuery } from '../../lib/query.js'
import { Icon } from '../../ui/Icon.js'
import { Callout, Loaded, Panel } from '../../ui/layout.js'
import { ask, attempt, toast } from '../../ui/overlay.js'
import { SavedCheck, SavedField } from '../../ui/SavedField.js'
import { Section, SettingRow } from './layout.js'

/** AI クライアントとのつなぎ方と、科目を選ぶときの方針。 */
export function AiSection() {
  const bundle = useQuery('mcpBundle', null, loadBundle, true)
  const policy = useQuery(null, null, api.classificationPolicy, true)
  const settings = useQuery('businessSettings', null, api.businessSettings, true)
  return (
    <Section
      title="AI との連携"
      lead="Claude Desktop から、この帳簿の数字について尋ねたり、確認待ちの仕訳の科目を考えてもらったりできます。"
    >
      <Panel title="できること・できないこと">
        <dl className="kv">
          <dt>できること</dt>
          <dd>
            「7月末の売掛金は？」のような質問に、帳簿の数字で答える。取り込んだ明細の科目を考える。確定申告書等作成コーナーに入れる値を画面ごとに読み、入力を手伝う。
          </dd>
          <dt>できないこと</dt>
          <dd>
            仕訳を確定する。勘定科目や開始残高を変える。これらは今までどおり、アプリの画面で自分で行います。
          </dd>
          <dt>通信</dt>
          <dd>このパソコンの中だけで行い、アプリを終了すると止まります。</dd>
        </dl>
      </Panel>
      <Loaded query={bundle}>{(status) => <Bundle status={status} />}</Loaded>
      <Loaded query={policy}>{(p) => <Policy policy={p} />}</Loaded>
      <Loaded query={settings}>
        {(s) => (
          <Panel>
            <SettingRow
              title="注文の画面を、領収書の代わりに残す"
              note="Claude Code のスキルで Amazon や楽天市場の注文を取り込むとき、注文ごとの画面をファイルに保存します。保存しないほうが早く終わります。"
            >
              <label className="check">
                <SavedCheck
                  checked={s.evidenceCapture}
                  onSave={(evidenceCapture) =>
                    attempt(() => api.updateBusinessSettings({ evidenceCapture }))
                  }
                />
                保存する
              </label>
            </SettingRow>
          </Panel>
        )}
      </Loaded>
    </Section>
  )
}

/** 連携ファイル。書き出せるのはアプリだけで、ブラウザで開いているときは null。 */
async function loadBundle(): Promise<BundleStatus | null> {
  const res = await apiFetch('/api/desktop/mcp-bundle')
  const status = res.ok ? ((await res.json()) as BundleStatus) : null
  return status?.available ? status : null
}

function Bundle({ status }: { status: BundleStatus | null }) {
  const [path, setPath] = useState('')
  const [busy, setBusy] = useState(false)
  const write = async () => {
    setBusy(true)
    await attempt(async () => {
      const res = await apiFetch('/api/desktop/mcp-bundle/export', { method: 'POST' })
      const body = (await res.json()) as { path?: string; error?: string }
      if (!res.ok || !body.path) throw new Error(body.error ?? '書き出せませんでした')
      setPath(body.path)
    })
    setBusy(false)
  }
  if (!status)
    return (
      <Callout>
        連携の設定は、Kanean アプリから行ってください。ブラウザからは連携ファイルを書き出せません。
      </Callout>
    )
  return (
    <Panel
      title="つなぎ方"
      actions={
        <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void write()}>
          <Icon name="download" size={14} />
          連携ファイルを書き出す
        </button>
      }
    >
      <ol className="numbered">
        {status.steps.map((step) => (
          <li key={step}>{step}</li>
        ))}
      </ol>
      {path && (
        <Callout kind="ok">
          <span className="break">{path}</span> に書き出しました。
        </Callout>
      )}
    </Panel>
  )
}

function Policy({ policy }: { policy: ClassificationPolicy }) {
  const reset = async () => {
    const { ok } = await ask({
      title: '最初の方針に戻しますか？',
      body: '書き足した内容は消えます。',
      okLabel: '戻す',
      danger: true,
    })
    if (ok && (await attempt(() => api.resetClassificationPolicy())))
      toast('最初の方針に戻しました')
  }
  return (
    <Panel
      title="科目を選ぶときの方針"
      note={policy.origin === 'override' ? '書き足した内容を使っています' : '最初の内容のままです'}
      actions={
        policy.origin === 'override' && (
          <button type="button" className="btn-link small" onClick={() => void reset()}>
            最初の方針に戻す
          </button>
        )
      }
    >
      <SavedField
        label="方針"
        rows={16}
        value={policy.text}
        hint="AI に仕訳を頼むと、この文章と過去に確定した仕訳を渡します。「○○株式会社への支払いは外注工賃」のように具体的に書くほど、よく当たります。ここに何を書いても、期間や二重計上の確認は変わりません。"
        onSave={async (text) => (await api.saveClassificationPolicy(text)).text}
      />
    </Panel>
  )
}
