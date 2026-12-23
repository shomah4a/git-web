/**
 * daemon.ts の DaemonIO を Node ランタイムに結線する (ADR 0064 / 0065)。
 */

import { execFile, spawn } from 'node:child_process'
import {
  chmodSync,
  closeSync,
  fchmodSync,
  fstatSync,
  ftruncateSync,
  mkdirSync,
  openSync,
  writeFileSync,
} from 'node:fs'
import { readFile } from 'node:fs/promises'
import { request as httpRequest } from 'node:http'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import process from 'node:process'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import type { DaemonIO, PortState, ServerStatus } from './daemon.js'
import { buildServeOption, isServerCommand } from './daemon.js'
import { resolveStateDir } from './state-dir.js'

const HOST = '127.0.0.1'
const REQUEST_TIMEOUT_MS = 5_000
const MAX_RESPONSE_BYTES = 64 * 1024
const STATE_DIR_MODE = 0o700
const STATE_FILE_MODE = 0o600
const MAX_LOG_BYTES = 1024 * 1024

/** ポートを使用できずに終了したことを示す、サーバーの終了コード */
export const PORT_CONFLICT_EXIT_CODE = 75

/** health の応答で git-web であることを示す値 */
export const HEALTH_APP_NAME = 'git-web'

/**
 * サーバーのログファイルのパスを返す。
 */
export function resolveLogPath(port: number): string {
  return resolveServerFilePath(port, 'log')
}

function resolveServerFilePath(port: number, extension: string): string {
  const stateDir = resolveStateDir(process.env, process.platform, homedir())
  return join(stateDir, `server-${port.toString()}.${extension}`)
}

/**
 * 待ち受けを始めたサーバーの PID を、強制終了のために記録する (ADR 0065)。
 *
 * 待ち受けを始めた直後に同期で書く。非同期にすると、記録する前に health へ
 * 応答し、起動が完了したように見えても強制終了できない時間ができる。
 */
export function recordServerPid(port: number, pid: number): void {
  writeFileSync(resolveServerFilePath(port, 'pid'), `${pid.toString()}\n`, {
    mode: STATE_FILE_MODE,
  })
}

/**
 * リポジトリに固有の環境変数 (GIT_DIR など) の名前を git に問い合わせる。
 */
export async function listRepositoryEnvNames(): Promise<ReadonlyArray<string>> {
  const { stdout } = await promisify(execFile)('git', ['rev-parse', '--local-env-vars'])
  return stdout.split('\n').filter((name) => name !== '')
}

/**
 * @param scriptPath サーバーとしても動作する bin/git-web のパス
 */
export function createNodeDaemonIO(scriptPath: string): DaemonIO {
  return {
    probe,
    requestShutdown,
    forceKill,
    spawnServer: (port) => {
      const log = openLog(resolveLogPath(port))
      try {
        const child = spawn(process.execPath, [scriptPath, buildServeOption(port)], {
          cwd: '/',
          detached: true,
          stdio: ['ignore', log, log],
        })
        const current: { status: ServerStatus } = { status: { kind: 'ok' } }
        child.once('error', (err) => {
          current.status = { kind: 'failed', reason: err.message }
        })
        child.once('exit', (code, signal) => {
          current.status = toServerStatus(code, signal)
        })
        child.unref()
        return Promise.resolve({ status: () => current.status })
      } finally {
        closeSync(log)
      }
    },
    sleep: (ms) => delay(ms),
    nowMs: () => performance.now(),
  }
}

function toServerStatus(code: number | null, signal: NodeJS.Signals | null): ServerStatus {
  if (code === 0) {
    return { kind: 'ok' }
  }
  if (code === PORT_CONFLICT_EXIT_CODE) {
    return { kind: 'port-conflict' }
  }
  return { kind: 'failed', reason: signal ?? `exit code ${String(code)}` }
}

/**
 * ログファイルを追記用に開く。
 *
 * 並行して起動したサーバーが同じファイルに書いても、互いの出力を壊さないよう
 * 追記にする。際限なく増えないよう、上限を超えていれば空にしてから使う。
 */
function openLog(logPath: string): number {
  const logDir = dirname(logPath)
  mkdirSync(logDir, { recursive: true })
  // 作成時の mode は既存のディレクトリやファイルには適用されないため、明示的に設定する
  chmodSync(logDir, STATE_DIR_MODE)
  const log = openSync(logPath, 'a', STATE_FILE_MODE)
  fchmodSync(log, STATE_FILE_MODE)
  if (fstatSync(log).size > MAX_LOG_BYTES) {
    ftruncateSync(log)
  }
  return log
}

