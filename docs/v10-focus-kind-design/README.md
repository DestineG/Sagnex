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

## 4. 此前讨论的阶段性状态（仅供参考）

> **给后续 Agent 的协作提示**：本目录当前处于**设计打磨阶段**（尚未进入写代码阶段）。以下记录的是此前几轮讨论的初步倾向与未决点，如你认为某些设计与顶部「用户原始需求」主线不合或过于复杂，请直接与用户讨论调整，不必受限于既有草稿。

### 此前讨论的初步倾向（仅供参考，可随时质疑与调整）
- **核心定位**：「人生演进主存 + 阶段推进引擎」双核，沉淀粒度为「里程碑 + 关键进展与决策」。
- **生态分工**：独立轻量便签小 App（自带 MCP，与 Sagnex 解耦）负责 L1 日常；HTTP API 为唯一核心，**Sagnex MCP Server 与 `@sagnex/cli` 共享 Client / 解析 / 护栏**；Web 定位为管理台。
- **核心机制**：引入任务级/事件级 **`FocusItem`**（首页升级为「当前关注」并保留「全部活跃」切换，沿用自动排序，保守生命周期联动）、4 种 **`EventKind`**（`project / domain / practice / collection`，差异化展示进度条与卡片体）、以及无损批量迁移 **`task move`**（保留原 UUID、评论、状态历史与内部边）。
- **备份与安全**：JSON 备份完整包含新字段并向后兼容旧备份；严守现有 403 破坏性硬护栏与 409 软依赖确认规则，绝不直接读写 `sagnex.sqlite`。

### 待后续进一步完善拍板（尚未合入 `03-v10-design.md`）
1. **稳态底层骨架的 3 个轻量候选原语**（目标是一次搭稳、3~5 年只做加法）：
   - `Event.summary`（可空结项/阶段复盘总结）
   - `Comment.kind`（`note | decision | milestone`，平替独立决策日志表）
   - `EventRelation`（事件间轻量多对多关联边，表达战役演进与点亮技能树）
2. **Sagnex MCP Server 详细工具集设计**：Tool 命名、参数 Schema、与 `packages/cli` 共享核心代码的包结构拆分（如抽离 `@sagnex/core-client` 或在 `packages/mcp` 复用）。
3. **Step 2 盘面重构细节**：8 个正交标签的最终中/英文命名及首批 Focus 列表确认。

---

## 5. 本地验证与开发约定

```powershell
# 在仓库根目录 D:\Projects\tools\Sagnex 执行
corepack pnpm -r --sort build
corepack pnpm -r --if-present typecheck
corepack pnpm -r --if-present test
corepack pnpm lint
```
