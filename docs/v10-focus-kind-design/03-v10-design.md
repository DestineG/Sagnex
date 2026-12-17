# Sagnex v10 终版架构与工程设计规范（Phase 0 定稿）

> **状态**：Phase 0 第一性原理红蓝合议定稿（2026-12-17，融合 `astra high` 后端/数据内核评审与 `neon xhigh` 产品/UX/Web 架构评审，并经用户全部 5 项关键取舍拍板）。
> **关联文档**：[README.md](./README.md) · [00-design-goals.md](./00-design-goals.md) · [01-problem-prompt.md](./01-problem-prompt.md) · [02-external-review.md](./02-external-review.md)

---

## 1. 架构定调与硬原则

**架构形态**：**模块化单体（Modular Monolith）**——一个 HTTP 权威内核、一个 SQLite 主存、四个正交 `EventKind` 容器、单一 `Task` 身份、独立 `Focus` 工作集、统一 `Comment` 记录、非阻塞 `EventRelation` 关联、通用幂等收据与内置滚动定时热备。

- **底座全复用**：Docker Compose（`api / web / caddy`）、`./sagnex.sh`、Bearer Token 鉴权 + 403 高危硬护栏、React Flow 编辑器、2D 多连通分量自动布局、Dialog/LabelPicker/PriorityBadge/设计色板、Vitest/ESLint 基建。
- **内核与界面彻底立正**：打破旧 v9 单态 `Event` 状态机、重写后端有界查询与原子建图、重构 Web 管理台 4 入口 IA、抽离 `@sagnex/core` + `@sagnex/sdk` 并把 **`@sagnex/mcp`** 升为一等公民。
- **零删除与无损演进底线**：线上现有 23 事件 / 111 任务 / 全部评论与状态历史 **100% 无损迁移**；普通操作不物理删除历史身份，废弃节点走软归档、切边走软退役、搬家留来源。

---

## 2. 终态 SQLite v10 数据骨架（`user_version = 10`）

> 共同约定：UUID `TEXT PRIMARY KEY NOT NULL`；时间统一 UTC ISO 字符串；所有连接 `PRAGMA foreign_keys = ON`；枚举/XOR 互斥/非自环由 `CHECK` 与部分唯一索引在 DB 层硬保证；跨行 DAG 环检测、同事件约束与 CAS 并发校验在单写事务内完成。

### 2.1 `events`（人生主存一级容器）
```sql
events (
  id          TEXT PRIMARY KEY NOT NULL,
  title       TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',       -- Before：立项意图 / 验收标准
  kind        TEXT NOT NULL DEFAULT 'project' CHECK(kind IN ('project','domain','practice','collection')),
  priority    TEXT NOT NULL DEFAULT 'medium'  CHECK(priority IN ('high','medium','low')),
  summary     TEXT,                           -- After：阶段复盘 / 结项结论
  archived_at TEXT,                           -- 容器收纳态，不代表成功
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL,
  revision    INTEGER NOT NULL DEFAULT 1 CHECK(revision > 0)
)
```
- **按 `kind` 彻底解耦状态推导**（不持久化 `status`，由 `packages/core` 统一计算）：
  - `project`：`projectExecutionStatus` 返回 6 态 `planning`（0 活跃任务）| `ready` | `in_progress` | `paused` | `stalled`（曾推进但当前 0 进行中且仍有未完）| `completed`（全完成，提示写 `summary` 归档），展示 `completedTasks / totalTasks` 进度条。
  - `domain / practice / collection`（常青容器）：`projectExecutionStatus = null`，`activityState` 仅推导 `active`（≥1 进行中未归档任务）或 `idle`（静置/储备），**无整体完成百分比，绝不产生虚假的 `stalled / completed`**。
- 修改 `kind` 不破坏任何任务、依赖或历史；归档事件绝不自动批量把未完成任务标 `completed`。

