/**
 * リポジトリに紐づく全 API ルートの end-to-end 統合テスト。
 *
 * 本物の git リポジトリに対して main.start() でサーバーを起動し、
 * ルート配線と DI がリポジトリの内容を返すことを確認する。
 * /api/blob の分岐は blob-integration.test.ts が担う。
 */

import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { promisify } from 'node:util'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { start, type StartedServer } from './main.js'

const execFileAsync = promisify(execFile)

const COMMIT_DATE = '2026-01-02T03:04:05Z'
const LINKED_BRANCH = 'feature'

let baseDir: string
let mainDir: string
let linkedDir: string
let headHash: string
let server: StartedServer | undefined

async function runGit(cwd: string, args: ReadonlyArray<string>): Promise<string> {
  const { stdout } = await execFileAsync('git', [...args], {
    cwd,
    env: {
      ...process.env,
      // 実行者の git 設定 (safe.bareRepository など) に結果を左右させない
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_AUTHOR_NAME: 'test',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_AUTHOR_DATE: COMMIT_DATE,
      GIT_COMMITTER_NAME: 'test',
      GIT_COMMITTER_EMAIL: 'test@example.com',
      GIT_COMMITTER_DATE: COMMIT_DATE,
      LC_ALL: 'C',
      LANG: 'C',
    },
  })
  return stdout.trim()
}

function serverUrl(): string {
  if (server === undefined) {
    throw new Error('server is not started')
  }
  return server.url
}

function withRepo(pathAndQuery: string, repositoryPath: string): string {
  const separator = pathAndQuery.includes('?') ? '&' : '?'
  return `${pathAndQuery}${separator}${new URLSearchParams({ repo: repositoryPath }).toString()}`
}

async function getStatus(pathAndQuery: string): Promise<number> {
  const res = await fetch(`${serverUrl()}${pathAndQuery}`)
  await res.arrayBuffer()
  return res.status
}

async function getJson(pathAndQuery: string): Promise<unknown> {
  const res = await fetch(`${serverUrl()}${pathAndQuery}`)
  expect(res.status).toBe(200)
  return res.json()
}

