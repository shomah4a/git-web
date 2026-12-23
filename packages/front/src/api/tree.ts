import type { TreeEntryDto, TreeResponseDto } from '@git-web/common'
import type { RepositoryTarget } from '../repository-target.js'
import { buildApiUrl } from './build-api-url.js'

/**
 * tree API 呼び出しのクライアント層 (ADR 0022)。
 *
 * 設計方針 (ADR 0010):
 * - レスポンスは unknown で受けて型ガードで narrow する (`as` 禁止)
 */

/**
 * GET /api/tree?rev=<rev>&path=<path> を呼んでツリーエントリを取得する。
 *
 * @param rev リビジョン。null の場合は worktree (rev キーを付けない)
 * @param path ディレクトリパス。空文字の場合はルート (path キーを付けない)
 */
export async function fetchTree(
  target: RepositoryTarget,
  rev: string | null,
  path: string,
): Promise<ReadonlyArray<TreeEntryDto>> {
  const url = buildApiUrl(target, '/api/tree', { rev, path: path === '' ? null : path })
  const response = await fetch(url)
  if (!response.ok) {
    throw new Error(`/api/tree returned HTTP ${response.status.toString()}`)
  }
  const data: unknown = await response.json()
  if (!isTreeResponseDto(data)) {
    throw new Error('/api/tree returned unexpected body shape')
  }
  return data.entries
}

// ---------- 型ガード ----------

function isTreeEntryDto(value: unknown): value is TreeEntryDto {
  if (typeof value !== 'object' || value === null) return false
  if (!('name' in value) || typeof value.name !== 'string') return false
  if (!('path' in value) || typeof value.path !== 'string') return false
  if (!('type' in value)) return false
  if (!('status' in value)) return false
  if (!('mode' in value)) return false
  if (!('size' in value)) return false
  const t = value.type
  if (t !== 'blob' && t !== 'tree') return false
  const s = value.status
  if (s !== null && s !== 'added' && s !== 'modified' && s !== 'deleted' && s !== 'untracked')
    return false
  const m = value.mode
  if (m !== null && typeof m !== 'string') return false
  const sz = value.size
  if (sz !== null && typeof sz !== 'number') return false
  return true
}

function isTreeResponseDto(value: unknown): value is TreeResponseDto {
  if (typeof value !== 'object' || value === null) return false
  if (!('entries' in value) || !Array.isArray(value.entries)) return false
  return value.entries.every((e: unknown) => isTreeEntryDto(e))
}
