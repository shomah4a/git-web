import { describe, expect, it } from 'vitest'
import type { DaemonIO, PortState, ServerStatus } from './daemon.js'
import {
  buildPageUrl,
  DEFAULT_PORT,
  ensureDaemon,
  forceStopDaemon,
  isServerCommand,
  readPortFromEnv,
  restartDaemon,
  stopDaemon,
} from './daemon.js'

const PORT = 12345

type World = {
  state: PortState
  readonly events: string[]
  readonly io: DaemonIO
}

/**
 * 1 つのポートの状態を持つ仮想環境。時刻は sleep で進む。
 * 既定では、停止の依頼ですぐにポートが空き、起動ですぐに新しい git-web が応答する。
 */
function createWorld(
  initial: PortState,
  overrides: {
    readonly onShutdown?: (world: World) => void
    readonly onSpawn?: (world: World) => void
    readonly onSleep?: (world: World) => void
    readonly serverStatus?: ServerStatus
    /** forceKill が対象のプロセスを見つけるか */
    readonly killable?: boolean
  } = {},
): World {
  let now = 0
  const events: string[] = []
  const world: World = {
    state: initial,
    events,
    io: {
      probe: () => Promise.resolve(world.state),
      requestShutdown: () => {
        events.push('shutdown')
        const onShutdown = overrides.onShutdown ?? ((w) => (w.state = { kind: 'free' }))
        onShutdown(world)
        return Promise.resolve()
      },
      forceKill: () => {
        if (overrides.killable !== true) return Promise.resolve(false)
        events.push('force-kill')
        world.state = { kind: 'free' }
        return Promise.resolve(true)
      },
      spawnServer: (port) => {
        events.push(`spawn:${port.toString()}`)
        const onSpawn =
          overrides.onSpawn ?? ((w) => (w.state = { kind: 'git-web', instanceId: 'new' }))
        onSpawn(world)
        return Promise.resolve({
          status: () => overrides.serverStatus ?? { kind: 'ok' },
        })
      },
      sleep: (ms) => {
        now += ms
        overrides.onSleep?.(world)
        return Promise.resolve()
      },
      nowMs: () => now,
    },
  }
  return world
}

const RUNNING: PortState = { kind: 'git-web', instanceId: 'old' }
const FAILED: ServerStatus = { kind: 'failed', reason: 'exit code 1' }
const PORT_CONFLICT: ServerStatus = { kind: 'port-conflict' }
const keepState = (): void => undefined

describe('stopDaemon', () => {
  it('動いている git-web に停止を依頼しポートが空いたら stopped を返す', async () => {
    const world = createWorld(RUNNING)
    await expect(stopDaemon(world.io, PORT)).resolves.toBe('stopped')
    expect(world.events).toEqual(['shutdown'])
  })

  it('ポートが空いていれば何もせず not-running を返す', async () => {
    const world = createWorld({ kind: 'free' })
    await expect(stopDaemon(world.io, PORT)).resolves.toBe('not-running')
    expect(world.events).toEqual([])
  })

  it('別のプログラムが応答したら待たずに例外を投げ停止を依頼しない', async () => {
    const world = createWorld({ kind: 'occupied' })
    await expect(stopDaemon(world.io, PORT)).rejects.toThrow('in use by another program')
    expect(world.events).toEqual([])
    expect(world.io.nowMs()).toBe(0)
  })

  it('応答がなければ間隔を倍にしながら 30 秒確認してから例外を投げる', async () => {
    const checkedAt: number[] = []
    const world = createWorld(
      { kind: 'unresponsive' },
      { onSleep: (w) => checkedAt.push(w.io.nowMs()) },
    )
    await expect(stopDaemon(world.io, PORT)).rejects.toThrow('not responding')
    expect(checkedAt.slice(0, 8)).toEqual([50, 150, 350, 750, 1_550, 3_150, 5_150, 7_150])
    expect(checkedAt.at(-1)).toBe(30_000)
    expect(world.events).toEqual([])
  })

  it('確認し直す間にポートが空けば not-running を返す', async () => {
    const world = createWorld(
      { kind: 'unresponsive' },
      {
        onSleep: (w) => {
          if (w.io.nowMs() >= 20_000) w.state = { kind: 'free' }
        },
      },
    )
    await expect(stopDaemon(world.io, PORT)).resolves.toBe('not-running')
  })

  it('確認し直す間に git-web が応答すれば停止を依頼する', async () => {
    const world = createWorld(
      { kind: 'unresponsive' },
      {
        onSleep: (w) => {
          if (w.events.length === 0) w.state = RUNNING
        },
      },
    )
    await expect(stopDaemon(world.io, PORT)).resolves.toBe('stopped')
    expect(world.events).toEqual(['shutdown'])
  })

  it('依頼しても終了しなければタイムアウトして例外を投げる', async () => {
    const world = createWorld(RUNNING, { onShutdown: keepState })
    await expect(stopDaemon(world.io, PORT)).rejects.toThrow('did not stop in time')
    expect(world.io.nowMs()).toBe(30_000)
  })

  it('別の git-web に入れ替わっていれば停止したとみなす', async () => {
    const world = createWorld(RUNNING, {
      onShutdown: (w) => {
        w.state = { kind: 'git-web', instanceId: 'other' }
      },
    })
    await expect(stopDaemon(world.io, PORT)).resolves.toBe('stopped')
  })
})

