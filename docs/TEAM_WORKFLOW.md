# Sagnex Suite 多智能体工程协作规范（模型无关配方）

本文档沉淀 Sagnex 及其配套仓库（`sagnex-suite`：`Sagnex` / `Slip` / `skills`）在长期迭代中验证有效的多智能体工程协作模式。

文档**不绑定任何具体模型名称、账号、本机路径或运行时会话 ID**，仅定义角色拓扑、抽象能力画像、读写隔离边界与放行门禁。新会话或换机接手时，主控 Agent 可按本文档结合当下可用的模型池动态组队。

---

## 1. 核心原则（四权分立 + 双终审放行）

1. **主控不写业务代码**：主控（Coordinator）只负责需求澄清、规格拆单、派发编排、跨仓集成验证、Git 提交推送与部署发布，严禁绕过实现与评审流程直接手写业务代码。
2. **分仓唯一写者（隔离写域）**：每个独立仓库在同一时间仅由一名专属实现工程师负责代码与测试写入，天然避免并发写冲突与上下文污染。
3. **读写严格分离的双终审**：架构/安全代码审查与产品/交互验收均采用**只读角色**执行，严禁审阅者直接改写业务文件，也严禁作者自签放行；须**双方均签发 `PASS`** 后主控方可提交与发布。
4. **实证优先，拒绝口头放行**：所有 P0/P1 修复与关键架构变更必须附可重复运行的自动化测试与真实环境冒烟证据；红队审查优先采用真实依赖/内存复现，不靠静态猜测。

---

## 2. 角色拓扑与抽象能力画像

以下为完整常态配置（按任务风险裁剪：纯文档或极小改动可跳过视觉顾问；核心数据层、安全权限、并发或跨端交互必须启用完整双审）：

| 席位 | 权限与隔离 | 核心职责 | 抽象能力画像 |
|---|---|---|---|
| **主控官（Coordinator）** | 全局编排、只读审阅、集成测试、Git/发布 | 对齐用户意图、冻结规格单、派发工单、汇总冲突、执行端到端验收与上线 | 强任务拆解与多方综合能力、稳定的工具编排与指令遵循、良好的人机沟通表达 |
| **首席架构师 & 代码红队（Architect / Red-Team）** | **只读**，可跨仓查阅上下文 | 架构方案定稿、并发/幂等/安全/权限红队审查、构造边界复现、签发技术 `PASS` | 顶级系统设计与对抗性推理能力、深度代码与协议审计能力、能识别隐蔽状态竞态与安全越界（建议与编码主力跨谱系或更高推理档位） |
| **产品经理 & UX 验收官（Product / UX Lead）** | **只读**，专注需求与交互面 | 方案交互设计、文案与信息架构收敛、日常高频场景走查、文档契约一致性质检、签发体验 `PASS` | 顶级产品抽象与用户心智建模能力、长上下文全局一致性把控、能发现流程死锁与隐性体验退化 |
| **视觉 / 美术顾问（Visual Consultant · 按需）** | **只读**，脉冲式介入 | 配色、排版层级、间距导轨、主题适配与视觉降噪建议 | 强视觉审美与 UI/CSS 细节敏感度、克制的设计品味 |
| **分仓编码主力（Implementer × N）** | **唯一业务写者**，按仓库物理隔离 | 依据冻结规格实现功能、补齐单元/集成回归测试、跑通构建与 lint；不自行 commit/push 或操作线上进程 | 强工程落地与多语言编码能力（TypeScript / Rust / Node）、高测试覆盖自律、快速精准的返工收敛效率 |

### 跨仓库写域边界（`sagnex-suite`）

- **`Sagnex` 仓**（主存 API / Web / Core / SDK / CLI / MCP）：由 Sagnex 专属编码主力独占写入。
- **`Slip` 仓**（独立桌面便签 Rust Core / Tauri / Web / CLI / MCP）：由 Slip 专属编码主力独占写入；**铁律：源码与测试中对 Sagnex 保持 0 耦合引用**。
- **`skills` 仓**（Agent 技能与外部桥接脚本/私有账本）：由 skills 专属编码主力独占写入；承载 Sagnex 与 Slip 之间的全部桥接逻辑与安全护栏。

