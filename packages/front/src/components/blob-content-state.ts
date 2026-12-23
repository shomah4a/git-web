import type { BlobDto } from '@git-web/common'
import { isImageExtension } from '@git-web/common'
import { buildBlobRawUrl } from '../api/blob-raw-url.js'
import type { HighlightedLines, Highlighter } from '../diff/highlighter/types.js'
import { renderMarkdown } from '../markdown/render.js'
import type { RepositoryTarget } from '../repository-target.js'

export type BlobContentState =
  | { readonly kind: 'loading' }
  | {
      readonly kind: 'success'
      readonly path: string
      readonly content: string
      readonly binary: boolean
      readonly language: string | null
      readonly lines: ReadonlyArray<string>
      readonly tokens: HighlightedLines | null
      readonly renderedMarkdown: string | null
    }
  | { readonly kind: 'image'; readonly rawUrl: string }
  | { readonly kind: 'binary'; readonly path: string }
  | { readonly kind: 'not-found' }
  | { readonly kind: 'error'; readonly message: string }

function extractFileName(path: string): string {
  const idx = path.lastIndexOf('/')
  return idx >= 0 ? path.substring(idx + 1) : path
}

/**
 * BlobDto を BlobContentState に変換する。
 *
 * @param target   閲覧対象リポジトリ
 * @param blob     取得済みの blob データ
 * @param path     ファイルパス
 * @param rev      リビジョン (worktree の場合は null)
 * @param highlighter  シンタックスハイライター
 * @param isCancelled  呼び出し元の世代チェック。true を返したら中断する
 * @param opts     追加コンテキスト。wt は対象 worktree 名 (default worktree の場合は null)
 */
export async function resolveBlobContent(
  target: RepositoryTarget,
  blob: BlobDto,
  path: string,
  rev: string | null,
  highlighter: Highlighter,
  isCancelled: () => boolean,
  opts?: { readonly wt: string | null },
): Promise<BlobContentState | null> {
  const wt = opts?.wt ?? null

  if (isImageExtension(path)) {
    return { kind: 'image', rawUrl: buildBlobRawUrl(path, { ...target, rev, wt }) }
  }

  if (blob.binary) {
    return { kind: 'binary', path: blob.path }
  }

  const lines = blob.content.split('\n')
  let tokens: HighlightedLines | null = null
  let renderedMarkdown: string | null = null

  if (blob.language !== null) {
    try {
      tokens = await highlighter.highlightFile(blob.content, blob.language)
    } catch {
      // トークン化失敗はプレーン fallback
    }
  }

  if (isCancelled()) return null

  const fileName = extractFileName(path).toLowerCase()
  if (fileName.endsWith('.md') || fileName.endsWith('.markdown')) {
    try {
      renderedMarkdown = await renderMarkdown(blob.content, 'blob-mermaid', {
        ...target,
        mdPath: path,
        rev,
        wt,
      })
    } catch {
      // レンダリング失敗はソース表示にフォールバック
    }
  }

  if (isCancelled()) return null

  return {
    kind: 'success',
    path: blob.path,
    content: blob.content,
    binary: blob.binary,
    language: blob.language,
    lines,
    tokens,
    renderedMarkdown,
  }
}
