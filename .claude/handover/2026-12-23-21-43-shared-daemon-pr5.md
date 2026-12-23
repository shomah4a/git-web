# 常駐サーバー化 PR 5: インスタンスレジストリの削除

## セッション概要

常駐サーバー化 (ADR 0063 / 0064) で使われなくなった、リポジトリ別のポートと
プロセスの記録 (`registry.ts`、`registry-io-node.ts`、`launcher.ts` とテスト) を
削除した (ブランチ `refactor/remove-instance-registry`)。

これで、計画した 5 つの PR の実装がすべて終わった。計画、経過、評価の全文は main 側の
`.claude/tmp/2026-12-22_shared-daemon*.md` にある (コミット対象外)。

## TODO

- `git web --reboot` の要望がある。`git web` は現在も常に再起動するため、
  再起動だけを行うのか、普段は再利用に変えるのかの確認が必要
- 旧バージョンが作った `~/.local/state/git-web/instances.json` は読まれず、自動では消えない
- ブラウザでの SVG 表示が未確認 (JPG / PNG は確認済み)
- WSL で最後の端末を閉じたときに、ディストリビューションごと停止するかは未確認
- README「開発時」の vite dev の手順は、Host 検査で 403 になり動かない (以前から)
- 未ビルドの checkout では `make check` の lint が失敗する。先に build が必要 (以前から)
- `.claude/worktrees/` が .gitignore にない
