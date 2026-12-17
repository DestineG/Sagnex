# Sagnex v10 架构升级设计文档索引（Agent 速览简介）

> ### 用户原始需求（第一性原理，切勿偏离）
>
> 我想用 Sagnex 完整保留我的人生流程，把它作为唯一的「主存」；平时大部分时间我只想看一个极轻的便签（作为「L1 Cache」，只放当下正在做的事，后续考虑做成独立小 App 并带 MCP）。日常轻量的增删查改与同步，尽量交给 Agent 通过 MCP 自动化完成；需要重度编排、梳理结构或复盘时，我才自己打开 Sagnex Web 管理台。
>
> 目前的痛点是：Sagnex 里东西一多就显得很乱，导致我最近几乎不用它、全退回了本地便签。我希望把整体框架**尽量一次性想清楚做稳**（后面只小修小补、不再大改骨架），同时保持克制、**不要过度设计**。
>
> *（给阅读本目录的 Agent：`00~03` 文档仅是此前几轮讨论的阶段性草稿与参考，并非最终定论。请先基于上面这段原始需求独立思考，不要被已有设计里的冗杂细节带偏；如果发现现有设计中有与上述主线目标不合、过度复杂或不够顺手的地方，请直接向用户指出并展开交流，提出更合适、更简洁的设计方案。）*

---

## 1. Sagnex 项目速览

**Sagnex** 是一个本地优先、自托管的个人事件与任务依赖图（DAG）规划系统，正在从「单项目执行工具」演进为 **「完整人生流程主存 + 阶段推进引擎」**。

- **当前基线**：分支 `codex/secure-access-frp-caddy`（`HEAD=2bd356b`），SQLite `user_version = 9`，全仓 108/108 单测通过，已上线 Docker Compose（`api` + `web` + `caddy`）。
- **技术栈（pnpm monorepo，Node >= 20）**：
  - `apps/api`：Fastify + Drizzle ORM + better-sqlite3（核心状态机、Bearer Token 鉴权、403 高危端点硬护栏、JSON/WebDAV 备份）
  - `apps/web`：React + Vite + React Flow（含多连通分量 2D 自动布局、事件 3 档优先级、单网格活跃页白卡/微暖灰石视觉体系）
  - `packages/contracts`：前后端与 CLI 共享的 Zod Schema 与类型契约
  - `packages/cli`：面向终端与 Agent 的 `@sagnex/cli`
- **关键代码入口**：
  - 共享契约：`packages/contracts/src/index.ts`
  - 数据层与迁移：`apps/api/src/schema.ts`、`apps/api/src/database.ts`、`apps/api/src/store.ts`
  - 接口与鉴权：`apps/api/src/app.ts`、`apps/api/src/auth.ts`
  - Web 核心页：`apps/web/src/pages/ActivePage.tsx`、`EventsPage.tsx`、`EventEditorPage.tsx`、`apps/web/src/styles.css`
  - CLI 入口：`packages/cli/src/index.ts`、`commands.ts`、`client.ts`
  - 其他仓库文档：`docs/https-certificates.md`（HTTPS 自签证书与部署说明）

---

## 2. 本次 v10 升级要解决什么问题

用户希望实现类计算机存储层次的个人规划体系：
- **Sagnex = 完整人生流程主存（Single Source of Truth）**，同时承载阶段项目、长期知识领域、持续修炼与远期清单；
- **独立轻量便签小 App = L1 Cache**（未来单独开发，带独立 MCP，平时大部分时间只看便签）；
- **AI Agent + Sagnex MCP = 日常轻量控制层**，**Sagnex Web = 重度编排与周期复盘管理台**。

当前 v9 的核心痛点在于：所有事件共用单一形态（都被迫表现为带进度条的项目），且首页把「任务状态（已开始/暂停）」与「当前注意力（是否要看）」强绑定，导致主存越完整、首页与 `Ready Queue` 越杂乱，最终用户退回纯本地便签。

---

## 3. 目录文档与建议阅读顺序

