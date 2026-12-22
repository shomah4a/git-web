# 常駐サーバー化 PR 1: リポジトリ単位のルート組み立てを分離

## セッション概要

リポジトリごとに起動しているサーバーを、バックグラウンドの 1 プロセスに集約し、
リポジトリのパスを `repo` クエリで受け取る構成へ変える。5 つの PR に分割し、
PR 1 (挙動変更なしのリファクタリング) を実装した (ブランチ `refactor/repository-routes`)。

- `packages/api/src/lifecycle/repository-routes.ts`: `start()` から client / service /
  handler の組み立てを切り出した
- `packages/api/src/adapter/node-exec-file.ts`: Buffer を返す execFile ラッパーを移動
- `packages/api/src/repository-routes-integration.test.ts`: 全ルートの統合テスト 15 件
- 計画と評価: main 側 `.claude/tmp/2026-12-22_shared-daemon*.md` (コミット対象外)

決定事項:

- ポートは 27906 固定。`git web` は実行のたびに再起動し、`git web --kill` で停止する
- `repo` は任意の絶対パスを受け付け、git リポジトリ外は 404
- `/api/*` は `Sec-Fetch-Site: same-origin` のみ許可。待ち受けは 127.0.0.1 のみ
- `repo` の解決では `safe.bareRepository=explicit` が必須。ないと clone したリポジトリ内の
  bare 形式ディレクトリを指定され、設定内のコマンドが実行される

## TODO

- PR 1 のリリース後に PR 2 (api の `repo` 受け取りと ADR 0063) へ着手する。以降は
  PR 3 (front の引き継ぎ)、PR 4 (常駐化と `--kill`)、PR 5 (レジストリ削除)
- 既存の不具合: サブディレクトリで起動すると `/api/diff/file` が 404 になり、ツリーと
  履歴もサブディレクトリ基準になる。PR 2 でパスを toplevel に正規化して扱う
- Node 26 には corepack が同梱されない。`./bin/pnpm` の実行には別途導入が必要
- 未ビルドの checkout では `make check` の lint が失敗する。先に `./bin/pnpm build` を実行する
