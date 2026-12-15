# Sagnex v10 架构升级设计文档：Focus 工作集、EventKind 分层与无损任务迁移

> **目标**：让 Sagnex 真正承载「**完整人生流程主存（Single Source of Truth）**」，并通过 **Focus（L2 工作集）** 无缝衔接 **本地便签（L1 Cache）**，在不增加概念膨胀、不重写核心 DAG 状态机的前提下，彻底解决主存越完整、首页越杂乱的问题。
>
> **关联背景**：[00-design-goals.md](./00-design-goals.md) · [01-problem-prompt.md](./01-problem-prompt.md) · [02-external-review.md](./02-external-review.md)

---

## 1. 总体架构与核心边界

### 1.1 四层存储层次模型

| 层级 | 载体 | 职责 | 更新频率 |
| :--- | :--- | :--- | :--- |
| **L1 Cache** | 本地便签 | 今天/当下要敲的 1~3 个具体动作、轻量日常与 0 秒捕获 | 随时（小时/天） |
| **L2 Working Set** | **Sagnex Focus（首页）** | 本阶段主动决定关注的事件与任务 | 按周微调 |
| **Main Memory** | **Sagnex 全部事件** | 完整的人生版图（项目、长期能力领域、持续修炼、清单集合） | 按需演进 |
| **History** | **Sagnex 已归档** | 已完结的阶段项目与历史档案（功勋墙） | 阶段结项 |

### 1.2 四个正交维度（互不强制推导）
- **`kind`（形态）**：`project`（阶段项目）| `domain`（长期领域）| `practice`（持续修炼）| `collection`（清单集合）
- **`status`（事实状态）**：继续由任务 DAG 自动推导（`creating / ready / in_progress / paused / awaiting_progress / completed`），不因某天没做就改状态
- **`priority`（资源分配优先级）**：`high / medium / low`
- **`focus`（当前注意力）**：独立维护，**只管注意力，不参与 DAG 计算、绝不修改任务状态**
- **`archivedAt`（归档）**：纯粹表示已完结/放弃的历史档案

### 1.3 明确非目标（本期不做）
- 不做跨事件 `EventReference` 数据表（初期在事件简介中放任务/事件链接即可）
- 不做首页手工拖拽排序（沿用自动排序保持极简）
- 不做独立顶部「热任务条」、日历、习惯打卡频率引擎、OKR 树、工时统计或 Web 端复杂多选移任务画布

---

## 2. 数据模型与 SQLite v10 迁移

涉及文件：`apps/api/src/schema.ts`、`apps/api/src/database.ts`、`packages/contracts/src/index.ts`。

### 2.1 `events` 表新增 `kind` 列
- 列定义：`kind TEXT NOT NULL DEFAULT 'project' CHECK(kind IN ('project','domain','practice','collection'))`
- 迁移规则（`user_version: 9 -> 10`）：
  - 事务内检查 `table_info(events)`，若缺失 `kind` 则 `ALTER TABLE events ADD COLUMN kind TEXT NOT NULL DEFAULT 'project' CHECK(kind IN ('project','domain','practice','collection'))`（存量 23 个事件无损默认 `'project'`，后续在 Step 2 按盘面清单调整）。
  - 参照现有 `events_priority_*_guard` 模式，新增 `events_kind_insert_guard` 与 `events_kind_update_guard` 触发器，并在 `migrateDatabase` 末尾追加非法 `kind` 完整性校验。

### 2.2 新增 `focus_items` 表（支持事件级与任务级关注）
```sql
CREATE TABLE IF NOT EXISTS focus_items (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  task_id TEXT REFERENCES tasks(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL
);

-- SQLite 中 UNIQUE(event_id, task_id) 无法约束 task_id IS NULL 的重复行，因此使用两条部分唯一索引
CREATE UNIQUE INDEX IF NOT EXISTS focus_items_event_only_idx
  ON focus_items(event_id) WHERE task_id IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS focus_items_event_task_idx
  ON focus_items(event_id, task_id) WHERE task_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS focus_items_event_id_idx
  ON focus_items(event_id);
```

- **数据一致性不变量**：
  1. `task_id = NULL` 表示关注整个事件；`task_id != NULL` 表示关注该事件下某个具体任务。
  2. 若 `task_id != NULL`，该 task 必须归属同一 `event_id`（写入时事务校验；跨事件 `task move` 时同步修正 `focus_items.event_id`）。
  3. 已归档事件不允许加入 `focus_items`；事件被归档时自动清除其名下全部 `focus_items`。
  4. 任务或事件被删除时，由外键 `ON DELETE CASCADE` 自动清理。

