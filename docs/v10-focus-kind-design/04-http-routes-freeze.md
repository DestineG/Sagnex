# Sagnex v10 HTTP API Route Freeze（Phase 2 三路并行唯一协议基线）

> **用途**：锁死 `apps/api`（线 A）、`apps/web`（线 B）、`packages/sdk + mcp + cli`（线 C）之间的精确 HTTP 方法、路径、输入输出契约与错误体，确保三路并行开发零接口偏移。所有 Schema 与类型均来自 `@sagnex/contracts` 与 `@sagnex/core`。

---

## 1. 通用协议约定

- **鉴权**：沿用现有 Session Cookie 与 `Authorization: Bearer <token>`（`SAGNEX_API_TOKEN` 读写 / `SAGNEX_API_READONLY_TOKEN` 只读，拦截非 `GET/HEAD` 返回 403 `READ_ONLY_TOKEN`）。
- **403 破坏性硬护栏（Bearer Token 默认拦截返回 `403 DESTRUCTIVE_BLOCKED`，除非 `SAGNEX_API_TOKEN_ALLOW_DESTRUCTIVE=true`）**：
  - `POST /api/backups/import`
  - `POST /api/webdav/backups/:name/restore`
  - `PUT /api/webdav/config`
  - `DELETE /api/webdav/backups/:name`
  - `DELETE /api/events/:id`
  - `DELETE /api/tasks/:id`（v10 新增）
  - `DELETE /api/comments/:id` & `DELETE /api/task-comments/:id`（v10 新增）
- **幂等键**：所有写接口支持可选请求头 `Idempotency-Key: <non-empty-string>`；写入与 `operation_receipts` 同事务提交。同键同请求哈希返回原响应，同键异请求哈希返回 `409 IDEMPOTENCY_CONFLICT`。
- **统一错误体**（匹配 `apiErrorSchema`）：
  ```json
  { "error": { "code": "REVISION_CONFLICT", "message": "人类可读提示", "details": {} } }
  ```

---

## 2. 路由全表

### Health & Auth（沿用现有）
| Method | Path | Request | Response |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/health` | — | `{ status: 'ok', service: 'sagnex', version: 10 }` |
| `GET` | `/api/auth/status` | — | `{ authRequired, authenticated, email, expiresAt }` |
| `POST` | `/api/auth/request-code` | `{ email }` | `{ ok: true, expiresAt }` |
| `POST` | `/api/auth/verify` | `{ email, code }` | `{ authRequired, authenticated, email, expiresAt }` |
| `POST` | `/api/auth/logout` | — | `{ ok: true }` |

### Events
| Method | Path | Request | Response |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/events` | query: `listEventsQuerySchema` | `200 EventListResponse` (`{ events, cursor }`) |
| `POST` | `/api/events` | body: `createEventInputSchema` | `201 EventGraph` |
| `POST` | `/api/events/plan` | body: `planEventInputSchema` | `200 (dryRun) / 201 PlanEventResult` |
| `GET` | `/api/events/:id` | — | `200 EventGraph` |
| `PATCH` | `/api/events/:id` | body: `updateEventInputSchema` | `200 EventGraph` |
| `POST` | `/api/events/:id/archive` | optional `{ summary?: string \| null, expectedRevision?: number }` | `200 EventGraph` |
| `POST` | `/api/events/:id/restore` | optional `{ expectedRevision?: number }` | `200 EventGraph` |
| `POST` | `/api/events/:id/copy` | body: `copyEventInputSchema` | `201 EventGraph` |
| `DELETE` | `/api/events/:id` | — | `204` *(Bearer 403)* |
| `PATCH` | `/api/events/:id/layout` | body: `updateLayoutInputSchema` | `204` *(仅改 `task_layouts`，不动 `updatedAt`/`revision`)* |
| `GET` | `/api/events/:id/export` | — | `200 EventShareBundle` |

### Tasks & Move
| Method | Path | Request | Response |
| :--- | :--- | :--- | :--- |
| `POST` | `/api/events/:id/tasks` | body: `createTaskInputSchema` | `201 Task` |
| `POST` | `/api/tasks/:id/successors` | body: `createTaskInputSchema` | `201 { task: Task, dependency: Dependency }` |
| `GET` | `/api/tasks/:id` | — | `200 TaskDetail` |
| `PATCH` | `/api/tasks/:id` | body: `updateTaskInputSchema` | `200 Task` |
| `POST` | `/api/tasks/:id/archive` | body: `archiveTaskInputSchema` | `200 Task` |
| `POST` | `/api/tasks/:id/transition` | body: `transitionTaskInputSchema` | `200 TransitionTaskResult` |
| `GET` | `/api/tasks/:id/history` | — | `200 StateChange[]` |
| `DELETE` | `/api/tasks/:id` | — | `204` *(Bearer 403)* |
| `POST` | `/api/tasks/move/preview` | body: `moveTasksPreviewInputSchema` | `200 MoveTasksPreviewResult` |
| `POST` | `/api/tasks/move/apply` | body: `moveTasksApplyInputSchema` | `200 MoveTasksApplyResult` |

