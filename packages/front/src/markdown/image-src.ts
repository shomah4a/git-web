/**
 * Markdown 内画像 src のリポジトリパス解決 (ADR 0062)。
 *
 * Markdown プレビューの <img src> はブラウザが SPA の URL 基準で解決してしまい
 * 404 になるため、md ファイルの位置を基準にリポジトリ内パスへ解決し、
 * /api/blob/raw への URL に書き換えるための純関数。
 */

/**
 * スキーム付き URL (http:, data:, ftp: など) の判定。
 * 許可リスト方式ではなく汎用検出とする。許可リスト外のスキームを相対パスと
 * 誤判定すると、壊れた /api/blob/raw URL への書き換えという現状より悪い挙動になるため。
 */
const SCHEME_PATTERN = /^[a-z][a-z0-9+.-]*:/i

/**
 * 画像 src をリポジトリルートからの相対パスへ解決する。
 *
 * @param src       Markdown レンダリング後の <img> の src 属性値
 * @param mdFileDir md ファイルのディレクトリ (リポジトリルート相対。ルート直下は空文字)
 * @returns 解決したリポジトリ内パス。書き換え対象外・解決不能の場合は null
 */
export function resolveImageSrc(src: string, mdFileDir: string): string | null {
  if (src === '') return null
  if (SCHEME_PATTERN.test(src)) return null
  if (src.startsWith('//')) return null
  if (src.startsWith('#')) return null

  const withoutQuery = stripQueryAndFragment(src)
  const decoded = tryDecode(withoutQuery)
  if (decoded === null) return null
  // 末尾スラッシュはディレクトリ参照でありファイルを指せないため書き換えない
  if (decoded.endsWith('/')) return null

  const base = decoded.startsWith('/') ? '' : mdFileDir
  const target = decoded.startsWith('/') ? decoded.substring(1) : decoded
  return normalizePath(base === '' ? target : `${base}/${target}`)
}

function stripQueryAndFragment(src: string): string {
  const queryIndex = src.indexOf('?')
  const fragmentIndex = src.indexOf('#')
  const cutIndex = Math.min(
    queryIndex >= 0 ? queryIndex : src.length,
    fragmentIndex >= 0 ? fragmentIndex : src.length,
  )
  return src.substring(0, cutIndex)
}

function tryDecode(src: string): string | null {
  try {
    return decodeURIComponent(src)
  } catch {
    // 不正な percent エンコードは解決を諦め、書き換えずに元の src を残す
    return null
  }
}

/**
 * `.` / `..` / 空セグメントを正規化する。
 * `..` がリポジトリルートを超える場合は null を返す。
 */
function normalizePath(path: string): string | null {
  const resolved: string[] = []
  for (const segment of path.split('/')) {
    if (segment === '' || segment === '.') continue
    if (segment === '..') {
      const popped = resolved.pop()
      if (popped === undefined) return null
      continue
    }
    resolved.push(segment)
  }
  if (resolved.length === 0) return null
  return resolved.join('/')
}