### 2.3 备份契约与向后兼容（`backupEnvelopeSchema`）
- `backupEnvelopeSchema.events[]` 新增：`kind: eventKindSchema.default('project')`
- `backupEnvelopeSchema` 顶层新增：`focusItems: z.array(focusItemSchema).default([])`
- **导入兼容**：
  - 导入旧版 JSON 备份（无 `kind` 与 `focusItems`）时，Zod 自动补全 `kind = 'project'`、`focusItems = []`，100% 兼容历史备份。
  - 导入新备份时，按外键顺序先插入 `events` / `tasks`，再校验并插入 `focusItems`（跳过指向已归档事件的无效项或校验报错）。
  - 单事件导出 `GET /api/events/:id/export` 同步包含该事件的 `kind` 与其 `focusItems`。

---

## 3. 后端契约与 API 设计

涉及文件：`packages/contracts/src/index.ts`、`apps/api/src/store.ts`、`apps/api/src/app.ts`。

### 3.1 新增/扩展 Zod Contracts
```ts
export const eventKindSchema = z.enum(['project', 'domain', 'practice', 'collection']);

export const focusItemSchema = z.object({
  id: z.string().uuid(),
  eventId: z.string().uuid(),
  taskId: z.string().uuid().nullable(),
  createdAt: z.string()
});

export const createFocusInputSchema = z.object({
  eventId: z.string().uuid(),
  taskId: z.string().uuid().nullable().optional()
});

export const moveTasksInputSchema = z.object({
  targetEventId: z.string().uuid(),
  taskIds: z.array(z.string().uuid()).min(1)
});
```
- **`EventSummary` 与 `EventGraph` 扩展字段**：
  - `kind: EventKind`（默认 `'project'`）
  - `isFocused: boolean`（该事件是否存在任意 `focus_items`，含事件级或任务级）
  - `isEventFocused: boolean`（是否存在 `taskId === null` 的整事件关注）
  - `focusedTaskIds: string[]`（该事件下被单独关注的任务 ID 列表）
  - *收益*：前端列表页、首页和详情页一次请求即拿到完整关注状态，零 N+1 查询。

### 3.2 Events API 扩展
- `GET /api/events` 新增查询参数：
  - `kind?: 'project' | 'domain' | 'practice' | 'collection'`
  - `focused?: 'true' | 'false'`
  - 保留 `active?: 'true' | 'false'`、`status`、`priority`、`labelId`、`archived`、`search`
- **`?focused=true` 排序与预览构建规则**：
  - 排序与现有 `?active=true` 完全一致：`in_progress` 在前 → `paused` 在后 → 其他状态（`awaiting_progress / ready / creating / completed`）→ `priority`（`high > medium > low`）→ `updatedAt` 降序 → `id`。
  - 预览数据构建：当事件存在 `focusedTaskIds` 时，`previewFocusTaskId` 优先选取被关注的任务（按 `in_progress > paused > not_started > completed`、`statusChangedAt` 降序），确保 `previewTasks` 与 `previewLatestComments` 覆盖所有 `focusedTaskIds`（即使某些被关注任务仍处于 `not_started`）。
- `POST /api/events`、`PATCH /api/events/:id`：支持传入 `kind`；`POST /api/events/:id/copy` 继承源事件 `kind`（不复制 `focus_items`）。
- `POST /api/events/:id/archive`：事务内同时 `DELETE FROM focus_items WHERE event_id = ?`。

### 3.3 Focus API（常规读写，Bearer Token 放行）
- `GET /api/focus`：返回 `{ items: FocusItem[], events: EventSummary[] }`（按 `?focused=true` 规则排好序的聚合事件列表 + 原始 `focus_items`）。
- `POST /api/focus`：请求体 `{ eventId, taskId?: string | null }`。
  - 校验事件存在且未归档（已归档返回 400）；若传 `taskId`，校验任务存在且 `task.eventId === eventId`。
  - 幂等写入：若已存在相同 `(eventId, taskId)` 关注项，直接返回已有记录（200）；新创建返回 201。
  - **绝不修改任务状态**。