### 2.2 `tasks` & `task_layouts`（执行事实与画布坐标解耦）
```sql
tasks (
  id                TEXT PRIMARY KEY NOT NULL,
  event_id          TEXT NOT NULL REFERENCES events(id) ON DELETE RESTRICT,
  title             TEXT NOT NULL,
  description       TEXT NOT NULL DEFAULT '',
  status            TEXT NOT NULL CHECK(status IN ('not_started','in_progress','paused','completed')),
  archived_at       TEXT,                     -- 软归档：承载废弃任务/旧假节点，保留全部评论与历史
  created_at        TEXT NOT NULL,
  updated_at        TEXT NOT NULL,
  status_changed_at TEXT NOT NULL,
  revision          INTEGER NOT NULL DEFAULT 1 CHECK(revision > 0)
)
-- 索引：(event_id, archived_at, status)、(updated_at, id)

task_layouts (
  task_id TEXT PRIMARY KEY NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  x       REAL NOT NULL,
  y       REAL NOT NULL
)
```
- **状态机升级**：允许 `not_started → completed` 单事务直达（记录 1 条真实状态变更，彻底淘汰 CLI 两步 `start + done` 伪造历史）。进入 `in_progress` 或从 `not_started` 直接 `completed` 若存在未完成活跃前置，仍返回 `409 SOFT_DEPENDENCY_CONFIRMATION`，显式确认仅放行当次转换、不改依赖事实。
- **坐标解耦**：拖动画布仅更新 `task_layouts`，**绝不递增 `tasks.revision`、不改 `tasks.updated_at`、不产生虚假复盘活动**；API 层仍可兼容输出扁平 `positionX / positionY`。

### 2.3 `dependencies`（事件内软依赖 + 软退役留痕）
```sql
dependencies (
  id                TEXT PRIMARY KEY NOT NULL,
  source_task_id    TEXT NOT NULL REFERENCES tasks(id) ON DELETE RESTRICT,
  target_task_id    TEXT NOT NULL REFERENCES tasks(id) ON DELETE RESTRICT,
  created_at        TEXT NOT NULL,
  retired_at        TEXT,                     -- 非空表示退役：不参与 DAG/Ready，但完整留痕
  retirement_reason TEXT,
  CHECK(source_task_id <> target_task_id)
)
-- 部分唯一索引：(source_task_id, target_task_id) WHERE retired_at IS NULL
-- 索引：(target_task_id, retired_at)、(source_task_id, retired_at)
```
- **去除冗余 `event_id`**：活跃边所属事件由两端 task 共同归属推导（服务事务 + 触发器双重保证活跃边两端同事件、均未归档、无环）；退役边允许两端后续分属不同事件，零脏数据风险。

### 2.4 `task_state_changes` & `task_moves`（完整演进溯源）
```sql
task_state_changes (
  id                TEXT PRIMARY KEY NOT NULL,
  task_id           TEXT NOT NULL REFERENCES tasks(id) ON DELETE RESTRICT,
  from_status       TEXT NOT NULL CHECK(from_status IN ('not_started','in_progress','paused','completed')),
  to_status         TEXT NOT NULL CHECK(to_status IN ('not_started','in_progress','paused','completed')),
  comment           TEXT,
  changed_at        TEXT NOT NULL,
  event_id_at_record TEXT REFERENCES events(id) ON DELETE RESTRICT -- 历史旧行留 NULL，新记录填当时归属事件
)
-- 索引：(task_id, changed_at, id)、(changed_at, id)

task_moves (
  id            TEXT PRIMARY KEY NOT NULL,
  task_id       TEXT NOT NULL REFERENCES tasks(id) ON DELETE RESTRICT,
  from_event_id TEXT NOT NULL REFERENCES events(id) ON DELETE RESTRICT,
  to_event_id   TEXT NOT NULL REFERENCES events(id) ON DELETE RESTRICT,
  moved_at      TEXT NOT NULL,
  operation_key TEXT
)
-- 索引：(task_id, moved_at, id)
```

### 2.5 `comments`（由 `task_comments` 无损升级，支持事件级 + 任务级 + 决策/里程碑）
```sql
comments (
  id                 TEXT PRIMARY KEY NOT NULL,
  event_id           TEXT REFERENCES events(id) ON DELETE RESTRICT,
  task_id            TEXT REFERENCES tasks(id) ON DELETE RESTRICT,
  kind               TEXT NOT NULL DEFAULT 'note' CHECK(kind IN ('note','decision','milestone')),
  content            TEXT NOT NULL,
  created_at         TEXT NOT NULL,
  event_id_at_record TEXT REFERENCES events(id) ON DELETE RESTRICT, -- 任务评论发生时的事件上下文（旧行 NULL）
  CHECK((event_id IS NOT NULL) + (task_id IS NOT NULL) = 1)
)
-- 部分索引：(event_id, created_at, id)、(task_id, created_at, id)、(kind, created_at, id)
```
- **XOR 归属**：任务评论只挂 `task_id`（搬家零同步债）；事件级方向决策/阶段里程碑直接挂 `event_id`（无需先建假任务）。不另建 `Journal / Decision` 独立表。

