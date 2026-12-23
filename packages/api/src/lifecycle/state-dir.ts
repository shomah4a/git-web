import { isAbsolute, join } from 'node:path'

/**
 * git-web の状態 (ログなど) を置くディレクトリを解決する。
 *
 * 優先順:
 *   1. `XDG_STATE_HOME` が絶対パスなら `${XDG_STATE_HOME}/git-web`。XDG の仕様に従い
 *      相対パスは無視する。サーバーの cwd は起動元と異なり、別の場所を指してしまう
 *   2. Windows の場合 `LOCALAPPDATA` があれば `${LOCALAPPDATA}/git-web`
 *   3. fallback: `~/.local/state/git-web`
 */
export function resolveStateDir(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  home: string,
): string {
  const xdg = env['XDG_STATE_HOME']
  if (typeof xdg === 'string' && isAbsolute(xdg)) {
    return join(xdg, 'git-web')
  }
  if (platform === 'win32') {
    const localAppData = env['LOCALAPPDATA']
    if (typeof localAppData === 'string' && localAppData !== '') {
      return join(localAppData, 'git-web')
    }
  }
  return join(home, '.local', 'state', 'git-web')
}
