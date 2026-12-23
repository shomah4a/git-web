/**
 * bin/git-web による常駐サーバーの起動と停止の統合テスト (ADR 0064 / 0065)。
 *
 * 前提: packages/api/dist/main.js と packages/front/dist が存在すること
 * （./bin/pnpm check のフローでは build → test の順なので常に満たされる）。
 * 未ビルドのローカル環境ではテストを skip する。
 */

import { execFile, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  readlink,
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

const TEST_TIMEOUT_MS = 60_000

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

function logPathOf(serverPort: number): string {
  return join(baseDir, 'state', 'git-web', `server-${serverPort.toString()}.log`)
}

function pidPathOf(serverPort: number): string {
  return join(baseDir, 'state', 'git-web', `server-${serverPort.toString()}.pid`)
}

async function recordedPid(): Promise<number> {
  const pid = Number(await readFile(pidPathOf(port), 'utf8'))
  // 1 以下へのシグナルは無関係なプロセスに届くため、テストでも送らない
  if (!Number.isInteger(pid) || pid <= 1) throw new Error(`invalid pid: ${pid.toString()}`)
  return pid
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
  for (const command of ['git', 'ps']) {
    await symlink(await findExecutable(command), join(baseDir, 'bin', command))
  }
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
    // テストが途中で失敗すると、応答しないサーバーが残っている場合がある
    // ため、強制終了を先に試す。テストが PID の記録を書き換えていれば通常の停止を使う
    if ((await runGitWeb(['--kill', '--force'])).code !== 0) {
      await runGitWeb(['--kill'])
    }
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
    '再実行すると別のリポジトリでも同じサーバーを使ってブラウザで開く',
    async () => {
      expect((await runGitWeb([])).stdout).toContain('server started')
      const first = await currentInstanceId()
      await openedUrls()
      await rm(openedUrlsPath)

      const otherDir = join(baseDir, 'other')
      await execFileAsync('git', ['init', '-q', otherDir])
      const result = await runGitWeb([], { cwd: otherDir })
      expect(result).toMatchObject({ code: 0, stderr: '' })
      expect(result.stdout).not.toContain('started')
      expect(await currentInstanceId()).toBe(first)
      const urls = await openedUrls()
      expect(urls.map((url) => new URL(url).searchParams.get('repo'))).toEqual([otherDir])
    },
    TEST_TIMEOUT_MS,
  )

  it(
    '--reboot で新しいサーバーに置き換えてブラウザで開き --kill で停止する',
    async () => {
      await runGitWeb([])
      const first = await currentInstanceId()
      await openedUrls()
      await rm(openedUrlsPath)
      // ブラウザで開いた状態の keep-alive 接続があっても再起動できることを確認する
      const socket = createConnection({ port, host: '127.0.0.1' })
      socket.on('error', () => undefined)
      socket.write(`GET /api/health HTTP/1.1\r\nHost: 127.0.0.1:${port.toString()}\r\n\r\n`)
      await new Promise((done) => socket.once('data', done))

      expect(await runGitWeb(['--reboot'])).toMatchObject({ code: 0, stderr: '' })
      const second = await currentInstanceId()
      expect(second).not.toBeNull()
      expect(second).not.toBe(first)
      const urls = await openedUrls()
      expect(urls.map((url) => new URL(url).searchParams.get('repo'))).toEqual([repoDir])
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
    '停止中に --reboot を実行するとサーバーを起動する',
    async () => {
      expect(await runGitWeb(['--reboot'])).toMatchObject({ code: 0, stderr: '' })
      expect(await currentInstanceId()).not.toBeNull()
    },
    TEST_TIMEOUT_MS,
  )

  it.each([
    ['--kill', '-f'],
    ['--force', '--reboot'],
  ])(
    '応答しなくなったサーバーを %s %s で待たずに止められる',
    async (...args) => {
      await runGitWeb([])
      const pid = await recordedPid()
      process.kill(pid, 'SIGSTOP')

      const startedAt = performance.now()
      expect(await runGitWeb(args)).toMatchObject({ code: 0, stderr: '' })
      expect(performance.now() - startedAt).toBeLessThan(10_000)
      const instanceId = await currentInstanceId()
      if (args.includes('--reboot')) {
        expect(instanceId).not.toBeNull()
        expect(await recordedPid()).not.toBe(pid)
      } else {
        expect(instanceId).toBeNull()
      }
    },
    TEST_TIMEOUT_MS,
  )

  it(
    '--force は記録された PID が git-web のサーバーでなければそのプロセスを止めない',
    async () => {
      await runGitWeb([])
      const serverPid = await recordedPid()
      const bystander = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'])
      try {
        if (bystander.pid === undefined) throw new Error('failed to spawn')
        await writeFile(pidPathOf(port), `${bystander.pid.toString()}\n`)

        const result = await runGitWeb(['--kill', '--force'])
        expect(result.code).toBe(1)
        expect(result.stderr).toContain('without --force')
        expect(bystander.exitCode).toBeNull()
        expect(bystander.signalCode).toBeNull()
        expect(await currentInstanceId()).not.toBeNull()
      } finally {
        bystander.kill('SIGKILL')
        await writeFile(pidPathOf(port), `${serverPid.toString()}\n`)
      }
    },
    TEST_TIMEOUT_MS,
  )

  it(
    '--force は別のポートで動いている git-web を止めない',
    async () => {
      const otherPort = await findFreePort()
      const otherEnv = { env: { PORT: otherPort.toString() } }
      await runGitWeb([])
      const before = await currentInstanceId()
      try {
        await runGitWeb([], otherEnv)
        // 記録が取り違えられていても、コマンドラインのポートで除外される
        await writeFile(pidPathOf(otherPort), await readFile(pidPathOf(port), 'utf8'))
        expect((await runGitWeb(['--kill', '-f'], otherEnv)).code).toBe(1)
        expect(await currentInstanceId()).toBe(before)
      } finally {
        await runGitWeb(['--kill'], otherEnv)
      }
    },
    TEST_TIMEOUT_MS,
  )

  it.each(['', 'abc', '0', '-1', '1.5'])(
    'PID の記録の内容が "%s" なら --force は何も止めない',
    async (content) => {
      await runGitWeb([])
      const before = await currentInstanceId()
      await writeFile(pidPathOf(port), content)
      expect((await runGitWeb(['--kill', '-f'])).code).toBe(1)
      expect(await currentInstanceId()).toBe(before)
    },
    TEST_TIMEOUT_MS,
  )

  it(
    'リポジトリ外での実行と --reboot はエラーになり動いているサーバーは残る',
    async () => {
      await runGitWeb([])
      const before = await currentInstanceId()

      for (const args of [[], ['--reboot'], ['--reboot', '--force']]) {
        const result = await runGitWeb(args, { cwd: baseDir })
        expect(result.code).toBe(1)
        expect(result.stderr).toContain('not a git repository')
      }
      expect(await currentInstanceId()).toBe(before)
    },
    TEST_TIMEOUT_MS,
  )

  it(
    '停止中と稼働中のどちらで同時に実行してもすべて成功しサーバーは 1 つだけ残る',
    async () => {
      const results: CommandResult[] = []
      // 1 巡目は停止中、2 巡目以降は稼働中のサーバーを奪い合う
      for (let round = 0; round < 4; round++) {
        results.push(
          ...(await Promise.all([
            runGitWeb([]),
            runGitWeb([]),
            runGitWeb(['--reboot']),
            runGitWeb(['--reboot']),
          ])),
        )
      }
      expect(results.filter((result) => result.code !== 0 || result.stderr !== '')).toEqual([])
      expect(await currentInstanceId()).not.toBeNull()

      expect((await runGitWeb(['--kill'])).stdout).toBe('git-web stopped\n')
      expect(await currentInstanceId()).toBeNull()
    },
    TEST_TIMEOUT_MS,
  )

  it.each([[[]], [['--reboot']]])(
    'GIT_DIR や git -c の設定が残った環境で引数 %j を付けて実行してもサーバーに引き継がない',
    async (args: ReadonlyArray<string>) => {
      const otherDir = join(baseDir, 'other')
      await execFileAsync('git', ['init', '-q', otherDir])
      const result = await runGitWeb(args, {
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

  it.skipIf(process.platform !== 'linux')(
    'サーバーは起動した端末のセッションから独立し / を作業ディレクトリとする',
    async () => {
      await runGitWeb([])
      const log = await readFile(logPathOf(port), 'utf8')
      const pid = /\(pid (\d+)\)/.exec(log)?.[1]
      if (pid === undefined) throw new Error(`pid not found in log: ${log}`)

      expect(await readlink(`/proc/${pid}/cwd`)).toBe('/')
      // /proc/<pid>/stat の ")" より後は state ppid pgrp session の順
      const fields = (await readFile(`/proc/${pid}/stat`, 'utf8')).split(') ')[1]?.split(' ')
      expect(fields?.[3]).toBe(pid)
    },
    TEST_TIMEOUT_MS,
  )

  it(
    '既存のログが他のユーザーから読める権限でも所有者だけが読めるファイルに直して追記する',
    async () => {
      const logPath = logPathOf(port)
      const logDir = dirname(logPath)
      await mkdir(logDir, { recursive: true })
      await writeFile(logPath, 'previous\n')
      await chmod(logDir, 0o755)
      await chmod(logPath, 0o644)

      await runGitWeb([])
      expect(await readFile(logPath, 'utf8')).toMatch(/^previous\n/)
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

      for (const args of [[], ['--reboot'], ['--kill']]) {
        const result = await runGitWeb(args)
        expect(result.code).toBe(1)
        expect(result.stderr).toContain('in use by another program')
      }
      const forced = await runGitWeb(['--kill', '--force'])
      expect(forced.code).toBe(1)
      expect(forced.stderr).toContain('no git-web process to kill')
      expect(new Set(requests)).toEqual(new Set(['GET /api/health']))
    },
    TEST_TIMEOUT_MS,
  )

  it(
    '接続を切るだけだったポートが空くと待っていた実行が成功する',
    async () => {
      const received: { connections: number } = { connections: 0 }
      const dropping = createServer((socket) => {
        received.connections += 1
        socket.destroy()
        if (received.connections === 3) dropping.close()
      })
      await listenOn(dropping, port)

      expect(await runGitWeb([])).toMatchObject({ code: 0, stderr: '' })
      expect(received.connections).toBe(3)
      expect(await currentInstanceId()).not.toBeNull()
    },
    TEST_TIMEOUT_MS,
  )

  it.each([
    ['--unknown'],
    ['--force'],
    ['--reboot --kill'],
    ['--reboot extra'],
    ['--serve=1 extra'],
  ])('引数 %s では使い方を表示してエラーになる', async (args) => {
    const result = await runGitWeb(args.split(' '))
    expect(result.code).toBe(1)
    expect(result.stderr).toContain('usage: git web')
  })
})