---

## 3. 标准执行流水线（S0 → S5）

```text
S0 需求对齐
   └─ 主控明确目标、边界与风险等级；涉架构/交互决策时并行咨询架构师与产品 UX 官

S1 规格冻结
   └─ 输出可执行规格单（契约、写域、安全红线、验收命令），确认后不随意中途漂移

S2 隔离实现
   └─ 对应仓库编码主力按规格编写代码 + 回归测试 + 独立构建（不破坏正在运行的桌面或线上进程）

S3 独立双审（并行只读）
   ├─ 首席架构师 & 代码红队：安全、权限、并发、幂等、边界复现审查
   └─ 产品经理 & UX 验收官：核心旅程、空态/错误恢复、文案与文档契约审查
      └─ 任一方给出 CHANGES_REQUESTED → 退回编码主力定向修复并补回归测试 → 复审直至双 PASS

S4 集成与实机验收
   └─ 主控执行全量测试、跨仓零耦合扫描、只读/受控实机冒烟，确认无残留与回归

S5 发布与归档
   └─ 主控按仓提交推送、执行安全备份后的服务更新或桌面热替换，向用户简明汇报实测结果
```

---

## 4. 工程红线（所有角色共同遵守）

- **数据与生产安全**：严禁直接手工修改生产 SQLite 数据库；一切数据变更通过官方 HTTP API / CLI / MCP 执行；服务升级与迁移前必须先留存一致性在线备份。
- **密钥零入仓**：任何账号邮箱、API Token、WebDAV 密码、私钥或机器专用环境配置仅存放在未跟踪的本机/服务端配置文件中，严禁写入代码、测试、文档或日志。
- **最小权限原则**：面向后台无人值守自动化任务，仅放行精确的固定子命令与有界输入通道，严禁放开通用写文件、裸 shell 或破坏性变更权限。
- **独立构建防占用**：桌面端或运行中服务在编码与验证阶段使用独立构建输出目录，双审 `PASS` 后再由主控统一停旧、替换、重启并核验进程。

---

## 5. 模型无关协作配方（YAML）

新会话可直接将以下抽象配方交由编排/组队技能，结合当下可用模型池求解具体绑定（模型偏好留空，按需现场匹配）：

```yaml
version: 1
summary: 四权分立、分仓唯一写者与独立双审放行的多仓工程协作配方
template:
  topology: P2+P3
  seats:
    - { stage: S0~S5, role: Coordinator, index: 1, write_scope: orchestration_and_release, needs: [] }
    - { stage: S0~S1, role: Architect_RedTeam, index: 1, write_scope: read_only, needs: [S0~S5/Coordinator/1] }
    - { stage: S0~S1, role: Product_UX, index: 1, write_scope: read_only, needs: [S0~S5/Coordinator/1] }
    - { stage: S0~S1, role: Visual_Consultant, index: 1, optional: true, write_scope: read_only, needs: [S0~S5/Coordinator/1] }
    - { stage: S2, role: Implementer, index: 1, write_scope: repo_isolated, needs: [S0~S1/Architect_RedTeam/1, S0~S1/Product_UX/1] }
    - { stage: S4, role: Architect_RedTeam, index: 1, write_scope: read_only, gate: veto, needs: [S2/Implementer/1] }
    - { stage: S4, role: Product_UX, index: 1, write_scope: read_only, gate: veto, needs: [S2/Implementer/1] }
capabilities:
  Coordinator:
    focus: [decomposition, orchestration, verification, release_management]
    constraints: [no_direct_business_code]
  Architect_RedTeam:
    focus: [system_architecture, security_audit, concurrency_idempotency, adversarial_repro]
    constraints: [read_only, independent_from_implementer, higher_or_cross_family_reasoning]
  Product_UX:
    focus: [product_design, interaction_flows, edge_case_ux, contract_consistency]
    constraints: [read_only, independent_from_implementer]
  Visual_Consultant:
    focus: [visual_hierarchy, typography, color_tokens, layout_polish]
    constraints: [read_only, on_demand]
  Implementer:
    focus: [production_coding, automated_testing, fast_iteration]
    constraints: [single_writer_per_repo, no_unreviewed_commit_or_deploy]
```