- `DELETE /api/focus/:id`：按 `focusItem.id` 删除（204）。
- `DELETE /api/focus`（支持 query `?eventId=<uuid>&taskId=<uuid>`，不传 `taskId` 时若传 `scope=event` 删除整事件关注，传 `scope=all` 清空该事件全部关注项，默认 `scope=all`）：方便前端卡片「取消关注」按钮与 CLI 一次调用。

### 3.4 任务状态流转与 Focus 联动（`POST /api/tasks/:id/transition`）
- 仅在 `toStatus === 'completed'` 时触发保守联动（同一事务内）：
  1. 若存在 `focus_items` 命中 `(event_id = task.eventId, task_id = task.id)`，自动删除该条任务级 Focus，标记 `focusRemoved = true`。
  2. 若 `focusRemoved === true`，查询该任务的直接后继任务（`dependencies.source_task_id = task.id` 且目标任务 `status !== 'completed'` 且尚未在 `focus_items` 中），作为 `suggestedNextTasks: Array<{ id, title, status }>` 随响应返回。
  3. 响应保持向后兼容：`{ task, focusRemoved?: boolean, suggestedNextTasks?: Array<{ id: string; title: string; status: TaskStatus }> }`。
- 开始/暂停任务不会自动增删 Focus；事件级 Focus（`task_id IS NULL`）不会因单个任务完成而自动移除。

### 3.5 无损批量任务迁移 API（`POST /api/tasks/move`，常规读写，Bearer Token 放行）
- 请求体：`{ targetEventId: string, taskIds: string[] }`（去重后至少 1 个）
- 校验规则：
  1. 目标事件存在且未归档；
  2. 所有 `taskIds` 均存在、归属同一个源事件、且源事件未归档、且 `sourceEventId !== targetEventId`（否则返回 400）。
- 事务内执行（100% 原子性）：
  1. **完整保留任务实体与历史**：仅更新 `tasks.event_id = targetEventId` 与 `position_x / position_y`（将迁入任务块整体平移至目标事件当前画布最右侧 `maxX + 320`，保持块内相对布局不重叠），**任务 UUID、`status`、`createdAt`、`statusChangedAt`、全部 `task_comments` 与 `task_state_changes` 零改动完整保留**。
  2. **依赖边精准处置**：
     - 两端都在 `taskIds` 集合内的边（内部边）：`UPDATE dependencies SET event_id = targetEventId` 完整保留；
     - 仅一端在 `taskIds` 集合内的边（跨事件断边）：记录 `{ id, sourceTaskId, targetTaskId, sourceTitle, targetTitle }` 后删除。
  3. **Focus 同步迁移**：`UPDATE focus_items SET event_id = targetEventId WHERE task_id IN (taskIds)`（若目标事件已存在重复则忽略去重）。
  4. 刷新源事件与目标事件的 `updatedAt`。
- 返回值：
  ```json
  {
    "sourceEventId": "...",
    "targetEventId": "...",
    "movedTaskIds": ["..."],
    "preservedDependencyCount": 3,
    "removedDependencies": [
      { "id": "...", "sourceTaskId": "...", "targetTaskId": "...", "sourceTitle": "...", "targetTitle": "..." }
    ]
  }
  ```

---

## 4. Web 前端交互与视觉设计

涉及文件：`apps/web/src/components/Shell.tsx`、`apps/web/src/pages/ActivePage.tsx`（升级为 Focus 首页）、`apps/web/src/pages/EventsPage.tsx`、`apps/web/src/pages/EventEditorPage.tsx`、`apps/web/src/components/EventFormDialog.tsx`、`apps/web/src/components/KindBadge.tsx`（新增）、`apps/web/src/components/FocusCardBody.tsx`（新增）、`apps/web/src/styles.css`。

### 4.1 首页（`/`）「当前关注」与「全部活跃」切换
- 侧边栏第一项文案更新为「当前关注」（图标可用 `Crosshair` / `Pin` 或保留 `Activity`，路由保持 `/`）。
- 页头结构：
  - 左侧：标题「当前关注」+ 同行轻量汇总（如 `进行中 4 · 已暂停 1` 或 `共关注 6 项`）
  - 右侧操作区：轻量模式切换分段（`当前关注 | 全部活跃`，切到「全部活跃」即请求 `?active=true`，兼容原使用习惯）+ `导出快照` + `新建事件`。
