/**
 * bin/git-web による常駐サーバーの起動と停止の統合テスト (ADR 0064)。
 *
 * 前提: packages/api/dist/main.js と packages/front/dist が存在すること
 * （./bin/pnpm check のフローでは build → test の順なので常に満たされる）。
 * 未ビルドのローカル環境ではテストを skip する。
 */

import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { createServer as createHttpServer } from 'node:http'
import type { Server } from 'node:net'
import { createConnection, createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join, resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

const execFileAsync = promisify(execFile)

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const binPath = resolve(projectRoot, 'bin', 'git-web')
const distReady =
  existsSync(resolve(projectRoot, 'packages', 'api', 'dist', 'main.js')) &&
  existsSync(resolve(projectRoot, 'packages', 'front', 'dist'))

const TEST_TIMEOUT_MS = 30_000

let baseDir: string
let repoDir: string
let openedUrlsPath: string
let port: number
let occupant: Server | null

type CommandResult = { readonly code: number; readonly stdout: string; readonly stderr: string }

async function runGitWeb(
  args: ReadonlyArray<string>,
  options: { readonly cwd?: string; readonly env?: NodeJS.ProcessEnv } = {},
): Promise<CommandResult> {
  return new Promise((done) => {
    execFile(
      process.execPath,
      [binPath, ...args],
      {
        cwd: options.cwd ?? repoDir,
        env: {
          ...process.env,
          // ブラウザの起動コマンドを記録用のスクリプトに差し替える
          PATH: join(baseDir, 'bin'),
          XDG_STATE_HOME: join(baseDir, 'state'),
          PORT: port.toString(),
          ...options.env,
        },
      },
      (err, stdout, stderr) => {
        const code = err === null ? 0 : typeof err.code === 'number' ? err.code : -1
        done({ code, stdout, stderr })
      },
    )
  })
}

async function findExecutable(name: string): Promise<string> {
  for (const dir of (process.env['PATH'] ?? '').split(delimiter)) {
    const candidate = join(dir, name)
    if (existsSync(candidate)) return realpath(candidate)
  }
  throw new Error(`${name} not found in PATH`)
}

async function findFreePort(): Promise<number> {
  const server = createServer()
  await listenOn(server, 0)
  const address = server.address()
  await new Promise((done) => server.close(done))
  if (address === null || typeof address === 'string') throw new Error('no port assigned')
  return address.port
}

function listenOn(server: Server, listenPort: number): Promise<void> {
  return new Promise((done, fail) => {
    server.once('error', fail)
    server.listen(listenPort, '127.0.0.1', done)
  })
}

/** 動いている git-web の識別子。接続できなければ null */
async function currentInstanceId(): Promise<string | null> {
  let response: Response
  try {
    response = await fetch(`http://127.0.0.1:${port.toString()}/api/health`)
  } catch {
    return null
  }
  const body: unknown = await response.json()
  if (
    typeof body !== 'object' ||
    body === null ||
    !('instanceId' in body) ||
    typeof body.instanceId !== 'string'
  ) {
    throw new Error('unexpected health response')
  }
  return body.instanceId
}

async function openedUrls(): Promise<ReadonlyArray<string>> {
  // ブラウザの起動は git web の終了を待たないため、記録されるまで待つ
  for (let attempt = 0; attempt < 100 && !existsSync(openedUrlsPath); attempt++) {
    await new Promise((done) => setTimeout(done, 20))
  }
  return (await readFile(openedUrlsPath, 'utf8')).split('\n').filter((line) => line !== '')
}

beforeEach(async () => {
  occupant = null
  baseDir = await realpath(await mkdtemp(join(tmpdir(), 'git-web-daemon-')))
  repoDir = join(baseDir, 'repo 日本語+&')
  openedUrlsPath = join(baseDir, 'opened-urls')
  port = await findFreePort()

  await mkdir(join(baseDir, 'bin'))
  await symlink(await findExecutable('git'), join(baseDir, 'bin', 'git'))
  for (const opener of ['open', 'xdg-open', 'cmd.exe']) {
    const path = join(baseDir, 'bin', opener)
    // 最後の引数が URL。シェルの組み込みコマンドだけで書く
    await writeFile(
      path,
      `#!/bin/sh\nfor url in "$@"; do :; done\nprintf '%s\\n' "$url" >> '${openedUrlsPath}'\n`,
    )
    await chmod(path, 0o755)
  }

  await mkdir(repoDir)
  const git = (...args: string[]) =>
    execFileAsync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], {
      cwd: repoDir,
    })
  await git('init', '-q', '-b', 'main')
  await writeFile(join(repoDir, 'README.md'), '# test\n')
  await git('add', 'README.md')
  await git('commit', '-q', '-m', 'initial')
})

afterEach(async () => {
  const server = occupant
  if (server === null) {
    await runGitWeb(['--kill'])
  } else {
    await new Promise((done) => server.close(done))
  }
  await rm(baseDir, { recursive: true, force: true })
})

