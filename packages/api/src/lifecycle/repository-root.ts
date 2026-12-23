/**
 * 任意のパスから、それを含む作業ツリーのルートを求める (ADR 0063)。
 */

import { realpath } from 'node:fs/promises'
import { CliGitClient } from '../adapter/git/cli-client.js'
import { NotAGitRepositoryError } from '../domain/errors.js'

/**
 * path を含む作業ツリーのルートを realpath 解決して返す。
 *
 * 存在しないパス、リポジトリ外、bare リポジトリはいずれも
 * NotAGitRepositoryError とし、元の例外は cause に保持する。
 */
export async function resolveRepositoryRoot(path: string): Promise<string> {
  try {
    return await realpath(await new CliGitClient(path).repoRoot())
  } catch (err) {
    throw new NotAGitRepositoryError(path, { cause: err })
  }
}
