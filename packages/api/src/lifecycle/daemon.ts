/**
 * 常駐サーバーの起動と停止 (ADR 0064)。
 *
 * 通信、プロセス起動、時刻は DaemonIO として受け取る。Node への結線は
 * daemon-io-node.ts が担う。
 */

/** 既定の待ち受けポート。Linux の既定の ephemeral port の範囲外から選んでいる */
export const DEFAULT_PORT = 27906

const POLL_INTERVAL_MS = 50
const STOP_TIMEOUT_MS = 5_000
const START_TIMEOUT_MS = 10_000

export type PortState =
  | { readonly kind: 'free' }
  /** instanceId は起動ごとに異なる */
  | { readonly kind: 'git-web'; readonly instanceId: string }
  /** 別のプログラムが使用中、または応答がない */
  | { readonly kind: 'occupied' }

export type SpawnedServer = {
  /** 起動に失敗して終了していれば true。停止の依頼による正常終了は含まない */
  hasFailed(): boolean
}

export type DaemonIO = {
  probe(port: number): Promise<PortState>
  requestShutdown(port: number): Promise<void>
  spawnServer(port: number): Promise<SpawnedServer>
  sleep(ms: number): Promise<void>
  /** 経過時間の計測に使う単調増加の時刻 [ms] */
  nowMs(): number
}

/**
 * port で動いている git-web を停止する。
 *
 * git-web 以外がポートを使用している場合は、何も止めずに例外を投げる。
 */
export async function stopDaemon(io: DaemonIO, port: number): Promise<'stopped' | 'not-running'> {
  const initial = await io.probe(port)
  if (initial.kind === 'free') {
    return 'not-running'
  }
  if (initial.kind === 'occupied') {
    throw new Error(
      `port ${port.toString()} is in use by another program, or git-web is not responding`,
    )
  }

  await io.requestShutdown(port)
  const stopped = await waitUntil(io, STOP_TIMEOUT_MS, async () => {
    const state = await io.probe(port)
    // 識別子が変わっていれば、並行して実行された別の git web が起動し直している
    return (
      state.kind === 'free' || (state.kind === 'git-web' && state.instanceId !== initial.instanceId)
    )
  })
  if (!stopped) {
    throw new Error(`git-web on port ${port.toString()} did not stop in time`)
  }
  return 'stopped'
}

/**
 * port で動いている git-web を停止し、新しいサーバーを起動する。
 * サーバーが応答できる状態になってから戻る。
 *
 * 並行して実行された別の git web が先にポートを取った場合、起動したサーバーは
 * 終了するが、git-web は応答するため成功として扱う。
 */
export async function restartDaemon(io: DaemonIO, port: number): Promise<void> {
  await stopDaemon(io, port)
  const server = await io.spawnServer(port)

  const outcome: { failed: boolean } = { failed: false }
  const finished = await waitUntil(io, START_TIMEOUT_MS, async () => {
    // 失敗の確認を先に行う。後にすると、確認の直前に失敗したサーバーの代わりに
    // 応答している git-web を見落とす
    const hasFailed = server.hasFailed()
    const state = await io.probe(port)
    if (state.kind === 'git-web') {
      return true
    }
    outcome.failed = hasFailed
    return hasFailed
  })
  if (outcome.failed) {
    throw new Error('git-web server exited during startup')
  }
  if (!finished) {
    throw new Error('git-web server did not start in time')
  }
}

async function waitUntil(
  io: DaemonIO,
  timeoutMs: number,
  isDone: () => Promise<boolean>,
): Promise<boolean> {
  const deadline = io.nowMs() + timeoutMs
  while (io.nowMs() < deadline) {
    if (await isDone()) {
      return true
    }
    await io.sleep(POLL_INTERVAL_MS)
  }
  return false
}

/**
 * リポジトリを開く画面の URL を作る。
 * `/` は符号化しなくてもクエリ内で使えるため、読みやすさのために残す。
 */
export function buildPageUrl(port: number, repoRoot: string): string {
  const repo = encodeURIComponent(repoRoot).replaceAll('%2F', '/')
  return `http://127.0.0.1:${port.toString()}/?repo=${repo}`
}

/**
 * 環境変数 PORT から待ち受けポートを読む。未指定なら DEFAULT_PORT。
 *
 * 起動と停止で同じサーバーを指す必要があるため、自動割当を意味する 0 は受け付けない。
 */
export function readPortFromEnv(env: NodeJS.ProcessEnv): number {
  const raw = env['PORT']
  if (raw === undefined || raw === '') {
    return DEFAULT_PORT
  }
  const port = /^\d+$/.test(raw) ? Number(raw) : Number.NaN
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`invalid PORT: ${raw} (expected 1-65535)`)
  }
  return port
}