describe.skipIf(!distReady)('bin/git-web', () => {
  it(
    'リポジトリで実行するとサーバーを起動して終了し repo を含む URL をブラウザで開く',
    async () => {
      const result = await runGitWeb([])
      expect(result).toMatchObject({ code: 0, stderr: '' })
      expect(await currentInstanceId()).not.toBeNull()

      const urls = await openedUrls()
      expect(urls).toHaveLength(1)
      const pageUrl = new URL(urls[0] ?? '')
      expect(pageUrl.port).toBe(port.toString())
      expect(pageUrl.searchParams.get('repo')).toBe(repoDir)

      const page = await fetch(pageUrl)
      expect(page.headers.get('content-type')).toContain('text/html')
      const repo = await fetch(new URL(`/api/repo${pageUrl.search}`, pageUrl))
      expect(await repo.json()).toMatchObject({ cwd: repoDir })
    },
    TEST_TIMEOUT_MS,
  )

  it(
    '再実行すると新しいサーバーに置き換わり --kill で停止する',
    async () => {
      await runGitWeb([])
      const first = await currentInstanceId()
      // ブラウザで開いた状態の keep-alive 接続があっても再起動できることを確認する
      const socket = createConnection({ port, host: '127.0.0.1' })
      socket.on('error', () => undefined)
      socket.write(`GET /api/health HTTP/1.1\r\nHost: 127.0.0.1:${port.toString()}\r\n\r\n`)
      await new Promise((done) => socket.once('data', done))

      expect((await runGitWeb([])).code).toBe(0)
      const second = await currentInstanceId()
      expect(second).not.toBeNull()
      expect(second).not.toBe(first)
      socket.destroy()

      expect(await runGitWeb(['--kill'])).toMatchObject({ code: 0, stdout: 'git-web stopped\n' })
      expect(await currentInstanceId()).toBeNull()

      const again = await runGitWeb(['--kill'])
      expect(again.code).toBe(0)
      expect(again.stdout).toContain('is not running')
    },
    TEST_TIMEOUT_MS,
  )

  it(
    'リポジトリ外で実行するとエラーになり動いているサーバーは残る',
    async () => {
      await runGitWeb([])
      const before = await currentInstanceId()

      const result = await runGitWeb([], { cwd: baseDir })
      expect(result.code).toBe(1)
      expect(result.stderr).toContain('not a git repository')
      expect(await currentInstanceId()).toBe(before)
    },
    TEST_TIMEOUT_MS,
  )

  it(
    '同時に実行してもすべて成功しサーバーは 1 つだけ残る',
    async () => {
      const results = await Promise.all([runGitWeb([]), runGitWeb([]), runGitWeb([])])
      expect(results.map((result) => [result.code, result.stderr])).toEqual([
        [0, ''],
        [0, ''],
        [0, ''],
      ])
      expect(await currentInstanceId()).not.toBeNull()

      expect((await runGitWeb(['--kill'])).stdout).toBe('git-web stopped\n')
      expect(await currentInstanceId()).toBeNull()
    },
    TEST_TIMEOUT_MS,
  )

  it(
    'GIT_DIR や git -c の設定が残った環境で実行してもサーバーに引き継がない',
    async () => {
      const otherDir = join(baseDir, 'other')
      await execFileAsync('git', ['init', '-q', otherDir])
      const result = await runGitWeb([], {
        env: {
          GIT_DIR: join(otherDir, '.git'),
          GIT_CONFIG_PARAMETERS: "'core.worktree=/nonexistent'",
        },
      })
      expect(result).toMatchObject({ code: 0, stderr: '' })

      const query = new URLSearchParams({ repo: repoDir }).toString()
      const response = await fetch(`http://127.0.0.1:${port.toString()}/api/repo?${query}`)
      expect(await response.json()).toMatchObject({ cwd: repoDir, head: { branch: 'main' } })
    },
    TEST_TIMEOUT_MS,
  )

  it(
    'ログは所有者だけが読めるファイルに書き出す',
    async () => {
      await runGitWeb([])
      const logDir = join(baseDir, 'state', 'git-web')
      const logPath = join(logDir, `server-${port.toString()}.log`)
      expect(await readFile(logPath, 'utf8')).toContain('listening on')
      expect((await stat(logPath)).mode & 0o777).toBe(0o600)
      expect((await stat(logDir)).mode & 0o777).toBe(0o700)
    },
    TEST_TIMEOUT_MS,
  )

  it(
    '別のプログラムが使用中のポートではエラーになりそのプログラムに停止を依頼しない',
    async () => {
      const requests: string[] = []
      occupant = createHttpServer((req, res) => {
        requests.push(`${req.method ?? ''} ${req.url ?? ''}`)
        res.end('hello')
      })
      await listenOn(occupant, port)

      for (const args of [[], ['--kill']]) {
        const result = await runGitWeb(args)
        expect(result.code).toBe(1)
        expect(result.stderr).toContain('in use by another program')
      }
      expect(requests).toEqual(['GET /api/health', 'GET /api/health'])
    },
    TEST_TIMEOUT_MS,
  )

  it(
    '接続を受けても応答しないプログラムが使用中のポートでは待ち続けずエラーになる',
    async () => {
      occupant = createServer((socket) => {
        // 読み捨てる。読まないと相手の切断を検知できず、後始末の close が終わらない
        socket.resume()
        socket.on('error', () => undefined)
      })
      await listenOn(occupant, port)
      const startedAt = performance.now()
      expect((await runGitWeb(['--kill'])).code).toBe(1)
      expect(performance.now() - startedAt).toBeLessThan(5_000)
    },
    TEST_TIMEOUT_MS,
  )

  it('未知のオプションでは使い方を表示してエラーになる', async () => {
    const result = await runGitWeb(['--unknown'])
    expect(result.code).toBe(1)
    expect(result.stderr).toContain('usage: git web [--kill]')
  })
})