describe('restartDaemon', () => {
  it('動いている git-web を停止してから新しいサーバーを起動する', async () => {
    const world = createWorld(RUNNING)
    await restartDaemon(world.io, PORT, stopDaemon)
    expect(world.events).toEqual(['shutdown', 'spawn:12345'])
    expect(world.state).toEqual({ kind: 'git-web', instanceId: 'new' })
  })

  it('別のプログラムがポートを使用中ならサーバーを起動しない', async () => {
    const world = createWorld({ kind: 'occupied' })
    await expect(restartDaemon(world.io, PORT, stopDaemon)).rejects.toThrow(
      'in use by another program',
    )
    expect(world.events).toEqual([])
  })

  it('サーバーが応答するまで待つ', async () => {
    const world = createWorld(
      { kind: 'free' },
      {
        onSpawn: keepState,
        onSleep: (w) => {
          if (w.io.nowMs() >= 1_000) w.state = { kind: 'git-web', instanceId: 'new' }
        },
      },
    )
    await restartDaemon(world.io, PORT, stopDaemon)
    expect(world.io.nowMs()).toBeGreaterThanOrEqual(1_000)
    expect(world.io.nowMs()).toBeLessThan(2_000)
  })

  it('起動したサーバーが異常終了したらタイムアウトを待たずに例外を投げる', async () => {
    const world = createWorld({ kind: 'free' }, { onSpawn: keepState, serverStatus: FAILED })
    await expect(restartDaemon(world.io, PORT, stopDaemon)).rejects.toThrow(
      'exited during startup: exit code 1',
    )
    expect(world.io.nowMs()).toBe(0)
  })

  it('起動したサーバーが終了しても別の git-web が応答していれば成功する', async () => {
    const world = createWorld({ kind: 'free' }, { serverStatus: FAILED })
    await expect(restartDaemon(world.io, PORT, stopDaemon)).resolves.toBe('started')
  })

  it('ポートの取り合いに負けても相手の git-web が応答すれば起動し直さない', async () => {
    const world = createWorld(
      { kind: 'free' },
      {
        serverStatus: PORT_CONFLICT,
        onSpawn: (w) => {
          w.state = { kind: 'unresponsive' }
        },
        onSleep: (w) => {
          w.state = { kind: 'git-web', instanceId: 'other' }
        },
      },
    )
    await restartDaemon(world.io, PORT, stopDaemon)
    expect(world.events).toEqual(['spawn:12345'])
  })

  it('ポートの取り合いに負けた後に相手も終了していれば起動し直す', async () => {
    const world = createWorld(
      { kind: 'free' },
      {
        serverStatus: PORT_CONFLICT,
        onSpawn: (w) => {
          if (w.events.length === 2) w.state = { kind: 'git-web', instanceId: 'new' }
        },
      },
    )
    await restartDaemon(world.io, PORT, stopDaemon)
    expect(world.events).toEqual(['spawn:12345', 'spawn:12345'])
  })

  it('サーバーが応答しないままタイムアウトしたら例外を投げる', async () => {
    const world = createWorld({ kind: 'free' }, { onSpawn: keepState })
    await expect(restartDaemon(world.io, PORT, stopDaemon)).rejects.toThrow('did not start in time')
    expect(world.io.nowMs()).toBe(30_000)
  })
})

describe('restartDaemon の戻り値', () => {
  it.each([
    ['動いていれば restarted', RUNNING, 'restarted'],
    ['動いていなければ started', { kind: 'free' }, 'started'],
  ] as const)('%s を返す', async (_label, state, expected) => {
    const world = createWorld(state)
    await expect(restartDaemon(world.io, PORT, stopDaemon)).resolves.toBe(expected)
  })
})

