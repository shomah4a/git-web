# 常駐サーバー化 PR 3: 画面で `repo` クエリを引き継ぐ

## セッション概要

画面の URL の `repo` を、全 API 呼び出しと画面遷移に引き継ぐようにした
(ADR 0063 §6、ブランチ `feat/front-repo-parameter`)。起動中の git-web で
`/?repo=<絶対パス>` を開くと、そのリポジトリを閲覧できる。

- `packages/front/src/repository-target.ts`: `RepositoryTarget` 型、`withRepository`、
  `useRepositoryTarget`
- `packages/front/src/api/build-api-url.ts`: API の URL の組み立て
- `packages/front/src/repository-navigation.test.ts`: 全画面を描画し、リンクと API 呼び出しが
  `repo` を含むことを確認する統合テスト。画面を追加したら `SCREENS` への追加が必要

`repo` を省略すると起動時のリポジトリを表示するのは、段階的にリリースするための暫定の挙動。

## TODO

- PR 4: 常駐化と `--kill`。`repo` を必須にし (省略時は API が 400、画面は案内を表示)、
  `git web` は `/?repo=...` を開く。ポートは 27906 固定、実行のたびに再起動
- PR 5: インスタンスレジストリの削除
- `packages/front/src/url-state.ts` の `pushDiffRangeToUrl` は本番コードから使われていない。
  使う場合は `repo` が失われる点に注意
