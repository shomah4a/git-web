/**
 * 全画面で `repo` クエリが引き継がれることの統合テスト (ADR 0063)。
 *
 * 実際のルート定義で App をマウントし、画面内のリンク、操作後の URL、
 * 発行された API リクエストのすべてが閲覧対象リポジトリを指すことを確認する。
 */

import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Router } from 'vue-router'
import { createMemoryHistory, createRouter } from 'vue-router'
import App from './App.vue'
import { routes } from './router.js'

const REPO = '/home/u/日本語 a+b#c&d'
const OTHER_REPO = '/home/u/other'
const SHA = 'a'.repeat(40)

const LAST_COMMIT = { hash: SHA, date: 1_700_000_000, subject: 'initial' }
const FILE_ENTRY = { name: 'README.md', path: 'README.md', type: 'blob', mode: '100644', size: 3 }
const DIR_ENTRY = { name: 'src', path: 'src', type: 'tree', mode: '040000', size: null }
const SUMMARY = {
  path: 'README.md',
  oldPath: null,
  status: 'modified',
  additions: 1,
  deletions: 0,
  binary: false,
}

const RESPONSES: Readonly<Record<string, unknown>> = {
  '/api/repo': { name: 'r', cwd: '/r', head: { commitHash: 'aaaaaaa', branch: 'main' } },
  '/api/worktrees': {
    items: [
      {
        name: 'r',
        path: '/r',
        headHash: SHA,
        branch: 'main',
        isDetached: false,
        isDefault: true,
        isMain: true,
      },
    ],
  },
  '/api/worktree': {
    entries: [
      { ...FILE_ENTRY, status: 'modified' },
      { ...DIR_ENTRY, status: null },
    ],
  },
  '/api/tree': {
    entries: [
      { ...FILE_ENTRY, status: null },
      { ...DIR_ENTRY, status: null },
    ],
  },
  '/api/tree-commits': { entries: [{ name: 'README.md', lastCommit: LAST_COMMIT }] },
  '/api/blob': {
    path: 'README.md',
    rev: null,
    content: '# 見出し\n\n![x](./a.png)',
    language: null,
    binary: false,
  },
  '/api/refs': { defaultBranch: 'main', branches: ['main'], tags: [] },
  '/api/commits': {
    commits: [
      {
        hash: SHA,
        parentHashes: [],
        parentCount: 0,
        authorName: 'a',
        authorEmail: 'a@example.com',
        date: 1_700_000_000,
        subject: 'initial',
        body: '',
        stats: { filesChanged: 1, insertions: 1, deletions: 0 },
      },
    ],
    hasMore: false,
  },
  '/api/diff/files': { files: [SUMMARY] },
  '/api/diff/file': { ...SUMMARY, language: null, hunks: [] },
  '/api/reviews': { sha: SHA, comments: [] },
  '/api/reviews/commits': { shas: [] },
}

let requested: URL[] = []
let respond: (url: URL) => Promise<Response> = respondFixture

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200 })
}

function respondFixture(url: URL): Promise<Response> {
  const body = RESPONSES[url.pathname]
  return Promise.resolve(
    body === undefined ? new Response('{}', { status: 500 }) : jsonResponse(body),
  )
}

function toUrl(input: RequestInfo | URL): URL {
  if (input instanceof URL) return input
  return new URL(typeof input === 'string' ? input : input.url, 'http://localhost')
}

/**
 * 本番 (main.ts) と同じく、マウント後に最初の遷移が始まる順序で起動する。
 * 先に遷移を済ませると、画面がヘッダ内の Teleport 先より先に描画されてしまう。
 */
async function mountAt(path: string, query: Record<string, string>) {
  const history = createMemoryHistory()
  history.push(`${path}?${new URLSearchParams(query).toString()}`)
  const router = createRouter({ history, routes: [...routes] })
  const wrapper = mount(App, { attachTo: document.body, global: { plugins: [router] } })
  await settle()
  return { router, wrapper }
}

/** 遅延読み込みの画面と、連鎖する API 呼び出しが落ち着くまで待つ */
async function settle(): Promise<void> {
  await vi.dynamicImportSettled()
  await flushPromises()
  await flushPromises()
}

function requestedRepos(): ReadonlyArray<string | null> {
  return [...new Set(requested.map((url) => url.searchParams.get('repo')))]
}