| 顺序 | 文件 | 定位与阅读重点 |
| :---: | :--- | :--- |
| **1** | [00-design-goals.md](./00-design-goals.md) | **先读这份**。顶层设计目标、三端解耦架构（独立便签 MCP ↔ Agent ↔ Sagnex MCP + Web 管理台）、记录深度边界、反膨胀约束、稳态骨架的「已锁定 vs 待拍板」清单与成功标准。 |
| **2** | [01-problem-prompt.md](./01-problem-prompt.md) | 真实问题背景、线上 23 个事件 / 111 个任务 / 15 个标签的现状盘面、用户实际在用的本地便签原文与 4 个原始咨询问题。 |
| **3** | [02-external-review.md](./02-external-review.md) | 外部完整架构评审与个人规划方法论建议原文（提出了 Focus L2 解耦、4 种 `EventKind`、引用关系、便签同步纪律等关键视角）。 |
| **4** | [03-v10-design.md](./03-v10-design.md) | 基于多轮交互问答落成的 **v10 工程详细设计初稿**（DB v10 Schema、Focus API、无损批量迁移 `task move`、Web 差异化卡片、CLI 扩展、23 事件重构清单与测试验收）。 |

---

## 4. 当前设计状态（Phase 0 已定稿，进入 Phase 1 契约冻结）

> **给后续 Agent 的协作提示**：本目录已完成 **Phase 0 红蓝架构评审**（`astra high` + `neon xhigh` 独立评审并经用户 5 项终局取舍拍板），[03-v10-design.md](./03-v10-design.md) 已更新为 **Phase 0 定稿蓝图**。如在实现中发现与顶部「用户原始需求」冲突或可进一步简化的点，仍可直接向用户指出并讨论。

### 已拍板定稿的核心骨架（详见 `03-v10-design.md`）
- **核心定位**：「人生演进主存 + 阶段推进引擎」双核，沉淀「里程碑 + 关键进展与决策」，模块化单体一次立稳。
- **生态分工**：独立轻量便签小 App（未来单独开仓，带独立 MCP）做 L1；HTTP API 唯一内核 → `packages/contracts + core + sdk` → **`packages/mcp`（一等公民 MCP）** + **`packages/cli`（薄壳）**；Web 重构为 4 入口管理台（`聚焦工作台 / 主存全景 / 演进复盘 / 系统设置`）。
- **高严谨数据底座（SQLite v10）**：`Event(+kind/+summary/+revision)` 按 `kind` 解耦状态机；`task_layouts` 坐标解耦；`tasks.archived_at` + `dependencies.retired_at` + `task_moves` 零删留痕；`comments`（XOR 事件/任务 + `note|decision|milestone`）；`focus_items`（XOR + `priority` 主序 + 完成自动移出与后继轻提示）；`event_relations`（极简 2 态 `follows | contributes_to`）；`operation_receipts` 通用幂等收据；`schemaVersion=4` 备份与 `v3→v4` 适配；API 内置每日 SQLite Online Backup 滚动热备 + 可选 WebDAV 自动同步。

### 下一步执行路线
1. **Phase 1（契约冻结）**：`astra high` 主笔 + `neon xhigh` 审阅，落地 `packages/contracts` 与 `packages/core` 终版接口。
2. **Phase 2（三路零冲突并行）**：`astra high`（`apps/api`）、`neon xhigh`（`apps/web`）、`astra medium`（`packages/sdk + mcp + cli`）。
3. **Phase 3（交叉审计与发布）**：互审 + 全仓 `build/typecheck/test/lint` + 副本迁移演练 + `545server1` 部署。
4. **Phase 4（线上 23 事件无损盘面重构）**：仅在 v10 线上稳跑后通过 HTTP/MCP 执行 `task move` 与标签/Focus 初始化。

---

## 5. 本地验证与开发约定

```powershell
# 在仓库根目录 D:\Projects\tools\Sagnex 执行
corepack pnpm -r --sort build
corepack pnpm -r --if-present typecheck
corepack pnpm -r --if-present test
corepack pnpm lint
```
