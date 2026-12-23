/**
 * 1 つのリポジトリに紐づく API handler の組み立て。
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
import { CliGitClient } from '../adapter/git/cli-client.js'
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
import { createBlobService } from '../service/blob-service.js'
import { createCommitsService } from '../service/commits-service.js'
import { createDiffService } from '../service/diff-service.js'
import { createRefsService } from '../service/refs-service.js'
import { createReviewService } from '../service/review-service.js'
import { createTreeCommitsService } from '../service/tree-commits-service.js'
import { createTreeService } from '../service/tree-service.js'
import { createWorktreeService } from '../service/worktree-service.js'
import { createWorktreesListService } from '../service/worktrees-list-service.js'
import type { RepositoryHandlers } from './repository-routes.js'
import { createWorktreeClientsFactory } from './worktree-clients-factory.js'
import { createWorktreeContextResolver } from './worktree-context-resolver.js'

/**
 * repoRoot の worktree を default とする API handler を組み立てる。
 *
 * - repoRoot は作業ツリーのルートでなければならない。サブディレクトリを渡すと、
 *   ルート相対の path を受け取る git 操作が対象を見つけられない
 * - default worktree が `git worktree list` に見つからない場合は例外を投げる
 */
export async function createRepositoryHandlers(repoRoot: string): Promise<RepositoryHandlers> {
  const git = new CliGitClient(repoRoot)
  const refsService = createRefsService(git)

  // diff-service は rev ベースで worktree 概念と独立。default worktree (= repoRoot) の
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
  // repoRoot を realpath 解決し、default worktree の絶対パスとして使う
  const defaultWorktreePath = await realpath(repoRoot)

  // レビューコメント永続化 (ADR 0058)。レビューはリポジトリ単位の情報なので、
  // repoRoot がリンク worktree でも **メイン worktree ルート** 直下に集約する。
  // 組み立て時に realpath 解決して固定する。git resolver は diff と同じ CliGitClient。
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

  // fail-fast: default worktree が porcelain に見つからないなら組み立てを失敗させる
  await worktreeContextResolver.getDefault()

  return {
    repo: createRepoHandler(git),
    diffFiles: createDiffFilesHandler(diffService),
    diffFile: createDiffFileHandler(diffService),
    refs: createRefsHandler(refsService),
    blob: createBlobHandler({
      service: blobService,
      resolver: worktreeContextResolver,
      factory: worktreeClientsFactory,
    }),
    blobRaw: createBlobRawHandler({
      resolver: worktreeContextResolver,
      factory: worktreeClientsFactory,
    }),
    tree: createTreeHandler(treeService),
    treeCommits: createTreeCommitsHandler({
      service: treeCommitsService,
      resolver: worktreeContextResolver,
      factory: worktreeClientsFactory,
    }),
    commits: createCommitsHandler(commitsService),
    worktree: createWorktreeHandler({
      service: worktreeService,
      resolver: worktreeContextResolver,
      factory: worktreeClientsFactory,
    }),
    worktrees: createWorktreesListHandler(worktreesListService),
    reviewList: createReviewListHandler(reviewService),
    reviewCommits: createReviewCommitsHandler(reviewService),
    reviewCreate: createReviewCreateHandler(reviewService),
    reviewResolve: createReviewResolveHandler(reviewService),
  }
}