function linkedRepos(): ReadonlyArray<string | null> {
  const anchors = [...document.querySelectorAll('a[href^="/"]')]
  return [
    ...new Set(anchors.map((a) => toUrl(a.getAttribute('href') ?? '').searchParams.get('repo'))),
  ]
}

function currentRepo(router: Router): unknown {
  return router.currentRoute.value.query.repo
}

beforeEach(() => {
  requested = []
  respond = respondFixture
  vi.stubGlobal('fetch', (input: RequestInfo | URL) => {
    const url = toUrl(input)
    requested.push(url)
    return respond(url)
  })
})

afterEach(() => {
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

const SCREENS: ReadonlyArray<
  readonly [name: string, path: string, query: Record<string, string>, api: string]
> = [
  ['worktree', '/', {}, '/api/tree-commits'],
  ['revision-tree', '/tree', { rev: 'HEAD' }, '/api/blob'],
  ['blob', '/blob', { rev: 'HEAD', path: 'README.md' }, '/api/blob'],
  ['worktree-blob', '/wt/blob', { path: 'README.md' }, '/api/blob'],
  ['commits', '/commits', {}, '/api/commits'],
  ['graph', '/graph', {}, '/api/commits'],
  ['diff', '/diff', { from: 'main', to: 'HEAD' }, '/api/reviews/commits'],
]

describe('画面ごとの repo の引き継ぎ', () => {
  it('検証対象はルート定義の全画面を含む', () => {
    expect(SCREENS.map(([name]) => name).sort()).toEqual(routes.map((r) => r.name).sort())
  })

  it.each(SCREENS)(
    '%s 画面の全リンクと全 API 呼び出しは URL の repo を含む',
    async (_name, path, query, api) => {
      const { wrapper } = await mountAt(path, { ...query, repo: REPO })

      expect(requested.map((url) => url.pathname)).toContain(api)
      expect(requestedRepos()).toEqual([REPO])
      expect(linkedRepos()).toEqual([REPO])
      wrapper.unmount()
    },
  )

  it.each(SCREENS)(
    '%s 画面を repo なしで開くと API を呼ばず git web の実行を案内する',
    async (_name, path, query) => {
      const { wrapper } = await mountAt(path, query)

      expect(requested).toEqual([])
      expect(wrapper.find('.repository-missing').text()).toContain('git web')
      expect(wrapper.find('.view-tabs').exists()).toBe(false)
      wrapper.unmount()
    },
  )

  it('Markdown 内の相対画像は repo を含む URL に書き換える', async () => {
    const { wrapper } = await mountAt('/blob', { rev: 'HEAD', path: 'README.md', repo: REPO })

    const src = document.querySelector('img')?.getAttribute('src') ?? ''
    expect(toUrl(src).pathname).toBe('/api/blob/raw')
    expect(toUrl(src).searchParams.get('repo')).toBe(REPO)
    wrapper.unmount()
  })
})

describe('画面操作での repo の引き継ぎ', () => {
  it.each([
    ['worktree', '/', {}],
    ['revision-tree', '/tree', { rev: 'HEAD' }],
  ])('%s 画面でディレクトリとファイルを開いても repo を保つ', async (_name, path, query) => {
    for (const [entry, expected] of [
      ['src', path],
      ['README.md', path === '/' ? '/wt/blob' : '/blob'],
    ] as const) {
      const { router, wrapper } = await mountAt(path, { ...query, repo: REPO })
      const cell = [...document.querySelectorAll<HTMLElement>('td *')].find(
        (el) => el.children.length === 0 && el.textContent.trim().replace(/\/$/, '') === entry,
      )
      if (cell === undefined) throw new Error(`entry not found: ${entry}`)
      cell.click()
      await settle()

      expect(router.currentRoute.value.path).toBe(expected)
      expect(router.currentRoute.value.query.path).toBe(entry)
      expect(currentRepo(router)).toBe(REPO)
      wrapper.unmount()
    }
  })

  it.each([
    ['blob', '/blob', { rev: 'HEAD', path: 'src/a.ts' }, '/tree'],
    ['worktree-blob', '/wt/blob', { path: 'src/a.ts' }, '/'],
  ])(
    '%s 画面のパンくずから上位ディレクトリに戻っても repo を保つ',
    async (_name, path, query, expected) => {
      const { router, wrapper } = await mountAt(path, { ...query, repo: REPO })
      const crumb = [...document.querySelectorAll<HTMLElement>('button, a')].find(
        (el) => el.textContent.trim() === 'src',
      )
      if (crumb === undefined) throw new Error('breadcrumb not found')
      crumb.click()
      await settle()

      expect(router.currentRoute.value.path).toBe(expected)
      expect(currentRepo(router)).toBe(REPO)
      wrapper.unmount()
    },
  )

  it.each([
    ['commits', '/commits'],
    ['graph', '/graph'],
    ['revision-tree', '/tree'],
    ['diff', '/diff'],
  ])('%s 画面でリビジョンを変更しても repo を保つ', async (_name, path) => {
    const { router, wrapper } = await mountAt(path, { repo: REPO })
    const input = document.querySelector<HTMLInputElement>('input')
    if (input === null) throw new Error('revision input not found')
    input.value = 'v1'
    input.dispatchEvent(new Event('input'))
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }))
    await settle()

    expect(Object.values(router.currentRoute.value.query)).toContain('v1')
    expect(currentRepo(router)).toBe(REPO)
    expect(requestedRepos()).toEqual([REPO])
    wrapper.unmount()
  })

  it('graph 画面でコミットを選択すると表示される diff と tree のリンクは repo を含む', async () => {
    const { wrapper } = await mountAt('/graph', { repo: REPO })
    await wrapper.find('.graph-node').trigger('click')

    const links = wrapper.findAll('a.link-btn').map((a) => toUrl(a.attributes('href') ?? ''))
    expect(links.map((url) => url.pathname)).toEqual(['/diff', '/tree'])
    expect(links.map((url) => url.searchParams.get('repo'))).toEqual([REPO, REPO])
    wrapper.unmount()
  })

  it('ヘッダなし表示に切り替えても repo を保つ', async () => {
    const { router, wrapper } = await mountAt('/blob', {
      rev: 'HEAD',
      path: 'README.md',
      repo: REPO,
    })
    const toggle = document.querySelector<HTMLElement>('button[title="印刷用表示"]')
    if (toggle === null) throw new Error('chromeless toggle not found')
    toggle.click()
    await settle()

    expect(router.currentRoute.value.query.chromeless).toBe('1')
    expect(currentRepo(router)).toBe(REPO)
    wrapper.unmount()
  })

  it('Markdown のアウトラインから見出しに移動しても repo を保つ', async () => {
    const { router, wrapper } = await mountAt('/blob', {
      rev: 'HEAD',
      path: 'README.md',
      repo: REPO,
    })
    // jsdom は scrollIntoView を実装していない
    Element.prototype.scrollIntoView = () => undefined
    await wrapper.find('.outline-link').trigger('click')
    await settle()

    expect(router.currentRoute.value.hash).not.toBe('')
    expect(currentRepo(router)).toBe(REPO)
    wrapper.unmount()
  })
})

