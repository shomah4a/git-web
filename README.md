# git-web

ローカルで動く git リポジトリビューア。`git web` として呼び出して、ブラウザで diff やディレクトリツリーを閲覧できる。

## 主な機能

- **Worktree**: 作業ディレクトリの状態をテーブル表示
- **Tree**: 任意リビジョンのディレクトリツリー表示（ブランチ/タグ選択、README 自動表示）
- **Blob**: ファイル内容表示（Shiki によるシンタックスハイライト、Markdown/Mermaid レンダリング）
- **Diff**: 任意の 2 リビジョン間の差分を Split View で表示（シンタックスハイライト付き）
- **レビューコメント**: diff view で行にコメントを付け、リポジトリ内 (`.git-web/reviews/`) に保存。外部 agent (Claude Code) が同梱スキルで読み取れる

## 構成

monorepo (pnpm workspace) 3 パッケージ + ローカル pnpm ラッパー:

| パス              | 役割                                                |
| ----------------- | --------------------------------------------------- |
| `packages/common` | API ⇄ フロント間で共有する TypeScript 型定義        |
| `packages/api`    | `node:http` + 自前ルーターによる薄い HTTP サーバー  |
| `packages/front`  | Vue 3 + Vite の SPA                                 |
| `bin/pnpm`        | リポジトリローカル pnpm ラッパー (corepack 経由)    |
| `bin/git-web`     | エントリスクリプト、api 起動 + ブラウザ自動オープン |
| `docs/adr/`       | アーキテクチャ決定記録                              |
| `claude/skills/`  | git-web 利用者向け同梱スキル (Claude Code 連携)     |
| `.claude/rules/`  | 開発プロセス / パッケージ管理ルール                 |

技術選定の根拠は `docs/adr/` を参照してください。

## 必要環境

- Node.js 22 以上（corepack 同梱）
- git CLI 2.45 以上（これより古いと、リポジトリの設定に仕込まれたコマンドの実行を防ぐ仕組みの一部が働きません。ADR 0063 参照）
- 動作確認環境: Linux / WSL2。macOS は未検証だが動くはず。Windows ネイティブは対象外。

## セットアップ

```
./bin/pnpm install
./bin/pnpm check
```

`./bin/pnpm` はリポジトリローカルの pnpm ラッパーで、`package.json` の `packageManager` フィールドで指定されたバージョンを corepack 経由で `.corepack/` にキャッシュして実行します。システムやユーザーホームを汚しません。

`./bin/pnpm check` は以下を一括実行します:

- `eslint` による lint
- `prettier --check` によるフォーマット検査
- 各パッケージの build (`tsc -b` / `vite build`)
- 各パッケージの typecheck (`tsc --noEmit` / `vue-tsc --noEmit`)
- 各パッケージの `vitest run`

## 起動

ビルド済みであれば以下で起動します。

```
./bin/pnpm build
./bin/git-web
```

実行したリポジトリをブラウザで開きます。サーバーは全リポジトリで 1 つで、バックグラウンドで動きます（ADR 0064 参照）。動いていなければ起動し、動いていればそのまま使います。

```
git-web server started (run "git web --kill" to stop)
git-web: http://127.0.0.1:27906/?repo=/home/user/some-repo
```

| コマンド           | 動作                                       |
| ------------------ | ------------------------------------------ |
| `git web`          | リポジトリを開く（必要ならサーバーを起動） |
| `git web --reboot` | サーバーを再起動してからリポジトリを開く   |
| `git web --kill`   | サーバーを停止する                         |

git-web を更新・再ビルドした後や、表示がおかしいときは `--reboot` を使ってください。再ビルドしただけでは、古い API と新しい画面が混在します。

サーバーが応答せず `--reboot` や `--kill` が失敗する場合は、`--force`（`-f`）を付けると強制終了します（ADR 0065 参照）。

別のリポジトリを開くには、そのリポジトリで実行するか、URL の `repo` クエリに絶対パスを指定します（ADR 0063 参照）。