### 2.6 `focus_items`（L2 注意力工作集，XOR 无冗余）
```sql
focus_items (
  id         TEXT PRIMARY KEY NOT NULL,
  event_id   TEXT REFERENCES events(id) ON DELETE RESTRICT,
  task_id    TEXT REFERENCES tasks(id) ON DELETE RESTRICT,
  created_at TEXT NOT NULL,
  CHECK((event_id IS NOT NULL) + (task_id IS NOT NULL) = 1)
)
-- 部分唯一索引：UNIQUE(event_id) WHERE event_id IS NOT NULL
-- 部分唯一索引：UNIQUE(task_id)  WHERE task_id IS NOT NULL
```
- **XOR 收益**：任务级 Focus 只存 `task_id`，`task move` 后自动跟随目标事件，零同步债务。
- **生命周期规则（已拍板）**：
  1. 关注/取消关注**绝不修改任何任务状态**；禁止关注已归档事件或已归档任务。
  2. 归档事件/任务时，事务内自动移除相关 Focus；恢复归档不自动重新关注。
  3. **任务完成联动**：被关注的单个任务流转为 `completed` 时，事务内**自动移出该任务级 Focus**，并在响应中返回 `focusRemoved: true` 与未完成的直接后继任务列表 `suggestedNextTasks` 供 Web/Agent 轻提示接力（绝不自动强加；整事件 Focus 不受单任务完成影响）。
  4. **排序**：彻底解绑任务状态，按 **`priority (high > medium > low)` → `focus.created_at` → `id`** 稳定排序。
  5. **移除语义**：明确 `target: { type: 'event', eventId } | { type: 'task', taskId }`；清空某事件下全部关注项必须显式 `scope: 'all'`，避免危险默认。

### 2.7 `event_relations`（极简 2 态跨事件脉络）
```sql
event_relations (
  id              TEXT PRIMARY KEY NOT NULL,
  source_event_id TEXT NOT NULL REFERENCES events(id) ON DELETE RESTRICT,
  target_event_id TEXT REFERENCES events(id) ON DELETE RESTRICT,
  target_task_id  TEXT REFERENCES tasks(id) ON DELETE RESTRICT,
  kind            TEXT NOT NULL CHECK(kind IN ('follows','contributes_to')),
  created_at      TEXT NOT NULL,
  CHECK((target_event_id IS NOT NULL) + (target_task_id IS NOT NULL) = 1),
  CHECK(target_event_id IS NULL OR source_event_id <> target_event_id),
  CHECK(kind <> 'follows' OR target_event_id IS NOT NULL)
)
-- 两条部分唯一索引：(source_event_id, kind, target_event_id) / (source_event_id, kind, target_task_id)
```
- **`follows`**：新阶段战役延续前阶段战役（仅 event → event，如 `2027暑期实习 -> 硕士阶段实习`）。
- **`contributes_to`**：战役/领域反哺目标能力领域事件或具体能力任务（如 `2027暑期实习 -> CUDA/NCU 任务`），**不复制第二份执行任务，不参与 DAG 阻塞或进度计算**。

### 2.8 `operation_receipts`（通用幂等与并发安全底座）
```sql
operation_receipts (
  operation_key TEXT PRIMARY KEY NOT NULL,
  request_hash  TEXT NOT NULL,
  response_json TEXT NOT NULL,
  created_at    TEXT NOT NULL
)
```
- 写接口支持可选 `Idempotency-Key`（Agent/MCP/便签回写必传，Web 普通点击可选）：与业务变更同事务写入；同键同请求哈希返回原成功响应，同键异请求返回 `409 IDEMPOTENCY_CONFLICT`。
- 事件与任务修改支持可选 `expectedRevision`（CAS 校验，不匹配返回 `409 REVISION_CONFLICT`）；仅事件结构（任务/边变更）递增事件 `revision`，追加评论不递增 `revision` 以防并发误伤。

### 2.9 现有保留表
- `labels`、`event_labels`（补充 `label_id` 反向索引）；
- `auth_codes`、`sessions`、`webdav_settings` 保留为基础设施表，不混入领域 JSON 备份；
- 新增轻量 `backup_runs` 状态记录（或内存+落盘 meta 文件）供前端展示最近定时备份状态。

---