### Dependencies
| Method | Path | Request | Response |
| :--- | :--- | :--- | :--- |
| `POST` | `/api/events/:id/dependencies` | body: `createDependencyInputSchema` | `201 Dependency` |
| `POST` | `/api/dependencies/:id/retire` | body: `retireDependencyInputSchema` | `200 Dependency` |
| `DELETE` | `/api/dependencies/:id` | optional `{ retirementReason?, expectedRevision? }` | `200 Dependency` *(语义等同软退役，默认原因 `'Removed'`，不物理删除)* |

### Comments（事件级 + 任务级统一）
| Method | Path | Request | Response |
| :--- | :--- | :--- | :--- |
| `POST` | `/api/comments` | body: `createCommentInputSchema` | `201 Comment` |
| `POST` | `/api/comments/batch` | body: `batchCreateCommentsInputSchema` | `201 { comments: Comment[], operationKey: string \| null }` |
| `GET` | `/api/events/:id/comments` | — | `200 Comment[]` |
| `GET` | `/api/tasks/:id/comments` | — | `200 Comment[]` |
| `DELETE` | `/api/comments/:id` | — | `204` *(Bearer 403)* |
| `DELETE` | `/api/task-comments/:id` | — | `204` *(旧路由兼容，Bearer 403)* |

### Focus（L2 工作集）
| Method | Path | Request | Response |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/focus` | — | `200 FocusWorkspace` |
| `PUT` | `/api/focus` | body: `setFocusInputSchema` | `200 { workspace: FocusWorkspace, changed: boolean }` |
| `POST` | `/api/focus/remove` | body: `removeFocusInputSchema` | `200 { workspace: FocusWorkspace, removedCount: number }` |

### Event Relations
| Method | Path | Request | Response |
| :--- | :--- | :--- | :--- |
| `POST` | `/api/relations` | body: `setRelationInputSchema` | `200/201 HydratedEventRelation` |
| `DELETE` | `/api/relations/:id` | — | `204` |

### 聚合读模型（服务端有界查询）
| Method | Path | Request | Response |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/brief` | query: `briefQuerySchema` | `200 BriefResponse` |
| `GET` | `/api/review` | query: `reviewQuerySchema` | `200 ReviewDigestResponse` |
| `GET` | `/api/timeline` | query: `timelineQuerySchema` | `200 TimelineResponse` |
| `GET` | `/api/search` | query: `searchQuerySchema` | `200 SearchResponse` |

### Labels（沿用现有）
| Method | Path | Request | Response |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/labels` | — | `200 Label[]` |
| `POST` | `/api/labels` | `{ name, color, icon? }` | `201 Label` |
| `PATCH` | `/api/labels/:id` | `{ name?, color?, icon? }` | `200 Label` |
| `DELETE` | `/api/labels/:id` | — | `204` |

### Data、Backups & 自动热备调度
| Method | Path | Request | Response |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/data/info` | — | `{ databasePath, backupDirectory, eventCount, taskCount, labelCount, autoBackup: AutoBackupStatus }` |
| `GET` | `/api/backups/auto-status` | — | `200 AutoBackupStatus` |
| `POST` | `/api/backups/auto-run` | — | `200 AutoBackupStatus` *(立即执行一次 SQLite Online Backup + GFS 滚动清理 + 可选 WebDAV 同步)* |
| `GET` | `/api/backups/export` | — | `200 BackupEnvelope` (`schemaVersion: 4`) |
| `POST` | `/api/backups/import` | v3 或 v4 JSON | `200 { backupPath: string \| null }` *(Bearer 403)* |
| `GET/PUT` | `/api/webdav/config` | 沿用现有 | `PUT` *(Bearer 403)* |
| `POST` | `/api/webdav/test` | 沿用现有 | `{ ok: true }` |
| `GET/POST/DELETE` | `/api/webdav/backups*` | 沿用现有 | `restore/delete` *(Bearer 403)* |
