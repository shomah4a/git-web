# 0062. Markdown プレビュー内画像の相対パス解決

## ステータス

承認

## 文脈

Markdown プレビュー (BlobView / WorktreeBlobView / RevisionTreeView の README) で、
相対パスで参照された画像が 404 となり表示されない。

原因は `renderMarkdown` (ADR 0028) が `<img>` の `src` を書き換えないことにある。
`![](./docs/img.png)` は `<img src="./docs/img.png">` のまま出力され、ブラウザが
SPA の現在 URL 基準で解決するため、バックエンドに存在しないパスへのリクエストとなる。
画像バイナリを返す `GET /api/blob/raw?path=&rev=&wt=` (ADR 0028 / ADR 0055) は既に
存在するため、フロント側の URL 書き換えのみで解決できる。

あわせて、既存の `buildImageRawUrl` (blob-content-state.ts) が `wt` クエリを付与して
おらず、named worktree 上で画像ファイルを直接開いた場合に default worktree の内容へ
解決されるという既存不具合が防衛的計画評価で指摘された。raw URL 構築の二重化を防ぐ
目的も兼ねて本 ADR のスコープに含める。

## 決定

### 1. 相対パス解決は純関数 `resolveImageSrc` で行う

`packages/front/src/markdown/image-src.ts` に
`resolveImageSrc(src: string, mdFileDir: string): string | null` を置く。

- スキーム付き URL (`/^[a-z][a-z0-9+.-]*:/i`)、`//` 始まり、`#` 始まりは対象外として
  null を返す (書き換えない)。除外はスキームの許可リストではなく汎用スキーム検出で
  行う。許可リスト方式では `ftp:` 等が相対パスと誤判定され、壊れた URL への書き換え
  という現状より悪い挙動になるため
- `/foo.png` はリポジトリルート基準、それ以外は md ファイルのディレクトリ基準で解決する
- marked は src を percent エンコードするため `decodeURIComponent` でデコードしてから
  解決する。デコード失敗時は null を返す
- 相対 src の `?` / `#` 以降は URL の意味論に従い分離して破棄する
  - `#` を破棄するのは `![](a.png#gh-dark-mode-only)` のような GitHub 系の
    フラグメント慣習、`?` を破棄するのは `?x=1` のようなキャッシュバスター慣習を
    そのまま機能させるため。これらを破棄せずファイル名の一部として扱う仕様に
    すると上記慣習の md が 404 になるため採用しない
  - ファイル名に生の `#` / `?` を含むファイルは `%23` / `%3F` と percent
    エンコード表記することで解決できる (decodeURIComponent 済みのため)
- `.` `..` セグメントを正規化し、リポジトリルートを超える場合は null を返す

### 2. raw URL 構築は 1 関数に統一する

`buildBlobRawUrl(path: string, context: { rev: string | null; wt: string | null })` を
新設し、Markdown 内画像と画像ファイル直接表示 (`kind: 'image'`) の両方で使う。
これにより既存不具合 (直接表示時の wt 未付与) も同時に修正される。

### 3. `renderMarkdown` はコンテキストをオプションオブジェクトで受け取る

`{ readonly mdPath: string; readonly rev: string | null; readonly wt: string | null }`
を共有型 `MarkdownRenderContext` とし、`renderMarkdown` の追加引数に用いる。
`rev` と `wt` が共に `string | null` であり位置引数では取り違えが型チェックを
素通りするため、オブジェクトに集約する。省略時は書き換えなし (= 従来動作) とする。

`resolveBlobContent` は path / rev を既に位置引数で受けているため、共有型を
そのまま渡すと同じ情報を二重に受け取ることになる。不足している wt のみ
`opts?: { readonly wt: string | null }` として追加し、`MarkdownRenderContext` は
関数内部で組み立てる。

### 4. `<img src>` の書き換えは DOMPurify の隔離インスタンスのフックで行う

- marked の image renderer では Markdown 中の生 HTML `<img>` を拾えないため、
  サニタイズ時の `afterSanitizeAttributes` フックで書き換える
- DOMPurify の default インスタンスのフックはグローバルであり、並行レンダリングと
  フックリークにより「別ファイル基準で画像パスが解決される」サイレント故障の経路が
  あるため、`DOMPurify(window)` で render.ts 専用の隔離インスタンスを生成して用いる
- フックは sanitize 呼び出しごとに追加し try/finally で除去する。追加〜除去の間に
  await を入れてはならない (コメントで明記)
- 書き換え対象は `IMG` タグに限定し、mermaid が生成する SVG に触れない

## スコープ外 (未対応として明記)

- `<a href>` の相対リンク解決、`<img srcset>` の解決 (同種の問題だが別タスクとする)
- バックエンドの変更 (既存エンドポイントで充足)
- `/api/blob/raw` は `cache-control: no-store` のため画像は再レンダリングごとに
  再取得される。性能問題が顕在化した場合は別途検討する