function postJson(path: string, payload: unknown): Promise<Response> {
  return fetch(`${serverUrl()}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: serverUrl() },
    body: JSON.stringify(payload),
  })
}

function readStringField(value: unknown, key: string): string {
  if (typeof value !== 'object' || value === null) {
    throw new Error('response body is not an object')
  }
  const field: unknown = Object.entries(value).find(([name]) => name === key)?.[1]
  if (typeof field !== 'string') {
    throw new Error(`response body has no string field: ${key}`)
  }
  return field
}

beforeAll(async () => {
  baseDir = await realpath(await mkdtemp(join(tmpdir(), 'git-web-routes-integ-')))
  mainDir = join(baseDir, 'main-repo')
  linkedDir = join(baseDir, 'linked-repo')

  await mkdir(join(mainDir, 'src'), { recursive: true })
  await runGit(mainDir, ['init', '-q', '-b', 'main'])
  await writeFile(join(mainDir, 'a.txt'), 'before\n')
  await writeFile(join(mainDir, 'src', 'inner.ts'), 'export const x = 1\n')
  await writeFile(join(mainDir, 'icon.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>\n')
  await runGit(mainDir, ['add', 'a.txt', 'src/inner.ts', 'icon.svg'])
  await runGit(mainDir, ['commit', '-q', '-m', 'initial'])
  await runGit(mainDir, ['tag', 'v1'])
  await runGit(mainDir, ['worktree', 'add', '-q', '-b', LINKED_BRANCH, linkedDir])
  headHash = await runGit(mainDir, ['rev-parse', 'HEAD'])

  // メインとリンク worktree で作業ツリーの内容を変え、参照先を区別できるようにする
  await writeFile(join(mainDir, 'a.txt'), 'changed in main\n')
  await writeFile(join(linkedDir, 'a.txt'), 'changed in linked\n')

  server = await start({ instanceId: 'test', onShutdown: () => undefined })
})

afterAll(async () => {
  // beforeAll が途中で失敗した場合は起動していない
  await server?.close()
  await rm(baseDir, { recursive: true, force: true })
})

describe('メイン worktree を対象とする読み取り API', () => {
  it('/api/repo はリポジトリ名とルートパスと HEAD のブランチを返す', async () => {
    expect(await getJson(withRepo('/api/repo', mainDir))).toMatchObject({
      name: 'main-repo',
      cwd: mainDir,
      head: { branch: 'main' },
    })
  })

  it('/api/refs はブランチとタグの一覧を返す', async () => {
    const body = await getJson(withRepo('/api/refs', mainDir))
    expect(body).toMatchObject({ tags: ['v1'] })
    expect(body).toHaveProperty('branches', expect.arrayContaining(['main', LINKED_BRANCH]))
  })

  it('/api/diff/files は HEAD から作業ツリーへの変更ファイルを返す', async () => {
    const body = await getJson(withRepo('/api/diff/files', mainDir))
    expect(body).toHaveProperty('files', [
      expect.objectContaining({ path: 'a.txt', status: 'modified', additions: 1, deletions: 1 }),
    ])
  })

  it('/api/diff/file は変更前後の行を返す', async () => {
    const body = JSON.stringify(await getJson(withRepo('/api/diff/file?path=a.txt', mainDir)))
    expect(body).toContain('"content":"before"')
    expect(body).toContain('"content":"changed in main"')
  })

  it('/api/tree は指定リビジョンのルート直下のエントリを返す', async () => {
    const body = await getJson(withRepo('/api/tree?rev=HEAD', mainDir))
    expect(body).toHaveProperty(
      'entries',
      expect.arrayContaining([
        expect.objectContaining({ path: 'src', type: 'tree' }),
        expect.objectContaining({ path: 'a.txt', type: 'blob' }),
      ]),
    )
  })

  it('/api/tree-commits はエントリごとの最終コミットを返す', async () => {
    const body = await getJson(withRepo('/api/tree-commits?rev=HEAD&path=src', mainDir))
    expect(body).toMatchObject({
      entries: [{ name: 'inner.ts', lastCommit: { hash: headHash, subject: 'initial' } }],
    })
  })

  it('/api/commits は HEAD から辿れるコミットを返す', async () => {
    expect(await getJson(withRepo('/api/commits', mainDir))).toMatchObject({
      commits: [{ hash: headHash, subject: 'initial', stats: { filesChanged: 3 } }],
      hasMore: false,
    })
  })

  it('/api/blob/raw は SVG を画像の content-type で返す', async () => {
    const res = await fetch(
      `${serverUrl()}${withRepo('/api/blob/raw?path=icon.svg&rev=HEAD', mainDir)}`,
    )
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toContain('image/svg+xml')
    expect(await res.text()).toContain('<svg')
  })

  it('/api/worktree は作業ツリーで変更されたファイルの状態を返す', async () => {
    const body = await getJson(withRepo('/api/worktree', mainDir))
    expect(body).toHaveProperty(
      'entries',
      expect.arrayContaining([expect.objectContaining({ path: 'a.txt', status: 'modified' })]),
    )
  })

  it('/api/worktrees は指定した worktree だけを default とする', async () => {
    const body = await getJson(withRepo('/api/worktrees', mainDir))
    expect(body).toHaveProperty('items', [
      expect.objectContaining({ path: mainDir, isDefault: true, isMain: true, headHash }),
      expect.objectContaining({ path: linkedDir, isDefault: false, isMain: false, headHash }),
    ])
  })

  it('/api/blob は wt で指定した worktree の内容を返す', async () => {
    const wt = encodeURIComponent(basename(linkedDir))
    expect(await getJson(withRepo(`/api/blob?path=a.txt&wt=${wt}`, mainDir))).toMatchObject({
      content: 'changed in linked\n',
    })
  })
})

describe('リンク worktree を対象とする読み取り API', () => {
  it('/api/repo はリンク worktree のルートパスとブランチを返す', async () => {
    expect(await getJson(withRepo('/api/repo', linkedDir))).toMatchObject({
      name: 'linked-repo',
      cwd: linkedDir,
      head: { branch: LINKED_BRANCH },
    })
  })

  it('/api/worktrees はリンク worktree を default とする', async () => {
    const body = await getJson(withRepo('/api/worktrees', linkedDir))
    expect(body).toHaveProperty('items', [
      expect.objectContaining({ path: mainDir, isDefault: false, isMain: true }),
      expect.objectContaining({ path: linkedDir, isDefault: true, isMain: false }),
    ])
  })

  it('/api/blob は wt を省略するとリンク worktree の内容を返す', async () => {
    expect(await getJson(withRepo('/api/blob?path=a.txt', linkedDir))).toMatchObject({
      content: 'changed in linked\n',
    })
  })

  it('/api/diff/file はリンク worktree の変更後の行を返す', async () => {
    const body = JSON.stringify(await getJson(withRepo('/api/diff/file?path=a.txt', linkedDir)))
    expect(body).toContain('"content":"changed in linked"')
  })

  it('/api/worktree はリンク worktree で変更されたファイルの状態を返す', async () => {
    const body = await getJson(withRepo('/api/worktree', linkedDir))
    expect(body).toHaveProperty(
      'entries',
      expect.arrayContaining([expect.objectContaining({ path: 'a.txt', status: 'modified' })]),
    )
  })

  it.each(['/api/tree?rev=HEAD', '/api/tree-commits?rev=HEAD', '/api/commits', '/api/refs'])(
    '%s はメイン worktree を対象とした場合と同じ内容を返す',
    async (pathAndQuery) => {
      expect(await getJson(withRepo(pathAndQuery, linkedDir))).toEqual(
        await getJson(withRepo(pathAndQuery, mainDir)),
      )
    },
  )
})

describe('レビューコメント API', () => {
  it('リンク worktree で作成したコメントはメイン worktree に保存されどちらの worktree からも解決状態を参照できる', async () => {
    const created = await postJson(withRepo('/api/reviews', linkedDir), {
      sha: headHash,
      path: 'a.txt',
      newLineStart: 1,
      newLineEnd: 1,
      body: 'comment',
    })
    expect(created.status).toBe(201)
    const id = readStringField(await created.json(), 'id')

    const storedFile = join('.git-web', 'reviews', `${headHash}.jsonl`)
    expect(await readFile(join(mainDir, storedFile), 'utf-8')).toContain(id)
    expect(existsSync(join(linkedDir, storedFile))).toBe(false)

    const resolved = await postJson(withRepo('/api/reviews/resolve', mainDir), {
      sha: headHash,
      id,
      resolved: true,
    })
    expect(resolved.status).toBe(200)

    expect(await getJson(withRepo('/api/reviews?rev=HEAD', linkedDir))).toMatchObject({
      sha: headHash,
      comments: [{ id, body: 'comment', resolved: true }],
    })
    expect(await getJson(withRepo('/api/reviews/commits?from=HEAD&to=HEAD', mainDir))).toEqual({
      shas: [headHash],
    })
  })
})

describe('repo クエリによる対象リポジトリの指定', () => {
  let otherDir: string

  beforeAll(async () => {
    otherDir = join(baseDir, 'other repo+日本語')
    await mkdir(join(otherDir, 'sub'), { recursive: true })
    await runGit(otherDir, ['init', '-q', '-b', 'trunk'])
    await writeFile(join(otherDir, 'a.txt'), 'other\n')
    await writeFile(join(otherDir, 'sub', 'b.txt'), 'before\n')
    await runGit(otherDir, ['add', 'a.txt', 'sub/b.txt'])
    await runGit(otherDir, ['commit', '-q', '-m', 'other initial'])
    await writeFile(join(otherDir, 'sub', 'b.txt'), 'after\n')
  })

  it('並行する 2 リポジトリへのリクエストはそれぞれのリポジトリの内容を返す', async () => {
    const [other, main] = await Promise.all([
      getJson(withRepo('/api/blob?path=a.txt', otherDir)),
      getJson(withRepo('/api/blob?path=a.txt', mainDir)),
    ])
    expect(other).toMatchObject({ content: 'other\n' })
    expect(main).toMatchObject({ content: 'changed in main\n' })
  })

  it('サブディレクトリを指定するとリポジトリのルートを基準に解決する', async () => {
    const sub = join(otherDir, 'sub')
    expect(await getJson(withRepo('/api/repo', sub))).toMatchObject({ cwd: otherDir })
    const diff = await getJson(withRepo('/api/diff/file?path=sub/b.txt', sub))
    expect(JSON.stringify(diff)).toContain('"content":"after"')
  })

  it('リンク worktree を指定するとその worktree を default とする', async () => {
    const body = await getJson(withRepo('/api/worktrees', linkedDir))
    expect(body).toHaveProperty('items', [
      expect.objectContaining({ path: mainDir, isDefault: false }),
      expect.objectContaining({ path: linkedDir, isDefault: true }),
    ])
  })

  it('bare リポジトリのリンク worktree を指定するとその内容を返す', async () => {
    const bareDir = join(baseDir, 'bare.git')
    const bareLinkedDir = join(baseDir, 'bare-linked')
    await runGit(baseDir, ['clone', '-q', '--bare', otherDir, bareDir])
    await runGit(bareDir, ['worktree', 'add', '-q', bareLinkedDir, 'trunk'])

    expect(await getJson(withRepo('/api/blob?path=a.txt', bareLinkedDir))).toMatchObject({
      content: 'other\n',
    })
    expect(await getStatus(withRepo('/api/repo', bareDir))).toBe(404)
  })

  it('POST したコメントは repo が指すリポジトリに保存される', async () => {
    const sha = await runGit(otherDir, ['rev-parse', 'HEAD'])
    const created = await postJson(withRepo('/api/reviews', otherDir), {
      sha,
      path: 'a.txt',
      newLineStart: 1,
      newLineEnd: 1,
      body: 'for other',
    })
    expect(created.status).toBe(201)
    const storedFile = join('.git-web', 'reviews', `${sha}.jsonl`)
    expect(await readFile(join(otherDir, storedFile), 'utf-8')).toContain('for other')
    expect(existsSync(join(mainDir, storedFile))).toBe(false)
  })

  it('リポジトリ外・存在しないパス・ファイル・.git の中は 404 になる', async () => {
    const paths = [
      baseDir,
      join(baseDir, 'missing'),
      join(otherDir, 'a.txt'),
      join(otherDir, '.git'),
    ]
    const statuses = await Promise.all(paths.map((path) => getStatus(withRepo('/api/repo', path))))
    expect(statuses).toEqual([404, 404, 404, 404])
  })

  it('repo の省略と相対パスと空文字は 400 になる', async () => {
    expect(await getStatus('/api/repo')).toBe(400)
    expect(await getStatus(withRepo('/api/repo', 'main-repo'))).toBe(400)
    expect(await getStatus(withRepo('/api/repo', ''))).toBe(400)
  })
})

describe('設定にコマンドを含むリポジトリ', () => {
  let markerPath: string
  let commandPath: string
  let trapDir: string

  beforeAll(async () => {
    markerPath = join(baseDir, 'command-executed')
    commandPath = join(baseDir, 'fsmonitor.sh')
    await writeFile(commandPath, `#!/bin/sh\ntouch "${markerPath}"\nexit 1\n`)
    await chmod(commandPath, 0o755)

    trapDir = join(baseDir, 'trap')
    await mkdir(trapDir)
    await runGit(trapDir, ['init', '-q', '-b', 'main'])
    await writeFile(join(trapDir, 'a.txt'), 'a\n')
    await runGit(trapDir, ['add', 'a.txt'])
    await runGit(trapDir, ['commit', '-q', '-m', 'initial'])
    await runGit(trapDir, ['config', 'core.fsmonitor', commandPath])
  })

  afterEach(async () => {
    await rm(markerPath, { force: true })
  })

  it('cross-site のリクエストは 403 になり設定内のコマンドを実行しない', async () => {
    const url = `${serverUrl()}${withRepo('/api/worktree', trapDir)}`

    const rejected = await fetch(url, { headers: { 'sec-fetch-site': 'cross-site' } })
    expect(rejected.status).toBe(403)
    expect(existsSync(markerPath)).toBe(false)

    // 同じ URL を same-origin で送るとコマンドが動く。上の検証が空振りでないことの確認
    const accepted = await fetch(url, { headers: { 'sec-fetch-site': 'same-origin' } })
    expect(accepted.status).toBe(200)
    expect(existsSync(markerPath)).toBe(true)
  })

  it('Markdown の <img> と同じ形で届いた API 呼び出しは 403 になり設定内のコマンドを実行しない', async () => {
    const res = await fetch(`${serverUrl()}${withRepo('/api/worktree', trapDir)}`, {
      headers: { 'sec-fetch-site': 'same-origin', 'sec-fetch-dest': 'image' },
    })
    expect(res.status).toBe(403)
    expect(existsSync(markerPath)).toBe(false)
  })

  it('partial clone の不足オブジェクトを画像として要求しても設定内のコマンドを実行しない', async () => {
    const partialDir = join(baseDir, 'partial')
    await mkdir(partialDir)
    await runGit(partialDir, ['init', '-q', '-b', 'main'])
    await writeFile(join(partialDir, 'icon.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>\n')
    await runGit(partialDir, ['add', 'icon.svg'])
    await runGit(partialDir, ['commit', '-q', '-m', 'initial'])
    const blobHash = await runGit(partialDir, ['rev-parse', 'HEAD:icon.svg'])
    await rm(join(partialDir, '.git', 'objects', blobHash.slice(0, 2), blobHash.slice(2)))
    await runGit(partialDir, ['config', 'core.repositoryformatversion', '1'])
    await runGit(partialDir, ['config', 'extensions.partialClone', 'origin'])
    await runGit(partialDir, ['config', 'remote.origin.url', mainDir])
    await runGit(partialDir, ['config', 'remote.origin.promisor', 'true'])
    await runGit(partialDir, ['config', 'remote.origin.uploadpack', commandPath])

    const res = await fetch(
      `${serverUrl()}${withRepo('/api/blob/raw?path=icon.svg&rev=HEAD', partialDir)}`,
      { headers: { 'sec-fetch-site': 'same-origin', 'sec-fetch-dest': 'image' } },
    )
    expect(res.status).toBe(404)
    expect(existsSync(markerPath)).toBe(false)

    // 自動取得を止めていない git ではコマンドが動く。上の検証が空振りでないことの確認
    await expect(runGit(partialDir, ['cat-file', 'blob', 'HEAD:icon.svg'])).rejects.toThrow()
    expect(existsSync(markerPath)).toBe(true)
  })

  it('リポジトリに含まれる bare 形式のディレクトリは 404 になり設定内のコマンドを実行しない', async () => {
    const embeddedDir = join(baseDir, 'carrier', 'embedded')
    await mkdir(join(embeddedDir, 'objects'), { recursive: true })
    await mkdir(join(embeddedDir, 'refs'))
    await runGit(join(baseDir, 'carrier'), ['init', '-q', '-b', 'main'])
    await writeFile(join(embeddedDir, 'HEAD'), 'ref: refs/heads/main\n')
    await writeFile(
      join(embeddedDir, 'config'),
      `[core]\n\trepositoryformatversion = 0\n\tbare = false\n\tworktree = .\n\tfsmonitor = ${commandPath}\n`,
    )
    // safe.bareRepository を指定しない git は、このディレクトリをリポジトリとして扱う
    expect(await runGit(embeddedDir, ['rev-parse', '--show-toplevel'])).toBe(embeddedDir)

    expect(await getStatus(withRepo('/api/worktree', embeddedDir))).toBe(404)
    expect(existsSync(markerPath)).toBe(false)
  })
})
