import { describe, expect, it } from 'vitest'
import { InvalidRepositoryPathError } from './errors.js'
import { parseRepositoryPath } from './repository-path.js'

describe('parseRepositoryPath', () => {
  it.each(['/', '/home/user/repo', '/home/user/日本語 repo', '/home/a+b#c&d%20', '/home/../etc'])(
    '絶対パス %s はそのまま返す',
    (input) => {
      expect(parseRepositoryPath(input)).toBe(input)
    },
  )

  it.each([
    ['空文字列', ''],
    ['相対パス', 'home/user/repo'],
    ['ドットで始まる相対パス', './repo'],
    ['NUL を含むパス', '/home/\0'],
    ['改行を含むパス', '/home/a\nb'],
    ['4097 文字のパス', `/${'a'.repeat(4096)}`],
  ])('%s は InvalidRepositoryPathError になる', (_label, input) => {
    expect(() => parseRepositoryPath(input)).toThrow(InvalidRepositoryPathError)
  })
})
