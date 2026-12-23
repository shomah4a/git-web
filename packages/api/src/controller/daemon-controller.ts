/**
 * 常駐サーバーの稼働確認と停止の HTTP controller (ADR 0064)。
 */

import { jsonResponse } from '../http/response.js'
import type { Handler } from '../http/router.js'

/**
 * GET /api/health。git-web であることと、起動ごとに異なる識別子を返す。
 */
export function createHealthHandler(app: string, instanceId: string): Handler {
  return () => jsonResponse(200, { app, instanceId })
}

/**
 * POST /api/shutdown。応答を送り終えた後に shutdown を呼ぶ。
 */
export function createShutdownHandler(shutdown: () => void): Handler {
  return () => ({ ...jsonResponse(202, { ok: true }), afterResponse: shutdown })
}