## 3. 控制面、包分层与 HTTP API 内核

### 3.1 Monorepo 包分层（HTTP API 为唯一外部权威内核）
```text
packages/contracts  ──▶  Zod DTO、错误码、schemaVersion=4 备份契约（按域拆文件）
packages/core       ──▶  纯领域规则（按 kind 状态推导、DAG 环检测/拓扑、Focus 集合、迁移校验），零 IO
packages/sdk        ──▶  Typed HTTP Client（浏览器/Node 通用，带 Idempotency-Key / expectedRevision / 结构化错误）
apps/api            ──▶  Fastify 路由、事务用例、SQLite 仓储、有界聚合查询、鉴权护栏、内置定时备份调度器
packages/mcp        ──▶  一等公民 @sagnex/mcp Server（stdio），直调 @sagnex/sdk，严禁 shell-out CLI 或直连 SQLite
packages/cli        ──▶  @sagnex/cli 薄壳（Profile / HTTPS CA / SSH 隧道 / 终端渲染 / 模糊消歧），复用 @sagnex/sdk
apps/web            ──▶  React 管理台，复用 @sagnex/sdk
```

### 3.2 关键 HTTP 端点演进（淘汰全表扫描与客户端拼装）
- **有界聚合读接口**：
  - `GET /api/focus`：返回分区/聚合后的 Focus 工作集（含每项最近关键评论、阻塞前置原因、顶栏治理计数：Inbox 待分流数 / 卡滞战役数 / 活跃未关注数）；
  - `GET /api/events`：轻量 summary + 分页游标，支持 `kind / priority / labelId / archived / focused / active / search`，不再每行拉全量图；`GET /api/events/:id` 仅查单事件；
  - `GET /api/brief`：服务端统一生成 `mode=focus|all` 简报（Ready Queue 由 Focus 驱动，不因 `kind` 剥夺已关注领域任务的执行资格）；
  - `GET /api/review?since=...&until=...&cursor=...`（替代全库导出做 digest）& `GET /api/timeline`（人生时间轴：结项 `summary`、`milestone`/`decision`、`follows`/`contributes_to`、任务完成与迁移出处）；
  - `GET /api/search?q=...`：服务端全文检索；
  - `GET /api/tasks/:id`：返回任务详情、当前归属事件、历史评论、状态变更与移动轨迹（支撑 Web `/tasks/:id` 稳定跳转）。
- **原子结构编排接口**：
  - `POST /api/events/plan`（支持 `dryRun: true`）：单事务原子创建 `Event + Tasks + Layouts + Dependencies + 可选 Relations/Focus`，彻底废除客户端 `[DRAFT-INCOMPLETE]` 补丁。
  - `POST /api/tasks/move/preview` & `POST /api/tasks/move/apply`：
    - `preview` 返回迁入任务、保留内部边、跨事件边界边、源/目标 `revision` 与内容哈希；
    - `apply` 同事务重验；若存在边界边且未显式提交 `retireDependencyIds` 则返回 `409`，确认后将边界边标记 `retired_at` 留痕（不物理删除）、保留内部边与原 UUID/评论/历史、按目标真实包围盒平移坐标不重叠、追加 `task_moves` 记录。
- **403 安全护栏加固**：
  - Bearer Token 在保留原 5 条高危路由拦截（`backup import`、`webdav restore/config/delete`、`event delete`）基础上，**新增阻止任务与评论的物理硬删除**（普通流程一律走软归档/退役与追加更正），确保复合端点与路径变体均走同一鉴权守卫。

### 3.3 `@sagnex/mcp` 最小完备 Tool 集合（与未来独立 L1 便签 MCP 协同）
全部写工具支持 `idempotencyKey`、返回 `{ id, revision, operationKey }`，严禁暴露破坏性覆盖/硬删工具：
- **读取（5）**：`sagnex_brief`（默认 focus / 可选 all）、`sagnex_query_events`（列表或单事件完整图+关联）、`sagnex_get_task`、`sagnex_search`、`sagnex_review`（`digest` / `timeline`）
- **日常推进与便签回写（4）**：`sagnex_add_comments`（支持批量 + `idempotencyKey` + `note|decision|milestone`，事件级或任务级，绝不误改任务状态）、`sagnex_transition_task`（409 软依赖阻断不自动强行 force；`done` 返回 `focusRemoved` + `suggestedNextTasks`）、`sagnex_capture_inbox`、`sagnex_set_focus`（`target` + `focused`，支持显式 `scope: 'all'`）
- **结构编排（6）**：`sagnex_plan_event`（`dryRun` / `apply`）、`sagnex_update_event`（含 `kind/summary/labels/archive`）、`sagnex_mutate_task`（`add / update / archive / add_dep / retire_dep / auto_layout`）、`sagnex_move_tasks_preview`、`sagnex_move_tasks_apply`、`sagnex_set_relation`（`follows | contributes_to`）
- **与未来独立 L1 便签 MCP 的极简约定**：便签条目存可选 `{ eventId, taskId }` + 稳定 `actionId`；Agent 回写 Sagnex 拿到 `operationKey` 成功收据后再标记便签 `synced`；普通勾选 `[x]` 写 `note` 评论，显式验收才调 `done`。

