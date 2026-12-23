/**
 * api パッケージのエントリ。bin/git-web から import して使う。
 */

import { createHealthHandler, createShutdownHandler } from './controller/daemon-controller.js'
import { mapDomainErrorToHttpResponse } from './controller/error-mapper.js'
import { close, createApiServer, listen } from './http/server.js'
import { createStaticHandler } from './http/static.js'
import {
  createNodeDaemonIO,
  HEALTH_APP_NAME,
  listRepositoryEnvNames,
  PORT_CONFLICT_EXIT_CODE,
  recordServerPid,
  resolveLogPath,
} from './lifecycle/daemon-io-node.js'
import {
  buildPageUrl,
  ensureDaemon,
  forceStopDaemon,
  parsePort,
  readPortFromEnv,
  restartDaemon,
  stopDaemon,
} from './lifecycle/daemon.js'
import { createRepositoryHandlers } from './lifecycle/repository-handlers.js'
import { resolveRepositoryRoot } from './lifecycle/repository-root.js'
import { cacheRepositoryHandlers, createRepositoryRoutes } from './lifecycle/repository-routes.js'

export {
  buildPageUrl,
  createNodeDaemonIO,
  ensureDaemon,
  forceStopDaemon,
  listRepositoryEnvNames,
  parsePort,
  PORT_CONFLICT_EXIT_CODE,
  readPortFromEnv,
  recordServerPid,
  resolveLogPath,
  resolveRepositoryRoot,
  restartDaemon,
  stopDaemon,
}

export type StartOptions = {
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
  /**
   * 起動ごとに異なる識別子。サーバーが入れ替わったことの確認に使う (ADR 0064)。
   */
  readonly instanceId: string
  /**
   * 停止を依頼されたとき、応答を送り終えた後に呼ばれる処理 (ADR 0064)。
   */
  readonly onShutdown: () => void
}

export type StartedServer = {
  readonly url: string
  readonly close: () => Promise<void>
}

/**
 * api サーバーを起動する。
 *
 * - 特定のリポジトリには属さず、対象はリクエストごとに `repo` で受け取る (ADR 0064)
 * - staticDir が指定されていれば /api/* 以外はそのディレクトリから配信する
 */
export async function start(options: StartOptions): Promise<StartedServer> {
  const server = createApiServer({
    routes: [
      {
        method: 'GET',
        path: '/api/health',
        handler: createHealthHandler(HEALTH_APP_NAME, options.instanceId),
      },
      {
        method: 'POST',
        path: '/api/shutdown',
        handler: createShutdownHandler(options.onShutdown),
      },
      ...createRepositoryRoutes({
        resolveRoot: resolveRepositoryRoot,
        handlersFor: cacheRepositoryHandlers(createRepositoryHandlers),
      }),
    ],
    mapError: mapDomainErrorToHttpResponse,
    ...(options.staticDir !== undefined
      ? { fallback: createStaticHandler({ rootDir: options.staticDir, spaFallback: true }) }
      : {}),
  })
  const addr = await listen(server, options.host ?? '127.0.0.1', options.port ?? 0)

  return {
    url: `http://${addr.host}:${addr.port.toString()}`,
    close: () => close(server),
  }
}