describe('ensureDaemon', () => {
  it('git-web が動いていれば起動も停止もせず reused を返す', async () => {
    const world = createWorld(RUNNING)
    await expect(ensureDaemon(world.io, PORT)).resolves.toBe('reused')
    expect(world.events).toEqual([])
  })

  it('ポートが空いていればサーバーを起動して started を返す', async () => {
    const world = createWorld({ kind: 'free' })
    await expect(ensureDaemon(world.io, PORT)).resolves.toBe('started')
    expect(world.events).toEqual(['spawn:12345'])
  })

  it('別のプログラムが使用中なら起動せず例外を投げる', async () => {
    const world = createWorld({ kind: 'occupied' })
    await expect(ensureDaemon(world.io, PORT)).rejects.toThrow('in use by another program')
    expect(world.events).toEqual([])
  })

  it('応答がなければ 30 秒待ってから --force を案内する例外を投げる', async () => {
    const world = createWorld({ kind: 'unresponsive' })
    await expect(ensureDaemon(world.io, PORT)).rejects.toThrow('git web --reboot --force')
    expect(world.io.nowMs()).toBe(30_000)
    expect(world.events).toEqual([])
  })

  it.each([
    ['git-web が応答すれば再利用する', RUNNING, 'reused'],
    ['ポートが空けば起動する', { kind: 'free' }, 'started'],
  ] as const)('応答を待つ間に%s', async (_label, next, expected) => {
    const world = createWorld(
      { kind: 'unresponsive' },
      {
        onSleep: (w) => {
          if (w.events.length === 0) w.state = next
        },
      },
    )
    await expect(ensureDaemon(world.io, PORT)).resolves.toBe(expected)
  })
})

describe('forceStopDaemon', () => {
  it('応答しない git-web を待たずに強制終了する', async () => {
    const world = createWorld({ kind: 'unresponsive' }, { killable: true })
    await expect(forceStopDaemon(world.io, PORT)).resolves.toBe('stopped')
    expect(world.events).toEqual(['force-kill'])
    expect(world.io.nowMs()).toBe(0)
  })

  it('対象のプロセスがなくポートが空いていれば not-running を返す', async () => {
    const world = createWorld({ kind: 'free' })
    await expect(forceStopDaemon(world.io, PORT)).resolves.toBe('not-running')
  })

  it('対象のプロセスがなく git-web が応答していれば --force なしの実行を案内する例外を投げる', async () => {
    const world = createWorld(RUNNING)
    await expect(forceStopDaemon(world.io, PORT)).rejects.toThrow('without --force')
    expect(world.events).toEqual([])
  })

  it.each([{ kind: 'occupied' }, { kind: 'unresponsive' }] as const)(
    '対象のプロセスがなくポートが $kind なら何も止めず例外を投げる',
    async (state) => {
      const world = createWorld(state)
      await expect(forceStopDaemon(world.io, PORT)).rejects.toThrow('no git-web process to kill')
      expect(world.events).toEqual([])
    },
  )

  it('restartDaemon に渡すと強制終了してから起動する', async () => {
    const world = createWorld({ kind: 'unresponsive' }, { killable: true })
    await restartDaemon(world.io, PORT, forceStopDaemon)
    expect(world.events).toEqual(['force-kill', 'spawn:12345'])
  })
})

describe('isServerCommand', () => {
  it.each([
    ['/usr/bin/node /opt/git-web/bin/git-web --serve=12345\n', true],
    ['/usr/bin/node /opt/my tools/bin/git-web --serve=12345', true],
    ['/usr/bin/node /opt/git-web/bin/git-web --serve=1234', false],
    ['/usr/bin/node /opt/git-web/bin/git-web --serve=123456', false],
    ['/usr/bin/node /opt/git-web/bin/git-web --kill', false],
    ['/usr/bin/node /opt/not-git-web --serve=12345', false],
    ['vim /opt/git-web/bin/git-web', false],
    ['[node] <defunct>', false],
    ['', false],
  ])('コマンドライン %j の判定は %s になる', (command, expected) => {
    expect(isServerCommand(command, PORT)).toBe(expected)
  })
})

describe('buildPageUrl', () => {
  it('記号と日本語を含むパスを URL から復元できる', () => {
    const root = '/home/u/日本語 a+b#c&d%20'
    const url = new URL(buildPageUrl(PORT, root))
    expect(url.origin).toBe('http://127.0.0.1:12345')
    expect(url.searchParams.get('repo')).toBe(root)
  })

  it('パスの区切りは符号化しない', () => {
    expect(buildPageUrl(PORT, '/home/u/repo')).toBe('http://127.0.0.1:12345/?repo=/home/u/repo')
  })
})

describe('readPortFromEnv', () => {
  it.each([
    [undefined, DEFAULT_PORT],
    ['', DEFAULT_PORT],
    ['1', 1],
    ['65535', 65535],
  ])('PORT が %s なら %s を返す', (raw, expected) => {
    expect(readPortFromEnv(raw === undefined ? {} : { PORT: raw })).toBe(expected)
  })

  it.each(['0', '65536', '-1', '80a', 'abc', '1.5'])('PORT が %s なら例外を投げる', (raw) => {
    expect(() => readPortFromEnv({ PORT: raw })).toThrow('invalid PORT')
  })
})
