/**
 * /api/blob/raw の URL 構築 (ADR 0062)。
 *
 * 画像ファイルの直接表示と Markdown プレビュー内画像の両方で使う。
 * URL 構築ロジックの二重化を防ぐため 1 関数に統一する。
 */

import type { RepositoryTarget } from '../repository-target.js'
import { buildApiUrl } from './build-api-url.js'

export type BlobRawUrlContext = RepositoryTarget & {
  /** リビジョン。null / 空文字の場合は worktree (rev キーを付けない) */
  readonly rev: string | null
  /** 対象 worktree 名 (ADR 0055)。null / 空文字の場合は default worktree */
  readonly wt: string | null
}

/**
 * GET /api/blob/raw?path=<path>&rev=<rev>&wt=<wt> の URL を組み立てる。
 */
export function buildBlobRawUrl(path: string, context: BlobRawUrlContext): string {
  return buildApiUrl(context, '/api/blob/raw', {
    path,
    rev: context.rev === '' ? null : context.rev,
    wt: context.wt === '' ? null : context.wt,
  })
}