- **空态引导**（升级初期 `focus_items` 为空时尤为重要）：
  - 若处于「当前关注」且列表为空，显示友好空态：「还没有加入关注的事件或任务」，并提供两个直达按钮：`查看全部活跃`、`前往全部事件挑选`。
- **导出快照**：`html-to-image` 保持工作，快照头文案随当前模式显示 `SAGNEX · 当前关注` 或 `SAGNEX · 活跃事件`。

### 4.2 卡片聚合与按 `EventKind` 差异化展示
沿用刚刚上线的单网格与视觉层级（进行中纯白 `#ffffff` + 轻投影；已暂停微暖灰石 `#f4f1ea`；高优左红条 `--card-priority-stripe`；页脚状态锚点）：

| 视觉元素 | `project`（项目） | `domain`（领域） | `practice`（修炼） | `collection`（清单） |
| :--- | :--- | :--- | :--- | :--- |
| 类型徽标（标题行） | 静默不显示（默认形态） | 淡灰 `领域` 小标 | 淡灰 `修炼` 小标 | 淡灰 `清单` 小标 |
| 右上角完成进度条 | **显示**（`done/total` + 进度条） | **隐藏**（保留活跃任务计数） | **隐藏** | **隐藏**（可显示待处理数） |
| 中间内容区默认态 | **238px `ActiveFocusGraph` DAG 预览**（轮播优先锁定 `focusedTaskIds`） | **轻量进展卡**（聚焦任务 + 最新评论摘要） | **轻量进展卡**（聚焦任务 + 最新评论摘要） | **轻量进展卡**（聚焦任务 + 最新评论摘要） |
| 中间内容区切换 | 保持 DAG 预览 | 卡片右上角/内容区底部提供 `展开 DAG` / `收起 DAG` 按钮，按需切换 `ActiveFocusGraph` | 同左 | 同左 |

- **轻量进展卡（`FocusCardBody`）内容规范**（保持与 238px 预览区协调的清爽节奏，支持滚动或最多展示 3~4 条聚焦项 + `+N 项`）：
  - **展示哪些任务**：
    - 若该事件存在任务级关注（`focusedTaskIds.length > 0`），**严格只列这些被关注的任务**（按进行中/暂停/未开始排序）；
    - 若仅存在整事件关注（`isEventFocused && focusedTaskIds.length === 0`），列出该事件当前 `in_progress / paused` 任务；若均无活跃任务（如刚关注的 `not_started` 任务或修炼事件），列出最近更新的 3 条未完成任务。
  - **每条任务行**：状态圆点/图标 + 任务标题（可点击直接跳转 `/events/:id?task=:taskId`）+ 该任务最新 1 条评论的单行截断摘要（若有评论），让用户一眼恢复上下文。
  - **快捷取消关注**：首页每张卡页脚右侧（时间旁）或右上角提供一个轻量图标按钮（如 `BookmarkMinus` / `PinOff`，`aria-label="移出关注"`），点击直接移出该事件在首页的关注项（不改变任何任务状态）。

### 4.3 加入/移出 Focus 的入口与后继轻提示
- **`EventsPage`（全部事件页）**：
  - 筛选栏新增 `kind` 下拉/分段筛选（`全部类型 / 项目 / 领域 / 修炼 / 清单`），状态分段增加或兼容「仅活跃」筛选；
  - 每张事件瓦片菜单与头部新增一键「加入关注 / 移出关注」按钮；非 `project` 瓦片同步显示淡灰类型小标。
- **`EventEditorPage`（事件详情页）**：
  - 顶部命令栏新增「关注此事件 / 已关注」切换按钮；
  - 右侧事件 Inspector 新增 `类型`（`EventKind` 分段选择器，4 项）；
  - 单任务详情面板新增「关注此任务 / 已关注」按钮（`taskId` 级关注）；
  - 当在详情页完成一个被关注的任务且后端返回 `suggestedNextTasks` 非空时，在页面顶部/底部展示一条非阻断轻提示条（例如：`已完成并移出关注，是否将后继「XXX」加入关注？ [加入关注] [忽略]`）。
- **`EventFormDialog`（新建事件）**：新增 `类型` 分段选择器（默认 `项目`）。

---

## 5. CLI 与 Agent 工作流扩展

