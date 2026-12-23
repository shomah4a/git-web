import { describe, expect, it } from 'vitest'
import { resolveStateDir } from './state-dir.js'

describe('resolveStateDir', () => {
  it('XDG_STATE_HOME が相対パスなら無視して home 配下を返す', () => {
    expect(resolveStateDir({ XDG_STATE_HOME: 'state' }, 'linux', '/home/user')).toBe(
      '/home/user/.local/state/git-web',
    )
  })

  it('XDG_STATE_HOME が定義されていればそちらを使う', () => {
    const dir = resolveStateDir({ XDG_STATE_HOME: '/custom/state' }, 'linux', '/home/user')
    expect(dir).toBe('/custom/state/git-web')
  })

  it('XDG_STATE_HOME が空文字列なら fallback を使う', () => {
    const dir = resolveStateDir({ XDG_STATE_HOME: '' }, 'linux', '/home/user')
    expect(dir).toBe('/home/user/.local/state/git-web')
  })

  it('Windows かつ LOCALAPPDATA があればそちらを使う', () => {
    const dir = resolveStateDir(
      { LOCALAPPDATA: 'C:\\Users\\u\\AppData\\Local' },
      'win32',
      'C:\\Users\\u',
    )
    expect(dir).toContain('git-web')
    expect(dir).toContain('Local')
  })

  it('XDG 未設定かつ非 Windows なら ~/.local/state/git-web', () => {
    const dir = resolveStateDir({}, 'darwin', '/Users/u')
    expect(dir).toBe('/Users/u/.local/state/git-web')
  })
})