async function forceKill(port: number): Promise<boolean> {
  const pid = await readServerPid(port)
  if (pid === null) {
    return false
  }
  // PID が別のプロセスに再利用されている場合があるため、止める直前に確認する
  if (!isServerCommand(await readProcessCommand(pid), port)) {
    return false
  }
  try {
    process.kill(pid, 'SIGKILL')
  } catch (err) {
    // 確認した直後に終了していた
    if (err instanceof Error && 'code' in err && err.code === 'ESRCH') {
      return false
    }
    throw err
  }
  return true
}

/** 記録がないか、PID として読めなければ null を返す */
async function readServerPid(port: number): Promise<number | null> {
  let content: string
  try {
    content = await readFile(resolveServerFilePath(port, 'pid'), 'utf8')
  } catch (err) {
    if (err instanceof Error && 'code' in err && err.code === 'ENOENT') {
      return null
    }
    throw err
  }
  const pid = Number(content.trim())
  // 1 以下は init やプロセスグループを指すため、サーバーの PID ではありえない
  return Number.isInteger(pid) && pid > 1 ? pid : null
}

/** プロセスのコマンドラインを返す。プロセスが存在しなければ空文字を返す */
async function readProcessCommand(pid: number): Promise<string> {
  try {
    // -ww は、端末の幅で表示を切り詰めさせないための指定
    const args = ['-ww', '-o', 'args=', '-p', pid.toString()]
    return (await promisify(execFile)('ps', args)).stdout
  } catch (err) {
    // ps は該当するプロセスがないとき 1 で終了する
    if (err instanceof Error && 'code' in err && err.code === 1) {
      return ''
    }
    throw err
  }
}

async function probe(port: number): Promise<PortState> {
  let responseBody: string
  try {
    responseBody = (await send(port, 'GET', '/api/health')).body
  } catch (err) {
    return classifyRequestError(err)
  }
  const body = parseJson(responseBody)
  if (
    typeof body === 'object' &&
    body !== null &&
    'app' in body &&
    body.app === HEALTH_APP_NAME &&
    'instanceId' in body &&
    typeof body.instanceId === 'string'
  ) {
    return { kind: 'git-web', instanceId: body.instanceId }
  }
  return { kind: 'occupied' }
}

async function requestShutdown(port: number): Promise<void> {
  let status: number
  try {
    status = (await send(port, 'POST', '/api/shutdown')).status
  } catch {
    // 応答の途中でサーバーが終了すると接続エラーになる。停止したかどうかは
    // 呼び出し側がポートの状態で確認するため、ここでは無視してよい
    return
  }
  if (status !== 202) {
    throw new Error(`git-web refused to stop: HTTP ${status.toString()}`)
  }
}

function send(
  port: number,
  method: string,
  path: string,
): Promise<{ readonly status: number; readonly body: string }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        host: HOST,
        port,
        method,
        path,
        // 接続を使い回すと、停止したサーバーへの接続が残る
        agent: false,
        headers: { origin: `http://${HOST}:${port.toString()}` },
        // ソケットの無通信時間ではなく、応答完了までのタイムアウトとする
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      },
      (res) => {
        const chunks: Buffer[] = []
        let size = 0
        res.on('data', (chunk: Buffer) => {
          size += chunk.length
          if (size > MAX_RESPONSE_BYTES) {
            req.destroy(new Error('response too large'))
            return
          }
          chunks.push(chunk)
        })
        res.once('error', reject)
        res.once('end', () => {
          resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') })
        })
      },
    )
    req.once('error', reject)
    req.end()
  })
}

/**
 * 接続の拒否は空き、HTTP として解釈できない応答は別のプログラム、
 * それ以外 (切断やタイムアウト) は応答なしとみなす。
 */
function classifyRequestError(err: unknown): PortState {
  const code = err instanceof Error && 'code' in err ? err.code : undefined
  if (code === 'ECONNREFUSED') {
    return { kind: 'free' }
  }
  if (typeof code === 'string' && code.startsWith('HPE_')) {
    return { kind: 'occupied' }
  }
  return { kind: 'unresponsive' }
}

/** JSON として解釈できなければ null を返す */
function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    // git-web の応答ではないことだけが分かればよく、内容は使わない
    return null
  }
}
