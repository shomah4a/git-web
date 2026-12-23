import { execFile } from 'node:child_process'
import type { ExecFileFn } from './git/cat-file-blob-reader.js'

/**
 * execFile の非ゼロ終了を表現する Error ラッパ。
 *
 * 元の ExecFileException を mutate せず cause として保持し、adapter の
 * `isBlobNotFoundError` が必要とする `code` / `stderr` を自前のプロパティ
 * として露出する。
 */
class ExecFileFailure extends Error {
  readonly code: number | string | undefined
  readonly stderr: Buffer

  constructor(original: Error, code: number | string | undefined, stderr: Buffer) {
    super(original.message, { cause: original })
    this.name = 'ExecFileFailure'
    this.code = code
    this.stderr = stderr
  }
}

/**
 * node:child_process.execFile をラップして
 * `git cat-file blob` が必要とする Buffer 返却型に揃える。
 *
 * promisify(execFile) の default overload は stdout: string を返すため、
 * encoding: 'buffer' オプションを指定したときの戻り値型を直接取り出せない。
 * ここでは Node の callback 形式を Promise でくるみ直して ExecFileFn
 * シグネチャに合わせる。
 *
 * 非ゼロ終了時は元の ExecFileException を mutate せず、ExecFileFailure に
 * ラップしてから reject する。元例外は `cause` に保持する。
 */
export const nodeExecFile: ExecFileFn = (file, args, options) =>
  new Promise((resolve, reject) => {
    execFile(file, [...args], { ...options }, (err, stdout, stderr) => {
      const stdoutBuf = Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout, 'utf8')
      const stderrBuf = Buffer.isBuffer(stderr) ? stderr : Buffer.from(stderr, 'utf8')
      if (err !== null) {
        // err は Node の ExecFileException。code は number (exit code) か
        // string ('ENOENT' 等の systemd error) のいずれかを取る。
        const rawCode = 'code' in err ? err.code : undefined
        const code =
          typeof rawCode === 'number' || typeof rawCode === 'string' ? rawCode : undefined
        reject(new ExecFileFailure(err, code, stderrBuf))
        return
      }
      resolve({ stdout: stdoutBuf, stderr: stderrBuf })
    })
  })
