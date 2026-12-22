/**
 * リポジトリに紐づく全 API ルートの end-to-end 統合テスト。
 *
 * 本物の git リポジトリに対して main.start() でサーバーを起動し、
 * ルート配線と DI がリポジトリの内容を返すことを確認する。
 * /api/blob の分岐は blob-integration.test.ts が担う。
 */

import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { promisify } from 'node:util'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { start, type StartedServer } from './main.js'

const execFileAsync = promisify(execFile)

const COMMIT_DATE = '2026-01-02T03:04:05Z'
const LINKED_BRANCH = 'feature'

let baseDir: string
let mainDir: string
let linkedDir: string
let headHash: string
let mainServer: StartedServer
let linkedServer: StartedServer

async function runGit(cwd: string, args: ReadonlyArray<string>): Promise<string> {
  const { stdout } = await execFileAsync('git', [...args], {
    cwd,
    env: {
      ...process.env,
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

async function getJson(server: StartedServer, pathAndQuery: string): Promise<unknown> {
  const res = await fetch(`${server.url}${pathAndQuery}`)
  expect(res.status).toBe(200)
  return res.json()
}

function postJson(server: StartedServer, path: string, payload: unknown): Promise<Response> {
  return fetch(`${server.url}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: server.url },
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

  mainServer = await start({ cwd: mainDir })
  linkedServer = await start({ cwd: linkedDir })
})

afterAll(async () => {
  await mainServer.close()
  await linkedServer.close()
  await rm(baseDir, { recursive: true, force: true })
})

describe('メイン worktree で起動したサーバーの読み取り API', () => {
  it('/api/repo はリポジトリ名とルートパスと HEAD のブランチを返す', async () => {
    expect(await getJson(mainServer, '/api/repo')).toMatchObject({
      name: 'main-repo',
      cwd: mainDir,
      head: { branch: 'main' },
    })
  })

  it('/api/refs はブランチとタグの一覧を返す', async () => {
    const body = await getJson(mainServer, '/api/refs')
    expect(body).toMatchObject({ tags: ['v1'] })
    expect(body).toHaveProperty('branches', expect.arrayContaining(['main', LINKED_BRANCH]))
  })

  it('/api/diff/files は HEAD から作業ツリーへの変更ファイルを返す', async () => {
    const body = await getJson(mainServer, '/api/diff/files')
    expect(body).toHaveProperty('files', [
      expect.objectContaining({ path: 'a.txt', status: 'modified', additions: 1, deletions: 1 }),
    ])
  })

  it('/api/diff/file は変更前後の行を返す', async () => {
    const body = JSON.stringify(await getJson(mainServer, '/api/diff/file?path=a.txt'))
    expect(body).toContain('"content":"before"')
    expect(body).toContain('"content":"changed in main"')
  })

  it('/api/tree は指定リビジョンのルート直下のエントリを返す', async () => {
    const body = await getJson(mainServer, '/api/tree?rev=HEAD')
    expect(body).toHaveProperty(
      'entries',
      expect.arrayContaining([
        expect.objectContaining({ path: 'src', type: 'tree' }),
        expect.objectContaining({ path: 'a.txt', type: 'blob' }),
      ]),
    )
  })

  it('/api/tree-commits はエントリごとの最終コミットを返す', async () => {
    const body = await getJson(mainServer, '/api/tree-commits?rev=HEAD&path=src')
    expect(body).toMatchObject({
      entries: [{ name: 'inner.ts', lastCommit: { hash: headHash, subject: 'initial' } }],
    })
  })

  it('/api/commits は HEAD から辿れるコミットを返す', async () => {
    expect(await getJson(mainServer, '/api/commits')).toMatchObject({
      commits: [{ hash: headHash, subject: 'initial', stats: { filesChanged: 3 } }],
      hasMore: false,
    })
  })

  it('/api/blob/raw は SVG を画像の content-type で返す', async () => {
    const res = await fetch(`${mainServer.url}/api/blob/raw?path=icon.svg&rev=HEAD`)
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toContain('image/svg+xml')
    expect(await res.text()).toContain('<svg')
  })

  it('/api/worktree は作業ツリーで変更されたファイルの状態を返す', async () => {
    const body = await getJson(mainServer, '/api/worktree')
    expect(body).toHaveProperty(
      'entries',
      expect.arrayContaining([expect.objectContaining({ path: 'a.txt', status: 'modified' })]),
    )
  })

  it('/api/worktrees は起動した worktree だけを default とする', async () => {
    const body = await getJson(mainServer, '/api/worktrees')
    expect(body).toHaveProperty('items', [
      expect.objectContaining({ path: mainDir, isDefault: true, isMain: true, headHash }),
      expect.objectContaining({ path: linkedDir, isDefault: false, isMain: false, headHash }),
    ])
  })

  it('/api/blob は wt で指定した worktree の内容を返す', async () => {
    const wt = encodeURIComponent(basename(linkedDir))
    expect(await getJson(mainServer, `/api/blob?path=a.txt&wt=${wt}`)).toMatchObject({
      content: 'changed in linked\n',
    })
  })
})

describe('リンク worktree で起動したサーバーの読み取り API', () => {
  it('/api/repo はリンク worktree のルートパスとブランチを返す', async () => {
    expect(await getJson(linkedServer, '/api/repo')).toMatchObject({
      name: 'linked-repo',
      cwd: linkedDir,
      head: { branch: LINKED_BRANCH },
    })
  })

  it('/api/worktrees はリンク worktree を default とする', async () => {
    const body = await getJson(linkedServer, '/api/worktrees')
    expect(body).toHaveProperty('items', [
      expect.objectContaining({ path: mainDir, isDefault: false, isMain: true }),
      expect.objectContaining({ path: linkedDir, isDefault: true, isMain: false }),
    ])
  })

  it('/api/blob は wt を省略するとリンク worktree の内容を返す', async () => {
    expect(await getJson(linkedServer, '/api/blob?path=a.txt')).toMatchObject({
      content: 'changed in linked\n',
    })
  })
})

describe('レビューコメント API', () => {
  it('リンク worktree で作成したコメントはメイン worktree に保存され両方のサーバーで解決状態を共有する', async () => {
    const created = await postJson(linkedServer, '/api/reviews', {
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

    const resolved = await postJson(mainServer, '/api/reviews/resolve', {
      sha: headHash,
      id,
      resolved: true,
    })
    expect(resolved.status).toBe(200)

    expect(await getJson(linkedServer, '/api/reviews?rev=HEAD')).toMatchObject({
      sha: headHash,
      comments: [{ id, body: 'comment', resolved: true }],
    })
    expect(await getJson(mainServer, '/api/reviews/commits?from=HEAD&to=HEAD')).toEqual({
      shas: [headHash],
    })
  })
})
