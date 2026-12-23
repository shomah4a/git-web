/**
 * daemon.ts の DaemonIO を Node ランタイムに結線する (ADR 0064)。
 */

import { execFile, spawn } from 'node:child_process'
import { closeSync, mkdirSync, openSync } from 'node:fs'
import { request as httpRequest } from 'node:http'
import { homedir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import type { DaemonIO, PortState } from './daemon.js'
import { resolveStateDir } from './state-dir.js'

const HOST = '127.0.0.1'
const REQUEST_TIMEOUT_MS = 1_000
const MAX_RESPONSE_BYTES = 64 * 1024
const LOG_DIR_MODE = 0o700
const LOG_FILE_MODE = 0o600

/** health の応答で git-web であることを示す値 */
export const HEALTH_APP_NAME = 'git-web'

/**
 * サーバーのログファイルのパスを返す。
 */
export function resolveLogPath(port: number): string {
  const stateDir = resolveStateDir(process.env, process.platform, homedir())
  return join(stateDir, `server-${port.toString()}.log`)
}

/**
 * リポジトリに固有の環境変数 (GIT_DIR など) の名前を git に問い合わせる。
 */
export async function listRepositoryEnvNames(): Promise<ReadonlyArray<string>> {
  const { stdout } = await promisify(execFile)('git', ['rev-parse', '--local-env-vars'])
  return stdout.split('\n').filter((name) => name !== '')
}

/**
 * @param serverArgs サーバーを起動する Node の引数 (スクリプトのパスを含む)
 */
export function createNodeDaemonIO(serverArgs: ReadonlyArray<string>): DaemonIO {
  return {
    probe,
    requestShutdown,
    spawnServer: (port) => {
      const logPath = resolveLogPath(port)
      mkdirSync(join(logPath, '..'), { recursive: true, mode: LOG_DIR_MODE })
      const log = openSync(logPath, 'w', LOG_FILE_MODE)
      try {
        const child = spawn(process.execPath, [...serverArgs], {
          cwd: '/',
          detached: true,
          env: { ...process.env, PORT: port.toString() },
          stdio: ['ignore', log, log],
        })
        const status = { failed: false }
        child.once('error', () => {
          status.failed = true
        })
        child.once('exit', (code) => {
          status.failed = code !== 0
        })
        child.unref()
        return Promise.resolve({ hasFailed: () => status.failed })
      } finally {
        closeSync(log)
      }
    },
    sleep: (ms) => delay(ms),
    nowMs: () => performance.now(),
  }
}

async function probe(port: number): Promise<PortState> {
  let body: unknown
  try {
    const response = await send(port, 'GET', '/api/health')
    body = JSON.parse(response.body)
  } catch (err) {
    // 接続の拒否だけを「空き」とする。時限切れや JSON 以外の応答は、別の
    // プログラムが使用しているとみなす
    return isConnectionRefused(err) ? { kind: 'free' } : { kind: 'occupied' }
  }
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
        // ソケットの無通信時間ではなく、応答完了までの時限とする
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

function isConnectionRefused(err: unknown): boolean {
  return err instanceof Error && 'code' in err && err.code === 'ECONNREFUSED'
}
