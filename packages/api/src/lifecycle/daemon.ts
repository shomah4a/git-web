/**
 * 常駐サーバーの起動と停止 (ADR 0064)。
 *
 * 通信、プロセス起動、時刻は DaemonIO として受け取る。Node への結線は
 * daemon-io-node.ts が担う。
 */

/** 既定の待ち受けポート。Linux の既定の ephemeral port の範囲外から選んでいる */
export const DEFAULT_PORT = 27906

/** 状態の変化を待つ最長時間 */
const WAIT_TIMEOUT_MS = 30_000

/** 確認の間隔。最初の値から倍にしていき、上限で頭打ちにする */
const INITIAL_INTERVAL_MS = 50
const MAX_INTERVAL_MS = 2_000

export type PortState =
  | { readonly kind: 'free' }
  /** instanceId は起動ごとに異なる */
  | { readonly kind: 'git-web'; readonly instanceId: string }
  /** git-web 以外のプログラムが応答した */
  | { readonly kind: 'occupied' }
  /** 接続が切れた、または応答がない。終了途中や起動直後の git-web の場合がある */
  | { readonly kind: 'unresponsive' }

export type ServerStatus =
  /** 動作中、または停止の依頼を受けて正常終了した */
  | { readonly kind: 'ok' }
  /** ポートを使用できずに終了した */
  | { readonly kind: 'port-conflict' }
  | { readonly kind: 'failed'; readonly reason: string }

export type SpawnedServer = {
  status(): ServerStatus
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
  const initial = await probeUntilResponsive(io, port)
  switch (initial.kind) {
    case 'free':
      return 'not-running'
    case 'occupied':
      throw new Error(`port ${port.toString()} is in use by another program`)
    case 'unresponsive':
      throw new Error(`port ${port.toString()} is in use, but the program is not responding`)
    case 'git-web':
      break
  }

  await io.requestShutdown(port)
  const stopped = await waitUntil(io, async () => {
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
 * 並行して実行された別の git web とポートを取り合った場合は、どちらの
 * サーバーでも git-web が応答すれば成功とする。
 */
export async function restartDaemon(io: DaemonIO, port: number): Promise<void> {
  await stopDaemon(io, port)

  let server = await io.spawnServer(port)
  const started = await waitUntil(io, async () => {
    // 起動したサーバーの状態は、ポートの確認より先に読む。後に読むと、確認の
    // 直後に終了した場合に、古いポートの状態と組み合わせて誤判定する
    const status = server.status()
    const state = await io.probe(port)
    if (state.kind === 'git-web') {
      return true
    }
    if (status.kind === 'failed') {
      throw new Error(`git-web server exited during startup: ${status.reason}`)
    }
    // ポートを取り合った相手も終了していれば、起動し直す
    if (status.kind === 'port-conflict' && state.kind === 'free') {
      server = await io.spawnServer(port)
    }
    return false
  })
  if (!started) {
    throw new Error('git-web server did not start in time')
  }
}

/**
 * ポートの状態を確認する。応答がない場合は、応答があるまで確認し直す。
 *
 * 並行して実行された別の git web がサーバーを再起動していると、終了途中の
 * サーバーに接続が切られるため、1 回の確認では判断できない。
 */
async function probeUntilResponsive(io: DaemonIO, port: number): Promise<PortState> {
  const latest: { state: PortState } = { state: { kind: 'unresponsive' } }
  await waitUntil(io, async () => {
    latest.state = await io.probe(port)
    return latest.state.kind !== 'unresponsive'
  })
  return latest.state
}

/**
 * isDone が true になるまで、間隔を倍にしながら確認する。
 * WAIT_TIMEOUT_MS を過ぎても true にならなければ false を返す。
 */
async function waitUntil(io: DaemonIO, isDone: () => Promise<boolean>): Promise<boolean> {
  const deadline = io.nowMs() + WAIT_TIMEOUT_MS
  let interval = INITIAL_INTERVAL_MS
  while (!(await isDone())) {
    const remaining = deadline - io.nowMs()
    if (remaining <= 0) {
      return false
    }
    await io.sleep(Math.min(interval, remaining))
    interval = Math.min(interval * 2, MAX_INTERVAL_MS)
  }
  return true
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
