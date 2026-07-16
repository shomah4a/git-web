# Markdown プレビュー内画像の相対パス解決 (ADR 0062)

## セッション概要

md プレビューで相対パス参照の画像が 404 になり表示されない問題を修正した
(ブランチ `fix/md-preview-images`)。

- 原因: `renderMarkdown` が `<img src>` を書き換えず、ブラウザが SPA の URL 基準で
  解決していた。バックエンドの `GET /api/blob/raw` は既存で流用
- 修正内容:
  - `packages/front/src/markdown/image-src.ts`: md ディレクトリ基準の相対パス解決純関数
    (スキーム付き/`//`/`#` 始まりは対象外、`?`/`#` 以降は破棄、`..` のルート超えは
    書き換えない、percent デコード対応)
  - `packages/front/src/api/blob-raw-url.ts`: `/api/blob/raw` の URL 構築を 1 関数に統一
  - `packages/front/src/markdown/render.ts`: `DOMPurify(window)` 隔離インスタンス +
    `afterSanitizeAttributes` フックで IMG の src を書き換え。フック add〜remove の
    同期区間に await を入れないこと (フックリーク防止)
  - 呼び出し側: `blob-content-state.ts` (opts.wt 追加)、`WorktreeBlobView.vue`、
    `RevisionTreeView.vue` (README)
  - 既存不具合修正: named worktree で画像ファイルを直接開いた際に wt が付与されず
    default worktree に解決されていた点も `buildBlobRawUrl` 統一で修正
- 評価: 防衛的計画評価・実装安全性評価とも CRITICAL/HIGH なし
  (`.claude/tmp/2026-07-16_md-preview-image-src*.md` 参照)。LOW のうち
  rev 空文字ガードを対応、`#`/`?` 破棄は URL 意味論どおりとして ADR に理由を明記
- ユーザーによるブラウザ表示確認済み (確認用ファイルは main 側
  `.claude/tmp/md-preview-check/`、コミット対象外)

## TODO

- `<a href>` の相対リンク解決と `<img srcset>` は未対応 (ADR 0062 スコープ外)。
  同種の書き換えが必要になったら別タスクとして起こす
- `/api/blob/raw` は `cache-control: no-store` のため画像は再レンダリングごとに
  再取得される。画像の多い README で体感劣化の報告が出た場合はここを疑う
