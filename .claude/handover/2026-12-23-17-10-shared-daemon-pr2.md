# 常駐サーバー化 PR 2: API の対象リポジトリを `repo` クエリで受け取る

## セッション概要

全 API が `?repo=<絶対パス>` で対象リポジトリを受け取るようにした (ADR 0063、
ブランチ `feat/repo-parameter`)。省略時は起動時 cwd のリポジトリを対象とするため、
既存の画面と起動方法はそのまま動く。

- `packages/api/src/lifecycle/repository-routes.ts`: ルート表、`repo` による振り分け、
  リポジトリ別 handler の保持
- `packages/api/src/lifecycle/repository-handlers.ts`: 1 リポジトリ分の handler の組み立て
  (PR 1 の `createRepositoryRoutes` の中身)
- `packages/api/src/lifecycle/repository-root.ts`: パスから作業ツリーのルートを解決
- `packages/api/src/http/server.ts`: `Sec-Fetch-Site` / `Sec-Fetch-Dest` / `Sec-Fetch-Mode` の検査

注意点:

- `/api/*` に `<img>` で読み込む API を増やすときは `IMAGE_API_PATHS` への追加が必要。
  その API が実行する git コマンドで、設定内のコマンドが動かないことも確認する
- `repoRoot()` の `safe.bareRepository=explicit` と、raw 用 `cat-file` の
  `GIT_NO_LAZY_FETCH=1` は防御のための指定なので外さない
- サブディレクトリで起動すると diff が 404 になる不具合はこの変更で解消した

## TODO

- PR 3: front の全 API 呼び出しと画面遷移で `repo` を引き継ぐ。`/?repo=...` への外部リンクは
  確認なしで開く (ADR 0063 の残るリスクとして受け入れ済み)
- PR 4: 常駐化と `--kill` (ポート 27906 固定、実行のたびに再起動)。PR 5: レジストリ削除
- ブラウザでの SVG 表示が未確認。JPG / PNG は確認済み。表示されない場合は
  `/api/blob/raw` の `Content-Security-Policy: sandbox` を疑う
- リポジトリの解決に失敗した原因 (権限不足など) はすべて 404 になり、ログに残らない
- サブモジュールは従来から対象外。`repo` で指定すると 500 になる