---

## 4. Web 管理台信息架构重构（4 入口精简台）

> 定位：**周度治理、重度编排与周期复盘管理台**（日常 80% 交给 L1 便签 + Agent）。保留旧路由重定向兼容（`/events`、`/labels`、`/data`），新增 `/tasks/:id` 稳定跳转避免任务搬家后外链失效。

| 一级导航 | 路由 | 定位与核心界面 |
| :--- | :--- | :--- |
| **1. 聚焦工作台** | `/` | **L2 工作集治理台（已拍板采纳三区分层）**：<br>• **顶部按需治理提示条**（有项才显，零压迫）：`Inbox 待分流 N` · `卡滞/待归档战役 N` · `活跃未关注 N`（点击展开轻量抽屉一键加 Focus 或跳过）。<br>• **三区分层**（区内按 `priority high > medium > low → focus.created_at` 排序）：<br>  ① **阶段战役（`project`）**：沿用白卡/微暖灰石卡 + 高优左红条 + 进度条 + **复用 `ActiveFocusGraph`**（优先锁聚焦任务）+ 一键移出 Focus；<br>  ② **聚焦专项（`domain / collection`）**：紧凑进展卡（隐藏整体进度条，列聚焦任务 + 阻塞原因 + 最新评论，按需点「展开图谱」）；<br>  ③ **持续修炼（`practice`）**：最轻横向节奏条（显最近记录，无进度压迫）。<br>• 保留一键 PNG 快照导出与首次空态引导。 |
| **2. 主存全景** | `/memory`（兼容 `/events`） | **完整人生版图**。一级分段改以 **`EventKind` 为纲**：`阶段战役 \| 能力领域 \| 持续修炼 \| 清单收纳 \| 历史归档 \| 全部`；二级筛选支持搜索/标签/优先级/仅活跃/仅关注；默认清爽列表或按类型差异化瓦片（`project/domain` 可复用 `StatusOverviewGraph`），每项支持一键切换 Focus。 |
| **3. 演进复盘** | `/timeline` | **人生主存可视化出口（零冗余表，纯聚合渲染）**：<br>• **周期复盘（7d / 30d / 季度）**：按时间窗聚合完成项、`decision / milestone` 记录、任务搬家来源与卡滞诊断；<br>• **人生时间轴（按年/月）**：展示阶段战役结项卡（含 `summary` 与 `follows / contributes_to` 脉络）+ 关键决策/里程碑流，自动过滤无内容空壳。 |
| **4. 系统设置** | `/settings`（兼容 `/labels`, `/data`） | 三块低频运维收纳：**领域标签**（复用 `LabelsPage`）、**数据与定时备份**（复用 `DataPage` + 展示自动滚动热备与 WebDAV 同步状态/手动触发）、**账号与连接信息**。 |
| *(深层工作区)* | `/events/:id` & `/tasks/:id` | **自适应双模式事件编排器**（拆分原巨型 `EventEditorPage`）：`project / domain` 默认 React Flow DAG 画布，`practice / collection` 默认结构化清单，右上角一键互切；支持批量选择任务无损迁移弹窗（预览保留边与退役边界边）、独立事件级 `note/decision/milestone` 记录与 `summary`、Focus 开关、`EventRelation` 展示与编辑、以及完成被关注任务后的非阻断后继推荐条。 |

---

## 5. 内置定时热备与容灾策略（已拍板）

