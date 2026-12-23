/**
 * `repo` クエリ値のバリデーション (ADR 0063)。
 *
 * 形式だけを検証する。git リポジトリかどうかの判定は、ルートの解決時に行う。
 */

import { isAbsolute } from 'node:path'
import { InvalidRepositoryPathError } from './errors.js'

const MAX_PATH_LENGTH = 4096

/**
 * リポジトリのパスを検証して返す。
 *
 * 拒否する形式:
 * - 空文字列
 * - 4096 文字超
 * - 相対パス
 * - 制御文字 (U+0000〜U+001F, U+007F) を含む
 */
export function parseRepositoryPath(input: string): string {
  if (input === '') {
    throw new InvalidRepositoryPathError(input, 'empty path')
  }
  if (input.length > MAX_PATH_LENGTH) {
    throw new InvalidRepositoryPathError(input, 'path too long')
  }
  if (!isAbsolute(input)) {
    throw new InvalidRepositoryPathError(input, 'not an absolute path')
  }
  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i)
    if (code < 0x20 || code === 0x7f) {
      throw new InvalidRepositoryPathError(input, 'contains control character')
    }
  }
  return input
}