涉及文件：`packages/cli/src/client.ts`、`packages/cli/src/commands.ts`、`packages/cli/src/index.ts`、`packages/cli/src/planner.ts`、`D:\Projects\tools\skills\sagnex\SKILL.md`。

### 5.1 新增与升级命令

| 命令 | 用法与行为 |
| :--- | :--- |
| `sagnex focus list` | 查看当前所有 Focus 项（按事件聚合展示，含类型、优先级、聚焦任务短 ID 与最新评论） |
| `sagnex focus add <event> [--task <task>]` | 关注整个事件，或传 `--task` 关注该事件下指定任务（模糊匹配沿用铁律：多候选报错不盲猜） |
| `sagnex focus rm <event> [--task <task>]` | 移出指定任务关注；不传 `--task` 时移出该事件全部关注项 |
| `sagnex task move <task1,task2,...> --to <target-event> [--from <source-event>]` | 无损批量迁移任务；支持逗号分隔短 ID/标题；完成后清晰打印迁移数量、保留的内部边数、以及被断开的跨事件边列表 |
| `sagnex brief` | **默认切换为 Focus 主视图**：展示「当前关注事件与聚焦任务（含最新评论）」+「仅从 `project` 类型抽取的 Ready Queue」；若 Focus 为空则友好提示并附带提示可用 `--active` 查看活跃事件 |
| `sagnex brief --active` / `--all` | 保留按旧逻辑查看全部活跃事件，或 `--all` 查看全盘（含非 project 的 Ready Queue） |
| `sagnex brief --cache` | 输出 **5~12 行极简纯文本 L1 Cache 清单**（聚焦的核心动作 + 持续修炼提醒），可直接复制到本地便签 |
| `sagnex list --kind <kind> --focused` | 支持按事件类型和关注状态过滤 |
| `sagnex event edit <event> --kind <kind>` | 修改事件类型 |
| `sagnex plan --file plan.json` | JSON Schema 新增可选 `"kind"` 字段（默认 `"project"`） |
| `sagnex done <task>` | 若该任务自动移出 Focus 且后端返回 `suggestedNextTasks`，终端输出提示行及后继短 ID（可直接跟一句 `sagnex focus add ...`） |

---

## 6. Step 2：线上 23 事件无损盘面重构清单（开发上线后执行）

上线 v10 后，按以下安全顺序（全量只读备份 → 建标签 → 建新卡 → `task move` 无损拆迁 → 调 `kind / priority / focus`）将你现有 23 事件 + 本地便签一次性理顺，**零删除、历史 100% 保留**：

### 6.1 标签收敛（15 → 8 个正交领域标签）
- 保留/规范为：**`HPC`**、**`LLM`**、**`Systems`**、**`Research`**、**`Career`**、**`Engineering`**、**`Life`**、**`Admin`**（外加如有需要可保留 `数学`，其余一次性重复标签迁移后在 Web 端清理）。

### 6.2 现有 23 事件 + 便签全量落位

| 类型 (`kind`) | 事件 | 优先级 | 迁移方式与说明 |
| :---: | :--- | :---: | :--- |
| **`project`** | **2027 暑期实习 · 大模型推理优化** | `high` | 新建：聚合面试目标、CUDA 案例、SGLang PR、量化分析、算法冲刺、简历投递 |
| **`project`** | **硕士毕业课题 · VLM 台风** | `high` | 新建 + `task move` 从 `课题组横向` 无损迁入台风相关任务（保留评论与边），引接 `硕士研究方向` 论文路径，补齐三模块节点 |
| **`project`** | **全球降雨数据集标注** | `medium` | 新建 + `task move` 从 `课题组横向` 无损迁入非洲数据集与 `IFS 数据补充`（做完即归档） |
| **`project`** | **农业大模型 · 多模态与多时相调研** | `medium` | 新建 + `task move` 从 `课题组横向` 无损迁入光学/SAR（含 MaRS 评论）与多时相融合任务 |
| **`project`** | **技术博客 · SGLang GDN 状态量化** | `medium` | 新建：把便签中的 GDN 量化博客独立为可验收短周期交付项目 |
| **`project`** | **ml-colab 架构优化** | `low` | 新建：目标设置 → 方案讨论 → 实现验证（不忙时不放进 Focus） |
| **`project`** | **考驾照** | `low` | 保留原事件，合并去重 `研二下学车`，不放进 Focus |
| **`domain`** | **10 张既有技术领域卡** | `medium/low` | 全部保留（`CUDA 算子与编译器`、`LLM 推理引擎与服务` 设 `medium`，其余 8 张 `GPU微架构 / 通信并行 / OS / 编译原理 / 训练框架 / 模型架构 / 多模态 / 数学` 设 `low`），仅对当下真在练的 NCU / SGLang 任务开启任务级 Focus |
| **`practice`** | **英语**、**运动**、**音乐**、**算法训练** | `medium/low` | 原 `语言能力` 改名 `英语`、原 `运动`（滑板/滑雪移入 Someday）与 `音乐` 转为 `practice`，新建 `算法训练`（承接 LeetCode/算法练习）；仅按需 Focus 当下在练项 |
| **`collection`** | **Inbox（收件箱）**、**Someday（未来兴趣与愿望）**、**课题组报销** | `low` | 原 `待规划事件集合` 清理假 `活跃标记` 后拆分为 `Inbox` 与 `Someday`（用 `task move` 迁入 `画画/摄影/围棋/滑板/滑雪/股票量化/比赛`，原空壳事件归档）；原 `课题组报销` 转为 `collection` 并删掉假汇集节点 `完成报销` |
| **Archived** | `硕士阶段实习`、`课题组协作与横向 · 历史记录`（原 `课题组横向` 剩余已完结项）、`硕士研究方向`、`待办`、已合并的旧空壳 | — | 纯粹的历史归档，零污染主存与 Focus |

