/**
 * API の URL の組み立て (ADR 0063)。
 *
 * すべての API 呼び出しはこの関数で URL を作り、閲覧対象リポジトリを渡す。
 */

import type { RepositoryTarget } from '../repository-target.js'

/**
 * @param path   `/api/` で始まるパス
 * @param params クエリパラメータ。値が null / undefined のキーは付けない
 */
export function buildApiUrl(
  target: RepositoryTarget,
  path: string,
  params: Readonly<Record<string, string | null | undefined>> = {},
): string {
  const searchParams = new URLSearchParams()
  for (const [key, value] of Object.entries({ ...params, repo: target.repo })) {
    if (value !== null && value !== undefined) {
      searchParams.set(key, value)
    }
  }
  const query = searchParams.toString()
  return query === '' ? path : `${path}?${query}`
}
