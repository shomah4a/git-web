/**
 * 1 つのリポジトリに紐づく API ルートの組み立て。
 *
 * サーバーの起動 (listen や静的配信) からは独立しており、リポジトリの
 * worktree に束縛した client / service / handler だけを組み立てる。
 */

import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { appendFile, mkdir, readdir, readFile, realpath, stat } from 'node:fs/promises'
import { resolve } from 'node:path'
import { createCompositeBlobReader } from '../adapter/blob-reader-composite.js'
import { createJsonlReviewStore } from '../adapter/fs/jsonl-review-store.js'
import { createWorktreeBlobReader } from '../adapter/fs/worktree-blob-reader.js'
import { createCatFileBlobReader } from '../adapter/git/cat-file-blob-reader.js'
import type { CliGitClient } from '../adapter/git/cli-client.js'
import { WorktreeListClient } from '../adapter/git/worktree-list-client.js'
import { jsdiffParser } from '../adapter/jsdiff/parser.js'
import { nodeExecFile } from '../adapter/node-exec-file.js'
import { createBlobHandler } from '../controller/blob-controller.js'
import { createBlobRawHandler } from '../controller/blob-raw-controller.js'
import { createCommitsHandler } from '../controller/commits-controller.js'
import { createDiffFileHandler, createDiffFilesHandler } from '../controller/diff-controller.js'
import { createRefsHandler } from '../controller/refs-controller.js'
import { createRepoHandler } from '../controller/repo-controller.js'
import {
  createReviewCommitsHandler,
  createReviewCreateHandler,
  createReviewListHandler,
  createReviewResolveHandler,
} from '../controller/review-controller.js'
import { createTreeCommitsHandler } from '../controller/tree-commits-controller.js'
import { createTreeHandler } from '../controller/tree-controller.js'
import { createWorktreeHandler } from '../controller/worktree-controller.js'
import { createWorktreesListHandler } from '../controller/worktrees-list-controller.js'
import type { Route } from '../http/router.js'
import { createBlobService } from '../service/blob-service.js'
import { createCommitsService } from '../service/commits-service.js'
import { createDiffService } from '../service/diff-service.js'
import { createRefsService } from '../service/refs-service.js'
import { createReviewService } from '../service/review-service.js'
import { createTreeCommitsService } from '../service/tree-commits-service.js'
import { createTreeService } from '../service/tree-service.js'
import { createWorktreeService } from '../service/worktree-service.js'
import { createWorktreesListService } from '../service/worktrees-list-service.js'
import { createWorktreeClientsFactory } from './worktree-clients-factory.js'
import { createWorktreeContextResolver } from './worktree-context-resolver.js'

/**
 * repoRoot の worktree を default とする API ルートを組み立てる。
 *
 * - git は repoRoot のリポジトリ内を作業ディレクトリとする client
 * - default worktree が `git worktree list` に見つからない場合は例外を投げる
 */
