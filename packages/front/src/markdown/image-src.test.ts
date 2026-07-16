import { describe, expect, it } from 'vitest'
import { resolveImageSrc } from './image-src.js'

describe('resolveImageSrc — 相対パスの解決', () => {
  it('ファイル名のみの src を md ファイルのディレクトリ基準で解決する', () => {
    expect(resolveImageSrc('img.png', 'docs')).toBe('docs/img.png')
  })

  it('./ 始まりの src を md ファイルのディレクトリ基準で解決する', () => {
    expect(resolveImageSrc('./images/a.png', 'docs')).toBe('docs/images/a.png')
  })

  it('../ で親ディレクトリに遡って解決する', () => {
    expect(resolveImageSrc('../a.png', 'docs/sub')).toBe('docs/a.png')
  })

  it('../ でちょうどリポジトリルートに戻るパスを解決する', () => {
    expect(resolveImageSrc('../a.png', 'docs')).toBe('a.png')
  })

  it('md ファイルがルート直下の場合はファイル名のみで解決する', () => {
    expect(resolveImageSrc('a.png', '')).toBe('a.png')
  })

  it('/ 始まりの src をリポジトリルート基準で解決する', () => {
    expect(resolveImageSrc('/assets/a.png', 'docs')).toBe('assets/a.png')
  })

  it('. セグメントを除去して解決する', () => {
    expect(resolveImageSrc('./a/./b.png', '')).toBe('a/b.png')
  })

  it('連続するスラッシュを単一区切りとして解決する', () => {
    expect(resolveImageSrc('a//b.png', '')).toBe('a/b.png')
  })
})

describe('resolveImageSrc — 解決不能なパス', () => {
  it('リポジトリルートを超える ../ は null を返す', () => {
    expect(resolveImageSrc('../a.png', '')).toBe(null)
  })

  it('空文字は null を返す', () => {
    expect(resolveImageSrc('', 'docs')).toBe(null)
  })

  it('./ のみは null を返す', () => {
    expect(resolveImageSrc('./', 'docs')).toBe(null)
  })

  it('末尾スラッシュの src (ディレクトリ参照) は null を返す', () => {
    expect(resolveImageSrc('dir/', '')).toBe(null)
  })
})

describe('resolveImageSrc — 書き換え対象外の URL', () => {
  it('http URL は null を返す', () => {
    expect(resolveImageSrc('http://example.com/a.png', 'docs')).toBe(null)
  })

  it('https URL は null を返す', () => {
    expect(resolveImageSrc('https://example.com/a.png', 'docs')).toBe(null)
  })

  it('大文字スキーム HTTPS も null を返す', () => {
    expect(resolveImageSrc('HTTPS://example.com/a.png', 'docs')).toBe(null)
  })

  it('ftp など任意のスキーム付き URL は null を返す', () => {
    expect(resolveImageSrc('ftp://example.com/a.png', 'docs')).toBe(null)
  })

  it('data URI は null を返す', () => {
    expect(resolveImageSrc('data:image/png;base64,AAAA', 'docs')).toBe(null)
  })

  it('プロトコル相対 URL (// 始まり) は null を返す', () => {
    expect(resolveImageSrc('//example.com/a.png', 'docs')).toBe(null)
  })

  it('フラグメントのみ (# 始まり) は null を返す', () => {
    expect(resolveImageSrc('#section', 'docs')).toBe(null)
  })
})

describe('resolveImageSrc — エンコードとクエリの扱い', () => {
  it('percent エンコードされた src をデコードして解決する', () => {
    expect(resolveImageSrc('my%20image.png', 'docs')).toBe('docs/my image.png')
  })

  it('不正な percent エンコードは null を返す', () => {
    expect(resolveImageSrc('%E0%A4%A', 'docs')).toBe(null)
  })

  it('クエリ文字列を破棄して解決する', () => {
    expect(resolveImageSrc('a.png?x=1', 'docs')).toBe('docs/a.png')
  })

  it('フラグメントを破棄して解決する', () => {
    expect(resolveImageSrc('a.png#frag', 'docs')).toBe('docs/a.png')
  })

  it('エンコードされた %23 はフラグメントではなくファイル名の一部として解決する', () => {
    expect(resolveImageSrc('a%23b.png', 'docs')).toBe('docs/a#b.png')
  })
})
