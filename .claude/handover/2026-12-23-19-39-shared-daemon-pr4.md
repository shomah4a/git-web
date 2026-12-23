# 常駐サーバー化 PR 4: 常駐サーバーと `git web --kill`

## セッション概要

リポジトリごとのサーバーをやめ、1 つの常駐サーバーで全リポジトリを扱うようにした
(ADR 0064、ブランチ `feat/shared-daemon`)。

- `git web`: サーバーを再起動し、`http://127.0.0.1:27906/?repo=<ルート>` を開いて終了する
- `git web --kill`: サーバーを停止する
- `repo` は必須。省略すると API は 400、画面は `git web` の実行を案内する
- `packages/api/src/lifecycle/daemon.ts`: 起動・停止の判定 (副作用なし)
- `packages/api/src/lifecycle/daemon-io-node.ts`: 通信、プロセス起動、ログ
- `packages/api/src/daemon-integration.test.ts`: 実際に起動・停止する統合テスト。
  PATH を差し替えてブラウザを開かないようにしている

注意点:

- 再起動の途中は、ポートへの接続が切断されたり、ポートの取り合いに負けたりする。
  この扱いを変えるときは、稼働中のサーバーに対する同時実行を多数回試すこと。
  停止中からの同時実行だけでは不具合が再現しない
- 状態の変化は、間隔を倍にしながら (上限 2 秒) 合計で最長 30 秒待つ

## TODO

- PR 5: 不要になったインスタンスレジストリ (`registry*.ts`、`launcher.ts`) の削除
- README「開発時」の vite dev の手順は、api サーバーの Host 検査で 403 になり動かない。
  以前からの不具合で、README に注記した
- WSL で最後の端末を閉じたときに、ディストリビューションごと停止するかは未確認
