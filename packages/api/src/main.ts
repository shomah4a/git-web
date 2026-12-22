/**
 * api パッケージのエントリ。
 *
 * start(options) を export し、bin/git-web から import して呼べるようにする。
 * 直接 node で起動された場合も自動で start() を呼ぶ。
 */

import { realpath } from 'node:fs/promises'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { CliGitClient } from './adapter/git/cli-client.js'
import { mapDomainErrorToHttpResponse } from './controller/error-mapper.js'
import { NotAGitRepositoryError } from './domain/errors.js'
import { close, createApiServer, listen } from './http/server.js'
import { createStaticHandler } from './http/static.js'
import type { LaunchOptions, LaunchResult } from './lifecycle/launcher.js'
import { launch as launchCore } from './lifecycle/launcher.js'
import {
  createNodeLivenessChecks,
  createNodeRegistryIO,
  resolveRegistryPaths,
} from './lifecycle/registry-io-node.js'
import { createRepositoryRoutes } from './lifecycle/repository-routes.js'

export type StartOptions = {
  /**
   * 対象リポジトリのパス。未指定なら process.cwd() を使う。
   */
  readonly cwd?: string
  /**
   * リッスンするホスト。未指定なら 127.0.0.1。
   */
  readonly host?: string
  /**
   * リッスンするポート。未指定または 0 なら空きポートを自動割当。
   */
  readonly port?: number
  /**
   * 静的ファイル配信元ディレクトリ（通常は packages/front/dist）。
   * 未指定の場合は静的配信を行わない。
   */
  readonly staticDir?: string
}

export type StartedServer = {
  readonly url: string
  readonly repoRoot: string
  readonly close: () => Promise<void>
}

/**
 * api サーバーを起動する。
 *
 * - 対象が git リポジトリでない場合は NotAGitRepositoryError を投げる
 *   (HTTP 経路ではなく start() の事前チェック経路、ADR 0011 参照)
 * - staticDir が指定されていれば /api/* 以外はそのディレクトリから配信する
 */
export async function start(options: StartOptions = {}): Promise<StartedServer> {
  const cwd = options.cwd ?? process.cwd()
  const git = new CliGitClient(cwd)

  let repoRoot: string
  try {
    repoRoot = await git.repoRoot()
  } catch (err) {
    throw new NotAGitRepositoryError(cwd, { cause: err })
  }

  const routes = await createRepositoryRoutes(git, repoRoot)

  const server = createApiServer({
    routes,
    mapError: mapDomainErrorToHttpResponse,
    ...(options.staticDir !== undefined
      ? { fallback: createStaticHandler({ rootDir: options.staticDir, spaFallback: true }) }
      : {}),
  })
  let addr: Awaited<ReturnType<typeof listen>>
  try {
    addr = await listen(server, options.host ?? '127.0.0.1', options.port ?? 0)
  } catch (err) {
    await close(server)
    throw err
  }
  const url = `http://${addr.host}:${addr.port.toString()}`

  return {
    url,
    repoRoot,
    close: () => close(server),
  }
}

export type { LaunchOptions, LaunchResult } from './lifecycle/launcher.js'

/**
 * bin/git-web から呼ばれる高レベルエントリ (ADR 0044)。
 *
 * - 同一 repoRoot で live な既存インスタンスがあれば `{ kind: 'existing' }` を返す
 * - それ以外は `start()` を呼び、レジストリに登録して `{ kind: 'started', ... }` を返す
 */
export function launch(options: LaunchOptions): Promise<LaunchResult> {
  const paths = resolveRegistryPaths()
  const logger = { warn: (message: string): void => console.warn(message) }
  return launchCore(
    {
      start,
      resolveRepoRoot: async (cwd: string): Promise<string> => {
        const git = new CliGitClient(cwd)
        try {
          return await git.repoRoot()
        } catch (err) {
          throw new NotAGitRepositoryError(cwd, { cause: err })
        }
      },
      realpath: (path: string) => realpath(path),
      io: createNodeRegistryIO(logger),
      liveness: createNodeLivenessChecks(),
      logger,
      now: () => new Date(),
      pid: process.pid,
      paths: { filePath: paths.filePath, lockPath: paths.lockPath },
    },
    options,
  )
}

/**
 * node packages/api/dist/main.js として直接起動された場合のハンドリング。
 * bin/git-web 等から import されたときは実行されない。
 * process.argv[1] と import.meta.url を正規化して比較する。
 */
const invokedDirectly =
  process.argv[1] !== undefined && process.argv[1] === fileURLToPath(import.meta.url)

if (invokedDirectly) {
  try {
    const explicitPort = readPortFromEnv(process.env)
    const started = await start(explicitPort !== undefined ? { port: explicitPort } : {})
    console.log(`git-web api listening on ${started.url}`)
    console.log(`target repository: ${started.repoRoot}`)
  } catch (err) {
    console.error(err instanceof Error ? err.message : 'failed to start')
    process.exit(1)
  }
}

/**
 * 環境変数 PORT から起動ポートを読む。
 *
 * - 未指定・空文字列: undefined を返す（呼び出し側でデフォルト挙動を選ぶ）
 * - 範囲外・数値化不能: 警告を出して undefined を返す
 * - 有効値: そのまま number で返す
 *
 * bin/git-web と main.ts の両方から共通に利用する (ADR 0044)。
 */
export function readPortFromEnv(env: NodeJS.ProcessEnv): number | undefined {
  const raw = env['PORT']
  if (raw === undefined || raw === '') {
    return undefined
  }
  const parsed = Number.parseInt(raw, 10)
  if (Number.isNaN(parsed) || parsed < 0 || parsed > 65535) {
    console.warn(`invalid PORT env value: ${raw}, falling back to auto-assign`)
    return undefined
  }
  return parsed
}