在 `apps/api` 内置轻量零外部依赖的定时备份调度器（容器重启自动生效，环境变量可控开关与时间，默认开启）：
1. **每日自动 SQLite Online Backup 热备**：调用 `better-sqlite3` 的 `.backup()` API（不锁 WAL、一致性完整快照）落盘至 `data/backups/auto/`，同时生成校验和/状态元数据。
2. **GFS 滚动保留策略（自动清理防撑爆磁盘）**：
   - 保留 **最近 7 天每日快照** + **最近 4 周每周快照** + **最近 12 个月每月快照**（当前数据库 ~300KB，整年快照合计 < 10MB）。
3. **WebDAV 异地自动同步**：若已配置有效 WebDAV 凭据，每日热备完成后自动同步一份 `schemaVersion = 4` 全量 JSON 快照至云端（失败仅记日志与告警态，不阻塞主服务）。
4. **管理台可见性**：在「设置 → 数据与备份」展示最近自动备份时间、文件数、最近 WebDAV 同步结果与一键立即备份按钮。

---

## 6. 无损迁移与必守测试不变量

### 6.1 两阶段隔离执行（绝不混跑）
1. **Stage A · 技术迁移（停写 → 双快照 → 副本演练 → 正式升库）**：
   - 先冻结写入，做 SQLite 一致性热备 + HTTP JSON v3 全量导出，实测记录每表精确行数与按 ID 排序摘要；
   - `createDatabase` 版本拒绝逻辑**先于任何建表 SQL**；
   - 单事务执行 `v9 → v10` 迁移：`events` 加 `kind='project'`/`summary=NULL`/`revision=1`；`tasks` 加 `revision=1`/`archived_at=NULL` 并逐值迁出坐标至 `task_layouts`；`task_comments` 全量无损迁入 `comments`（保留 UUID/正文/时间、`kind='note'`、`event_id_at_record=NULL`）；`dependencies` 去掉冗余 `event_id` 并补 `retired_at=NULL`；新建 `focus_items`、`event_relations`、`task_moves`、`operation_receipts`；事务尾断言所有旧表行数/ID 零丢失后再写入 `user_version = 10`；
   - JSON 备份升级至 `schemaVersion = 4`，显式实现 `v3 → v4` 适配器，导入前在内存/暂存库全量校验（UUID 唯一、FK、活跃 DAG 无环/同事件、Focus/Comment/Relation XOR、收据合法）再单事务替换，**绝不静默丢弃坏记录**；单事件导出明确区分分享包，禁止直接喂给覆盖全库的 `importBackup`。
2. **Stage B · 线上 23 事件无损盘面重构（仅在 v10 线上稳跑后通过 HTTP/MCP 执行）**：
   - 全程使用 `task move`（保留原 UUID/评论/历史/内部边）与软归档/退役（假 `活跃标记` 与假 `完成报销` 节点软归档、相关假边软退役，零历史销毁）；
   - 保留 10 张技术 `domain`，从 `课题组横向` 无损拆出 3 张科研 `project`（`VLM 台风`、`全球降雨标注`、`农业大模型调研`），新建 `2027 暑期实习 · 大模型推理优化`（`follows` `硕士阶段实习`，`contributes_to` `CUDA/NCU` 与 `SGLang`）、`技术博客 · GDN 量化`、`ml-colab 架构优化`，把 `英语/运动/音乐/算法训练` 设为 `practice`，把 `Inbox / Someday / 课题组报销` 设为 `collection`，收拢领域标签并初始化首批 `Focus`。

### 6.2 必守测试不变量
- **迁移零丢失**：v9→v10 迁移前后所有旧事件、任务、评论、状态变更、依赖边的 UUID 与原有字段逐值一致；fresh schema 与 migrated schema 约束等价；注入故障完整回滚。
- **备份等价**：`v3 → v4` 适配无损、`v4 export → import → export` 规范化等价，不截断历史正文、不覆盖时间戳。
- **领域与并发不变量**：Focus 增删零状态副作用；任务完成自动移出任务级 Focus 并返回后继；非 `project` 无 `projectExecutionStatus`；`not_started → completed` 一次直达且受 409 软依赖约束；拖布局不改 `tasks.updated_at/revision`；CAS `expectedRevision` 并发冲突 409；`Idempotency-Key` 同键重放零重复副作用、异请求 409。
- **迁移与安全不变量**：`task move` 保留 UUID/评论/历史/内部边，边界边未确认 409、确认后退役留痕，`task_moves` 与 Focus/Relation 跟随准确；普通 Token 阻断高危删除/覆盖路由且不可绕过；定时热备与 GFS 滚动清理在单测中可验证。