ポートは 27906 です。変更する場合は `PORT` 環境変数を指定します。停止するときも同じ値を指定してください。

```
PORT=28000 ./bin/git-web
PORT=28000 ./bin/git-web --kill
```

`PORT` が他の用途で設定されている環境でも、そのポートで起動します。

サーバーのログは `$XDG_STATE_HOME/git-web/server-<ポート>.log`（デフォルト `~/.local/state/git-web/`）に出力されます。

以前のバージョン（リポジトリごとにサーバーを起動する方式）のサーバーが動いている場合は、起動した端末で停止してください。`--kill` では停止しません。

### 接続の制限

`127.0.0.1` だけで待ち受けます。加えて、ブラウザが送る `Sec-Fetch-Site` ヘッダを見て、git-web の画面以外を発信元とするリクエストを 403 で拒否します（ADR 0063 参照）。次の開き方をすると 403 になるので、`git web` を実行するか、画面の URL をアドレスバーに入力して開いてください。

- 他のサイト上のリンクや iframe から開く
- `/api/...` の URL をアドレスバーに直接入力する
- git-web に表示された画像を別タブで開く

### `git web` として呼び出す

`git` は PATH 上の `git-foo` コマンドを `git foo` として呼び出せる仕組みを持っています。これを利用するには、`bin/git-web` を PATH の通った場所に置きます。

```
ln -s "$(pwd)/bin/git-web" ~/.local/bin/git-web
```

その後、任意の git リポジトリで:

```
cd /path/to/your-repo
git web
```

## 開発

### Makefile (人間用)

よく使うコマンドは Makefile にまとめています。

```
make help      # 一覧
make install   # 依存インストール
make test      # 全パッケージのテスト
make lint      # lint
make fmt       # フォーマット適用
make fmt-check # フォーマット検査
make typecheck # 型チェック
make check     # lint + fmt-check + build + typecheck + test
make serve     # ビルド後 ./bin/git-web --reboot を実行 (停止は ./bin/git-web --kill)
make clean     # ビルド成果物とローカルキャッシュを削除
```

### 開発時 (dev サーバー + API)

> 現在、この手順では `/api` が 403 になり動作しません。api サーバーの Host 検査が dev サーバーのポートを許可しないためです。`make serve` を使ってください。

front は Vite の dev サーバーから起動し、`/api` リクエストは 127.0.0.1:27906 の api サーバーにプロキシされます（`vite.config.ts` の proxy 設定）。

```
# 事前にビルド (common + api が必要)
./bin/pnpm build

# api を起動 (バックグラウンドで動く)
./bin/git-web --reboot

# front dev サーバー (api の 27906 番にプロキシ)
./bin/pnpm --filter @git-web/front dev
```

### パッケージ追加時の注意

依存パッケージを新規追加する際は、必ず最新安定版を `./bin/pnpm view <pkg> version` で確認してから完全バージョン固定で追加してください。詳細は `.claude/rules/package-management.md` を参照してください。

```
./bin/pnpm view some-package version
./bin/pnpm add some-package@1.2.3 --filter @git-web/<pkg>
```

## Claude Code 連携 (レビュー収集スキル)

`claude/skills/git-web-reviews/` に、diff view で付けたレビューコメントを Claude Code から読み取るためのスキルを同梱しています。git-web 利用者が自分の Claude 環境へ取り込んで使う配布物です。

- `.git-web/reviews/<sha>.jsonl` の未解決コメントを収集し、現在行へ翻訳したうえで live / outdated / 追従不可 に分類して返します（行翻訳ロジックは ADR 0060 の本体実装を Python へ移植したもの）。
- 読み取り専用です。resolve は git-web の UI から人間が行います。
- 詳細は `claude/skills/git-web-reviews/SKILL.md` と ADR 0061 を参照してください。

## ドキュメント

- `docs/adr/`: アーキテクチャ決定記録 (ADR)
- `.claude/rules/dev-process.md`: 開発プロセスと ADR 運用ルール
- `.claude/rules/package-management.md`: パッケージ管理ルール (pnpm 統一、バージョン固定)
