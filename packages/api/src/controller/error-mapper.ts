/**
 * ドメイン例外を HTTP レスポンスにマッピングする。
 *
 * 設計方針 (ADR 0011 / ADR 0012):
 * - 想定内のドメイン例外は instanceof で判定して固定ステータスを返す
 * - 想定外の例外は null を返し、呼び出し側で 500 として扱う
 * - フレームワーク移行時はこのファイルの参照側のみ差し替える
 *
 * 現状 controller 層から投げられうる想定内ドメイン例外:
 * - InvalidRevisionError       → 400
 * - InvalidDiffRangeError      → 400
 * - InvalidDiffPathError       → 400
 * - InvalidRepositoryPathError → 400
 * - NotAGitRepositoryError     → 404 (`repo` クエリが git リポジトリ外を指す)
 */

import {
  InvalidDiffPathError,
  InvalidDiffRangeError,
  InvalidRefsQueryError,
  InvalidRepositoryPathError,
  InvalidReviewCommentError,
  InvalidRevisionError,
  InvalidWorktreeNameError,
  NotAGitRepositoryError,
  UnknownWorktreeError,
} from '../domain/errors.js'
import { errorJsonResponse } from '../http/response.js'
import type { HttpResponse } from '../http/router.js'

/**
 * 例外を HTTP レスポンスにマッピングする。
 *
 * - 想定内のドメイン例外なら対応する HttpResponse を返す
 * - 想定外なら null を返す。呼び出し側で 500 にマップする責務を持つ
 */
export function mapDomainErrorToHttpResponse(err: unknown): HttpResponse | null {
  if (err instanceof InvalidRevisionError) {
    return errorJsonResponse(400, 'invalid_revision', err.message)
  }
  if (err instanceof InvalidDiffRangeError) {
    return errorJsonResponse(400, 'invalid_diff_range', err.message)
  }
  if (err instanceof InvalidDiffPathError) {
    return errorJsonResponse(400, 'invalid_diff_path', err.message)
  }
  if (err instanceof InvalidRefsQueryError) {
    return errorJsonResponse(400, 'invalid_refs_query', err.message)
  }
  if (err instanceof InvalidReviewCommentError) {
    return errorJsonResponse(400, 'invalid_review_comment', err.message)
  }
  if (err instanceof InvalidWorktreeNameError) {
    return errorJsonResponse(400, 'invalid_worktree_name', err.message)
  }
  if (err instanceof UnknownWorktreeError) {
    return errorJsonResponse(400, 'unknown_worktree', err.message)
  }
  if (err instanceof InvalidRepositoryPathError) {
    return errorJsonResponse(400, 'invalid_repository_path', err.message)
  }
  if (err instanceof NotAGitRepositoryError) {
    return errorJsonResponse(404, 'not_a_git_repository', err.message)
  }
  return null
}
