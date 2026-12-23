import { describe, expect, it } from 'vitest'
import { InvalidRepositoryPathError } from '../domain/errors.js'
import type { Handler } from '../http/router.js'
import { dispatch } from '../http/router.js'
import type { RepositoryHandlers } from './repository-routes.js'
import { cacheRepositoryHandlers, createRepositoryRoutes } from './repository-routes.js'

/** どのリポジトリのどの handler が呼ばれたかを body で返す */
function fakeHandlers(repoRoot: string): RepositoryHandlers {
  const respond =
    (name: string): Handler =>
    () => ({ status: 200, body: `${repoRoot}:${name}` })
  return {
    repo: respond('repo'),
    diffFiles: respond('diffFiles'),
    diffFile: respond('diffFile'),
    refs: respond('refs'),
    blob: respond('blob'),
    blobRaw: respond('blobRaw'),
    tree: respond('tree'),
    treeCommits: respond('treeCommits'),
    commits: respond('commits'),
    worktree: respond('worktree'),
    worktrees: respond('worktrees'),
    reviewList: respond('reviewList'),
    reviewCommits: respond('reviewCommits'),
    reviewCreate: respond('reviewCreate'),
    reviewResolve: respond('reviewResolve'),
  }
}

async function request(method: string, url: string): Promise<unknown> {
  const routes = createRepositoryRoutes({
    resolveRoot: (path) => Promise.resolve(`root-of-${path}`),
    handlersFor: (repoRoot) => Promise.resolve(fakeHandlers(repoRoot)),
  })
  const handler = dispatch(routes, { method, url })
  if (handler === null) {
    throw new Error(`no route: ${method} ${url}`)
  }
  const response = await handler({ method, url })
  return response.body
}

describe('createRepositoryRoutes', () => {
  it('repo を指定すると解決したルートのリポジトリの handler を呼ぶ', async () => {
    expect(await request('GET', '/api/tree?repo=%2Fa%20b%2Bc&rev=HEAD')).toBe('root-of-/a b+c:tree')
  })

  it('repo を省略すると InvalidRepositoryPathError になる', async () => {
    await expect(request('GET', '/api/tree?rev=HEAD')).rejects.toBeInstanceOf(
      InvalidRepositoryPathError,
    )
  })

  it('同じパスの GET と POST を別の handler に振り分ける', async () => {
    expect(await request('GET', '/api/reviews?repo=/a')).toBe('root-of-/a:reviewList')
    expect(await request('POST', '/api/reviews?repo=/a')).toBe('root-of-/a:reviewCreate')
  })

  it.each(['', 'relative'])('repo が "%s" なら InvalidRepositoryPathError になる', async (repo) => {
    await expect(request('GET', `/api/repo?repo=${repo}`)).rejects.toBeInstanceOf(
      InvalidRepositoryPathError,
    )
  })
})

describe('cacheRepositoryHandlers', () => {
  it('同じリポジトリへの並行する要求では組み立てを 1 回だけ行う', async () => {
    const created: string[] = []
    const handlersFor = cacheRepositoryHandlers((repoRoot) => {
      created.push(repoRoot)
      return Promise.resolve(fakeHandlers(repoRoot))
    })

    const [first, second] = await Promise.all([handlersFor('/a'), handlersFor('/a')])
    await handlersFor('/b')

    expect(first).toBe(second)
    expect(created).toEqual(['/a', '/b'])
  })

  it('組み立てに失敗した後の要求では組み立て直す', async () => {
    let attempts = 0
    const handlersFor = cacheRepositoryHandlers((repoRoot) => {
      attempts += 1
      return attempts === 1
        ? Promise.reject(new Error('temporary failure'))
        : Promise.resolve(fakeHandlers(repoRoot))
    })

    await expect(handlersFor('/a')).rejects.toThrow('temporary failure')
    await expect(handlersFor('/a')).resolves.toBeDefined()
    expect(attempts).toBe(2)
  })
})
