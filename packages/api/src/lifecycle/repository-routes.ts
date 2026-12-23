/**
 * `repo` クエリで対象リポジトリを切り替える API ルート (ADR 0063)。
 *
 * ルート表はリポジトリに依存せず固定で、リクエストごとに `repo` を解決して
 * 対象リポジトリの handler へ振り分ける。
 */

import { parseRepoParam } from '../controller/query-params.js'
import type { Handler, Route } from '../http/router.js'

const REPOSITORY_ENDPOINTS = [
  { name: 'repo', method: 'GET', path: '/api/repo' },
  { name: 'diffFiles', method: 'GET', path: '/api/diff/files' },
  { name: 'diffFile', method: 'GET', path: '/api/diff/file' },
  { name: 'refs', method: 'GET', path: '/api/refs' },
  { name: 'blob', method: 'GET', path: '/api/blob' },
  { name: 'blobRaw', method: 'GET', path: '/api/blob/raw' },
  { name: 'tree', method: 'GET', path: '/api/tree' },
  { name: 'treeCommits', method: 'GET', path: '/api/tree-commits' },
  { name: 'commits', method: 'GET', path: '/api/commits' },
  { name: 'worktree', method: 'GET', path: '/api/worktree' },
  { name: 'worktrees', method: 'GET', path: '/api/worktrees' },
  { name: 'reviewList', method: 'GET', path: '/api/reviews' },
  { name: 'reviewCommits', method: 'GET', path: '/api/reviews/commits' },
  { name: 'reviewCreate', method: 'POST', path: '/api/reviews' },
  { name: 'reviewResolve', method: 'POST', path: '/api/reviews/resolve' },
] as const

type RepositoryEndpointName = (typeof REPOSITORY_ENDPOINTS)[number]['name']

/**
 * 1 つのリポジトリに束縛した、全エンドポイントの handler。
 */
export type RepositoryHandlers = Readonly<Record<RepositoryEndpointName, Handler>>

export type RepositoryHandlersProvider = (repoRoot: string) => Promise<RepositoryHandlers>

/**
 * handler の組み立て結果を、リポジトリのルートをキーに保持する。
 *
 * - 並行する初回リクエストでも組み立ては 1 回だけ行う
 * - 組み立てに失敗した結果は保持せず、次のリクエストで組み立て直す
 */
export function cacheRepositoryHandlers(
  create: RepositoryHandlersProvider,
): RepositoryHandlersProvider {
  const handlersByRoot = new Map<string, Promise<RepositoryHandlers>>()

  return (repoRoot) => {
    const cached = handlersByRoot.get(repoRoot)
    if (cached !== undefined) {
      return cached
    }
    const created = create(repoRoot).catch((err: unknown) => {
      handlersByRoot.delete(repoRoot)
      throw err
    })
    handlersByRoot.set(repoRoot, created)
    return created
  }
}

export type RepositoryRoutesDeps = {
  /** パスから作業ツリーのルートを求める。リポジトリ外なら例外を投げる */
  readonly resolveRoot: (path: string) => Promise<string>
  readonly handlersFor: RepositoryHandlersProvider
  /** `repo` を省略したリクエストが対象とするリポジトリのルート */
  readonly defaultRoot: string
}

/**
 * リポジトリに紐づく全 API のルート表を作る。
 */
export function createRepositoryRoutes(deps: RepositoryRoutesDeps): ReadonlyArray<Route> {
  return REPOSITORY_ENDPOINTS.map(({ name, method, path }) => ({
    method,
    path,
    handler: async (req) => {
      const { searchParams } = new URL(req.url, 'http://localhost')
      const repositoryPath = parseRepoParam(searchParams)
      const repoRoot =
        repositoryPath === null ? deps.defaultRoot : await deps.resolveRoot(repositoryPath)
      const handlers = await deps.handlersFor(repoRoot)
      return handlers[name](req)
    },
  }))
}
