import { describe, expect, it } from 'vitest'
import type { MarkdownRenderContext } from './render.js'
import { renderMarkdown } from './render.js'

function extractImgSrcs(html: string): string[] {
  const container = document.createElement('div')
  container.innerHTML = html
  return Array.from(container.querySelectorAll('img')).map((img) => img.getAttribute('src') ?? '')
}

const context: MarkdownRenderContext = {
  repo: null,
  mdPath: 'docs/README.md',
  rev: 'HEAD',
  wt: null,
}

describe('renderMarkdown — 画像 src の書き換え', () => {
  it('相対パスの画像を /api/blob/raw への URL に書き換える', async () => {
    const html = await renderMarkdown('![alt](./img/a.png)', 'test', context)
    expect(extractImgSrcs(html)).toEqual(['/api/blob/raw?path=docs%2Fimg%2Fa.png&rev=HEAD'])
  })

  it('Markdown 中の生 HTML の img も書き換える', async () => {
    const html = await renderMarkdown(
      'before\n\n<img src="a.png" alt="x">\n\nafter',
      'test',
      context,
    )
    expect(extractImgSrcs(html)).toEqual(['/api/blob/raw?path=docs%2Fa.png&rev=HEAD'])
  })

  it('外部 URL の画像は書き換えない', async () => {
    const html = await renderMarkdown('![alt](https://example.com/a.png)', 'test', context)
    expect(extractImgSrcs(html)).toEqual(['https://example.com/a.png'])
  })

  it('リポジトリルートを超える ../ の画像は書き換えない', async () => {
    const html = await renderMarkdown('![alt](../../a.png)', 'test', context)
    expect(extractImgSrcs(html)).toEqual(['../../a.png'])
  })

  it('コンテキスト未指定の場合は src を書き換えない', async () => {
    const html = await renderMarkdown('![alt](./img/a.png)', 'test')
    expect(extractImgSrcs(html)).toEqual(['./img/a.png'])
  })

  it('wt をクエリに付与して書き換える', async () => {
    const wtContext: MarkdownRenderContext = {
      repo: null,
      mdPath: 'README.md',
      rev: null,
      wt: 'feature-x',
    }
    const html = await renderMarkdown('![alt](a.png)', 'test', wtContext)
    expect(extractImgSrcs(html)).toEqual(['/api/blob/raw?path=a.png&wt=feature-x'])
  })

  it('スペースを含むファイル名の画像を二重エンコードせず書き換える', async () => {
    const html = await renderMarkdown('![alt](<my image.png>)', 'test', {
      repo: null,
      mdPath: 'README.md',
      rev: 'HEAD',
      wt: null,
    })
    expect(extractImgSrcs(html)).toEqual(['/api/blob/raw?path=my+image.png&rev=HEAD'])
  })

  it('コンテキスト付きレンダリングの後のコンテキスト無しレンダリングでは書き換えが発生しない', async () => {
    await renderMarkdown('![alt](a.png)', 'test-1', context)
    const html = await renderMarkdown('![alt](a.png)', 'test-2')
    expect(extractImgSrcs(html)).toEqual(['a.png'])
  })
})

describe('renderMarkdown — 既存動作の維持', () => {
  it('コードブロックはコンテキスト付きでも pre/code として描画される', async () => {
    const html = await renderMarkdown('```js\nconst a = 1\n```', 'test', context)
    expect(html).toContain('<pre><code class="language-js">')
  })

  it('見出しと段落はコンテキスト無しと同一の HTML になる', async () => {
    const source = '# title\n\nbody text'
    const withContext = await renderMarkdown(source, 'test', context)
    const withoutContext = await renderMarkdown(source, 'test')
    expect(withContext).toBe(withoutContext)
  })
})
