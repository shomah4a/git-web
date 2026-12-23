import { describe, expect, it } from 'vitest'
import { buildApiUrl } from './api/build-api-url.js'
import { readRepositoryTarget, withRepository } from './repository-target.js'

const SPECIAL_PATH = '/home/u/日本語 a+b#c&d%20'

describe('readRepositoryTarget', () => {
  it.each([
    [{}, null],
    [{ repo: '' }, null],
    [{ repo: null }, null],
    [{ repo: '/a' }, '/a'],
    [{ repo: ['/a', '/b'] }, '/a'],
  ])('クエリ %j の repo は %s になる', (query, expected) => {
    expect(readRepositoryTarget(query)).toEqual({ repo: expected })
  })
})

describe('withRepository', () => {
  it('repo があれば既存のクエリに加える', () => {
    expect(withRepository({ repo: '/a' }, { rev: 'HEAD' })).toEqual({ rev: 'HEAD', repo: '/a' })
  })

  it('repo が null ならクエリに repo キーを付けない', () => {
    expect(withRepository({ repo: null }, { rev: 'HEAD' })).toEqual({ rev: 'HEAD' })
  })
})

describe('buildApiUrl', () => {
  it('記号と日本語を含む repo は URL から同じ値に復元できる', () => {
    const url = new URL(buildApiUrl({ repo: SPECIAL_PATH }, '/api/repo'), 'http://localhost')
    expect(url.pathname).toBe('/api/repo')
    expect(url.searchParams.get('repo')).toBe(SPECIAL_PATH)
    expect(url.hash).toBe('')
  })

  it('値が null と undefined のパラメータは付けず空文字は付ける', () => {
    expect(buildApiUrl({ repo: null }, '/api/x', { a: null, b: undefined, c: '' })).toBe(
      '/api/x?c=',
    )
  })

  it('パラメータがなければパスだけを返す', () => {
    expect(buildApiUrl({ repo: null }, '/api/repo')).toBe('/api/repo')
  })
})
