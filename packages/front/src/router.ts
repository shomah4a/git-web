/**
 * Vue Router 設定 (ADR 0022, ADR 0023, ADR 0028, ADR 0038, ADR 0046, ADR 0047)。
 *
 * - history mode を使用 (createWebHistory)
 * - 各画面は lazy import で code split する
 */

import type { RouteRecordRaw } from 'vue-router'
import { createRouter, createWebHistory } from 'vue-router'

export const routes: ReadonlyArray<RouteRecordRaw> = [
  {
    path: '/',
    name: 'worktree',
    component: () => import('./components/WorktreeView.vue'),
  },
  {
    path: '/tree',
    name: 'revision-tree',
    component: () => import('./components/RevisionTreeView.vue'),
  },
  {
    path: '/blob',
    name: 'blob',
    component: () => import('./components/BlobView.vue'),
  },
  {
    path: '/wt/blob',
    name: 'worktree-blob',
    component: () => import('./components/WorktreeBlobView.vue'),
  },
  {
    path: '/commits',
    name: 'commits',
    component: () => import('./components/CommitsView.vue'),
  },
  {
    path: '/graph',
    name: 'graph',
    component: () => import('./components/GraphView.vue'),
  },
  {
    path: '/diff',
    name: 'diff',
    component: () => import('./components/DiffView.vue'),
  },
]

const router = createRouter({
  history: createWebHistory(),
  routes: [...routes],
})

export default router
