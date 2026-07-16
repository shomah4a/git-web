/**
 * /api/blob/raw の URL 構築 (ADR 0062)。
 *
 * 画像ファイルの直接表示と Markdown プレビュー内画像の両方で使う。
 * URL 構築ロジックの二重化を防ぐため 1 関数に統一する。
 */

export type BlobRawUrlContext = {
  /** リビジョン。null / 空文字の場合は worktree (rev キーを付けない) */
  readonly rev: string | null
  /** 対象 worktree 名 (ADR 0055)。null / 空文字の場合は default worktree */
  readonly wt: string | null
}

/**
 * GET /api/blob/raw?path=<path>&rev=<rev>&wt=<wt> の URL を組み立てる。
 */
export function buildBlobRawUrl(path: string, context: BlobRawUrlContext): string {
  const params = new URLSearchParams()
  params.set('path', path)
  if (context.rev !== null && context.rev !== '') {
    params.set('rev', context.rev)
  }
  if (context.wt !== null && context.wt !== '') {
    params.set('wt', context.wt)
  }
  return `/api/blob/raw?${params.toString()}`
}
