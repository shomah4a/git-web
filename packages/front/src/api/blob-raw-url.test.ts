import { describe, expect, it } from 'vitest'
import { buildBlobRawUrl } from './blob-raw-url.js'

describe('buildBlobRawUrl', () => {
  it('path と rev をクエリに付与する', () => {
    expect(buildBlobRawUrl('icon.svg', { repo: null, rev: 'HEAD', wt: null })).toBe(
      '/api/blob/raw?path=icon.svg&rev=HEAD',
    )
  })

  it('スラッシュを含む path を URL エンコードする', () => {
    expect(buildBlobRawUrl('docs/img/a.png', { repo: null, rev: 'main', wt: null })).toBe(
      '/api/blob/raw?path=docs%2Fimg%2Fa.png&rev=main',
    )
  })

  it('rev が null の場合 rev キーを付けない', () => {
    expect(buildBlobRawUrl('a.png', { repo: null, rev: null, wt: null })).toBe(
      '/api/blob/raw?path=a.png',
    )
  })

  it('rev が空文字の場合 rev キーを付けない', () => {
    expect(buildBlobRawUrl('a.png', { repo: null, rev: '', wt: null })).toBe(
      '/api/blob/raw?path=a.png',
    )
  })

  it('wt をクエリに付与する', () => {
    expect(buildBlobRawUrl('a.png', { repo: null, rev: null, wt: 'feature-x' })).toBe(
      '/api/blob/raw?path=a.png&wt=feature-x',
    )
  })

  it('wt が空文字の場合 wt キーを付けない', () => {
    expect(buildBlobRawUrl('a.png', { repo: null, rev: null, wt: '' })).toBe(
      '/api/blob/raw?path=a.png',
    )
  })

  it('rev と wt の両方をクエリに付与する', () => {
    expect(buildBlobRawUrl('a.png', { repo: null, rev: 'HEAD', wt: 'feature-x' })).toBe(
      '/api/blob/raw?path=a.png&rev=HEAD&wt=feature-x',
    )
  })
})
