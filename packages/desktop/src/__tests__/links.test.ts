import { describe, expect, it } from 'vitest'
import { linkTarget } from '../links.js'

describe('リンクの行き先（desktop-app spec「外部サイトへのリンク」）', () => {
  it('アプリ内配信はアプリの窓で開く', () => {
    expect(linkTarget('kanean://local/#journal')).toBe('app')
    expect(linkTarget('kanean://local/api/attachments/3/download?bookId=01J')).toBe('app')
  })

  it('国税庁のサイトは既定のブラウザで開く', () => {
    for (const url of [
      'https://www.keisan.nta.go.jp/',
      'https://www.invoice-kohyo.nta.go.jp/regno-search/detail?selRegNo=1',
      'https://nta.go.jp/',
    ]) {
      expect(linkTarget(url)).toBe('browser')
    }
  })

  it('それ以外は開かない', () => {
    for (const url of [
      'https://example.com/',
      'http://www.nta.go.jp/', // 暗号化されていない
      'https://nta.go.jp.example.com/',
      'https://fake-nta.go.jp/',
      'https://example.com/?u=https://www.nta.go.jp/',
      'kanean://evil/',
      'file:///etc/hosts',
      'javascript:alert(1)',
      '',
    ]) {
      expect(linkTarget(url), url).toBe('none')
    }
  })
})