export async function createRepositoryRoutes(
  git: CliGitClient,
  repoRoot: string,
): Promise<ReadonlyArray<Route>> {
  const refsService = createRefsService(git)

  // diff-service は rev ベースで worktree 概念と独立。default worktree (= 起動 cwd) の
  // blobReader で固定する (ADR 0055 §2: リビジョン指定経路は wt 対象外)。
  const worktreeReader = createWorktreeBlobReader(repoRoot, {
    realpath: (p) => realpath(p),
    readFile: (p) => readFile(p),
  })
  const catFileReader = createCatFileBlobReader(nodeExecFile, repoRoot)
  const blobReader = createCompositeBlobReader(worktreeReader, catFileReader)
  const diffService = createDiffService(git, jsdiffParser, blobReader)
  const blobService = createBlobService()

  const commitsService = createCommitsService(git)
  const treeService = createTreeService(git, git)
  const treeCommitsService = createTreeCommitsService()

  const worktreeService = createWorktreeService()

  const worktreeListClient = new WorktreeListClient(
    repoRoot,
    (file, args, opts) =>
      new Promise<{ stdout: string }>((resolveExec, reject) => {
        execFile(file, [...args], { cwd: opts.cwd, env: opts.env }, (err, stdout) => {
          if (err !== null) {
            reject(err instanceof Error ? err : new Error('git worktree list failed'))
            return
          }
          const text = typeof stdout === 'string' ? stdout : Buffer.from(stdout).toString('utf8')
          resolveExec({ stdout: text })
        })
      }),
  )
  // 起動時 cwd を realpath 解決し、default worktree の絶対パスとして使う
  const defaultWorktreePath = await realpath(repoRoot)

  // レビューコメント永続化 (ADR 0058)。レビューはリポジトリ単位の情報なので、
  // リンク worktree から起動しても **メイン worktree ルート** 直下に集約する。
  // 起動時に realpath 解決して固定する。git resolver は diff と同じ cwd の CliGitClient。
  const mainWorktreeRoot = await realpath(await git.mainWorktreeRoot())
  const reviewsDir = resolve(mainWorktreeRoot, '.git-web/reviews')
  const reviewStore = createJsonlReviewStore({
    reviewsDir,
    fs: {
      readFile: (p) => readFile(p, 'utf-8'),
      appendFile: (p, data) => appendFile(p, data),
      mkdir: (p) => mkdir(p, { recursive: true }).then(() => undefined),
      readdir: (p) => readdir(p),
    },
  })
  const reviewService = createReviewService({
    store: reviewStore,
    shaResolver: git,
    now: () => new Date(),
    // timestamp + ランダムサフィックス (ADR 0058: 同一ミリ秒衝突の緩和)
    newId: () => `${Date.now().toString()}-${randomUUID().slice(0, 8)}`,
  })
  const worktreesListService = createWorktreesListService({
    client: worktreeListClient,
    realpath: (p) => realpath(p),
    defaultWorktreePath,
  })
  const worktreeContextResolver = createWorktreeContextResolver({
    service: worktreesListService,
    defaultWorktreePath,
    now: () => Date.now(),
  })
  const worktreeClientsFactory = createWorktreeClientsFactory({
    stat: (p) => stat(p),
    realpath: (p) => realpath(p),
    readFile: (p) => readFile(p),
    execFile: nodeExecFile,
  })

  // 起動時 fail-fast: default worktree が porcelain に見つからないなら起動を止める
  await worktreeContextResolver.getDefault()

  return [
    { method: 'GET', path: '/api/repo', handler: createRepoHandler(git) },
    { method: 'GET', path: '/api/diff/files', handler: createDiffFilesHandler(diffService) },
    { method: 'GET', path: '/api/diff/file', handler: createDiffFileHandler(diffService) },
    { method: 'GET', path: '/api/refs', handler: createRefsHandler(refsService) },
    {
      method: 'GET',
      path: '/api/blob',
      handler: createBlobHandler({
        service: blobService,
        resolver: worktreeContextResolver,
        factory: worktreeClientsFactory,
      }),
    },
    {
      method: 'GET',
      path: '/api/blob/raw',
      handler: createBlobRawHandler({
        resolver: worktreeContextResolver,
        factory: worktreeClientsFactory,
      }),
    },
    { method: 'GET', path: '/api/tree', handler: createTreeHandler(treeService) },
    {
      method: 'GET',
      path: '/api/tree-commits',
      handler: createTreeCommitsHandler({
        service: treeCommitsService,
        resolver: worktreeContextResolver,
        factory: worktreeClientsFactory,
      }),
    },
    { method: 'GET', path: '/api/commits', handler: createCommitsHandler(commitsService) },
    {
      method: 'GET',
      path: '/api/worktree',
      handler: createWorktreeHandler({
        service: worktreeService,
        resolver: worktreeContextResolver,
        factory: worktreeClientsFactory,
      }),
    },
    {
      method: 'GET',
      path: '/api/worktrees',
      handler: createWorktreesListHandler(worktreesListService),
    },
    { method: 'GET', path: '/api/reviews', handler: createReviewListHandler(reviewService) },
    {
      method: 'GET',
      path: '/api/reviews/commits',
      handler: createReviewCommitsHandler(reviewService),
    },
    { method: 'POST', path: '/api/reviews', handler: createReviewCreateHandler(reviewService) },
    {
      method: 'POST',
      path: '/api/reviews/resolve',
      handler: createReviewResolveHandler(reviewService),
    },
  ]
}
