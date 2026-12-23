/**
 * 閲覧対象リポジトリの指定 (ADR 0063)。
 *
 * 画面の URL の `repo` クエリを唯一の情報源とし、API 呼び出しと画面遷移の
 * すべてに引き継ぐ。文字列のまま渡すと rev や path と取り違えても型検査を
 * 通ってしまうため、専用の型にする。
 */

import type { LocationQuery } from 'vue-router'
import { useRoute } from 'vue-router'

export type RepositoryTarget = {
  /**
   * リポジトリの絶対パス。null は URL に指定がないことを表す。
   * その場合 App.vue は画面を描画せず、API も呼ばない (ADR 0064)
   */
  readonly repo: string | null
}

/**
 * 画面の URL クエリから閲覧対象リポジトリを読み取る。
 * 重複指定されている場合は、API と同じく先頭の値を使う。
 */
export function readRepositoryTarget(query: LocationQuery): RepositoryTarget {
  const raw = Array.isArray(query.repo) ? query.repo[0] : query.repo
  return { repo: raw === undefined || raw === null || raw === '' ? null : raw }
}

/**
 * 画面遷移先のクエリに閲覧対象リポジトリを加える。
 * クエリを新しく組み立てる遷移は必ずこの関数を通す。通さないと遷移先でリポジトリの
 * 指定が失われる。`route.query` を丸ごと引き継ぐ遷移では不要。
 */
export function withRepository(
  target: RepositoryTarget,
  query: Readonly<Record<string, string>> = {},
): Record<string, string> {
  return target.repo === null ? { ...query } : { ...query, repo: target.repo }
}

/**
 * 画面コンポーネントが閲覧対象リポジトリを得るための composable。
 *
 * setup 時点の値を返し、以後の URL の変化には追従しない。`repo` が変わると
 * App.vue が画面を作り直すため、1 つの画面が 2 つのリポジトリを扱うことはない。
 */
export function useRepositoryTarget(): RepositoryTarget {
  return readRepositoryTarget(useRoute().query)
}