### 6.3 L1 便签 ↔ Sagnex 日常同步纪律
- **早开工**：运行 `sagnex brief --cache`（或扫一眼首页 Focus），把今天要推的 1~3 个具体动作写进本地便签。
- **白天**：只在本地便签操作，随手勾选与记碎片。
- **晚回写（口述或贴图给 Agent）**：普通推进 `[x]` 写 `comment`，只有明确满足完成标准（或标注 `!done`）才调 `done`；新冒出的跨日项目由 Agent 写入 `Inbox` 或对应事件。

---

## 7. 验证与上线标准

### 7.1 必补单元测试（`corepack pnpm test`）
1. **DB 迁移与完整性（`apps/api/src/database.test.ts`）**：v9→v10 自动迁移、非法 `kind` trigger 拦截、`focus_items` 两条部分唯一索引防重复校验。
2. **Store & API（`apps/api/src/store.test.ts`、`app.test.ts`）**：
   - `focus` 增删幂等、禁止关注已归档事件、归档自动清理 Focus、完成被关注任务自动移出并返回 `suggestedNextTasks`；
   - `task move` 批量迁移保留 UUID/评论/历史/内部边、断开并准确上报跨事件边、同步更新 `focus_items.event_id`；
   - `GET /api/events?focused=true` 排序与 `previewFocusTaskId` 优先锁定聚焦任务；
   - 旧版（无 `kind` / 无 `focusItems`）与新版 JSON 备份导出/导入全兼容；Bearer Token 放行 `focus` 与 `task move` 且原有 5 个破坏性 403 硬护栏不退化。
3. **Web UI（`apps/web/src/pages/ActivePage.test.tsx` 等）**：
   - 首页默认展示 Focus 视图及「当前关注 / 全部活跃」切换、空态引导；
   - `project` 默认展示 DAG、`domain/practice/collection` 默认展示轻量进展卡（含最新评论）+ 隐藏进度条 + 点击「展开 DAG」切换正常；
   - `EventsPage` 类型筛选与 `EventFormDialog` 类型创建。
4. **CLI（`packages/cli/src/*.test.ts`）**：`focus list/add/rm`、`task move` 汇总与断边输出、`brief` 默认 Focus 视图与 `--cache` 紧凑输出、`brief` Ready Queue 仅从 `project` 抽取。

### 7.2 发布与验收流水线
1. 本地 `build` / `typecheck` / `test` / `lint` 全部通过（0 错误）；
2. 提交并推送至 `origin/codex/secure-access-frp-caddy`；
3. `545server1` 上先用 Python `sqlite3` backup API 备份 `data/sagnex.sqlite` → `git pull` → `./sagnex.sh update` → 确认 `api / web / caddy` 全部 `healthy` → 本机跑 `sagnex.cmd doctor`；
4. 确认线上升级平滑无误后，再执行 **Step 2** 的 23 事件无损盘面重构。