describe('閲覧中のリポジトリの切り替え', () => {
  it('同じ画面のまま repo が変わると画面とヘッダを新しいリポジトリで読み直す', async () => {
    const { router, wrapper } = await mountAt('/', { repo: REPO })
    requested = []

    await router.push({ path: '/', query: { repo: OTHER_REPO } })
    await settle()

    const paths = requested.map((url) => url.pathname)
    expect(paths).toContain('/api/repo')
    expect(paths).toContain('/api/worktree')
    expect(requestedRepos()).toEqual([OTHER_REPO])
    expect(linkedRepos()).toEqual([OTHER_REPO])
    wrapper.unmount()
  })

  it('切り替え前のリポジトリの応答が後から届いてもヘッダは新しいリポジトリのままになる', async () => {
    const releases: (() => void)[] = []
    respond = async (url) => {
      const cwd = url.searchParams.get('repo')
      if (url.pathname === '/api/worktrees') return jsonResponse({ items: [] })
      if (url.pathname !== '/api/repo') return respondFixture(url)
      if (cwd === REPO) await new Promise<void>((resolve) => releases.push(resolve))
      return jsonResponse({ name: 'r', cwd, head: { commitHash: 'aaaaaaa', branch: 'main' } })
    }
    const { router, wrapper } = await mountAt('/', { repo: REPO })
    await router.push({ path: '/', query: { repo: OTHER_REPO } })
    await settle()
    expect(wrapper.find('.repo-info').text()).toContain(OTHER_REPO)

    expect(releases).toHaveLength(1)
    releases.forEach((release) => {
      release()
    })
    await settle()
    expect(wrapper.find('.repo-info').text()).toContain(OTHER_REPO)
    wrapper.unmount()
  })
})
