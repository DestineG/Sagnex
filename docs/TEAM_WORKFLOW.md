# Sagnex Suite 多智能体工程协作规范（双小队 · 模型无关配方）

本文档沉淀 Sagnex 及其配套仓库（`sagnex-suite`：`Sagnex` / `Slip` / `skills`）在长期迭代中验证有效的多智能体工程协作模式，现已升级为 **「1 总控 + 产品设计小队 + 工程实施小队」的双小队架构**。

文档**不绑定任何具体模型名称、账号、本机路径或运行时会话 ID**，仅定义角色拓扑、抽象能力画像、读写隔离边界、分轨交付流水线与放行门禁。新会话或换机接手时，主控 Agent 可按本文档结合当下可用的模型池动态组队。

---

## 1. 核心原则（双小队制衡 + 唯一写者 + 跨家族双终审）

1. **主控不写业务代码**：主控（Coordinator）只负责需求澄清、规格冻结、跨小队派发与冲突裁决、跨仓集成验证、Git 提交推送与部署发布，严禁绕过实现与评审流程直接手写业务代码。
2. **设计小队全只读、实施小队单写者**：产品设计小队与首席架构师全部严格只读，不修改业务文件；每个独立仓库在同一时间仅由一名专属编码主力独占写入，天然消除并发写冲突与上下文污染。
3. **功能线与外观线分轨推进（复杂 UI 任务）**：涉及高交互前端或页面重构时，显式拆分为 **Phase 1（功能与交互线）** 与 **Phase 2（外观与视觉线）**，先跑通逻辑不变量与测试基线，再做视觉层次与细节精修，避免功能 Bug 与样式调优相互缠绕。
4. **跨家族独立双审放行**：每个交付阶段必须同时获得**技术红队（Chief Architect）**与**体验/视觉验收方（Product Lead 或 Art Director）**双 `PASS` 方可提交与发布；审阅席位优先与编码主力采用跨模型家族或更高推理档位，避免同源盲区。
5. **实证优先，拒绝口头放行**：所有 P0/P1 修复与架构变更必须附可重复运行的自动化测试（单测 + 真实浏览器 E2E）证据；视觉阶段必须附真实浏览器渲染的多场景截图（主视图、抽屉/弹层、批量/边界态、窄视口）供美术总监逐帧复核。

---

## 2. 双小队角色拓扑与抽象能力画像

以下为完整双小队配置（按任务风险按需裁剪：纯文档或极小改动可仅启用主控 + 编码主力 + 架构审查；纯后端/桥接任务可跳过美术总监与交互设计师；涉及核心交互与界面的重构启用完整双小队）：

### 2.1 总控层（1 席）

| 席位 | 权限与隔离 | 核心职责 | 抽象能力画像 |
|---|---|---|---|
| **主控官（Coordinator）** | 全局编排、只读核验、集成验收、Git/发布 | 对齐用户意图、拆分 Phase、冻结规格单、协调双小队分歧、执行上线备份与探活 | 强任务拆解与多方综合能力、稳定的工具编排与指令遵循、清晰克制的人机沟通表达 |

### 2.2 产品设计小队（3 席，全只读）

负责回答 **「做什么、为什么、怎么操作最顺手、视觉上如何克制好看」**，并掌管体验与视觉终审权：

| 席位 | 权限与隔离 | 核心职责 | 抽象能力画像 |
|---|---|---|---|
| **产品负责人（Product Lead）** | **只读**，面向需求与信息架构 | 定义目标心智、信息架构与范围边界、拦截过度设计、签发 **Phase 1 功能与体验 `PASS`** | 顶级产品抽象与用户心智建模能力、长上下文全局一致性把控、对“简单好用”有高辨识度 |
| **视觉 / 美术总监（Art Director）** | **只读**，面向视觉体系与实机截图 | 定义配色体系、留白呼吸感、卡片层次与组件降噪规范；复核实机多场景截图并签发 **Phase 2 视觉 `PASS`** | 强视觉审美、版式/间距/对比度敏感度、克制的设计品味与真实截图像素级找茬能力 |
| **交互设计师（Interaction Designer · 按需）** | **只读**，独立席位（建议跨家族） | 细化操作路径、快捷手势、多选/内联编辑/抽屉联动与状态流转边界，补充跨谱系交互视角 | 强微交互与状态机推演能力、关注高频路径的阻力与可访问性细节 |

### 2.3 工程实施小队（2 席常驻 + 跨仓扩展）

负责回答 **「能不能稳妥落地、不变量是否完好、有无隐蔽回归」**，实现代码与安全红队严格分离：

| 席位 | 权限与隔离 | 核心职责 | 抽象能力画像 |
|---|---|---|---|
| **首席架构师 & 代码红队（Chief Architect / Red-Team）** | **只读**，可跨仓查阅上下文 | 方案冻结前的工程可行性与不变量评审、并发/幂等/安全/可访问性红队审计、签发技术 `PASS` | 顶级系统设计与对抗性推理能力、深度代码与协议审计能力、能识别隐蔽状态竞态与边界回归（建议与编码主力跨谱系或更高推理档位） |
| **分仓编码主力（Lead Implementer × N）** | **唯一业务写者**，按仓库物理隔离 | 按冻结规格编写代码、补齐单测与真实浏览器 E2E、跑通全仓门禁、产出视觉验收截图；不自行 commit/push 或操作线上进程 | 强工程落地与多语言编码能力（TypeScript / Rust / Node）、高测试覆盖自律、快速精准的返工收敛效率 |

### 跨仓库写域边界（`sagnex-suite`）

- **`Sagnex` 仓**（主存 API / Web / Core / SDK / CLI / MCP）：由 Sagnex 专属编码主力独占写入。
- **`Slip` 仓**（独立桌面便签 Rust Core / Tauri / Web / CLI / MCP）：由 Slip 专属编码主力独占写入；**铁律：源码与测试中对 Sagnex 保持 0 耦合引用**。
- **`skills` 仓**（Agent 技能与外部桥接脚本/私有账本）：由 skills 专属编码主力独占写入；承载 Sagnex 与 Slip 之间的全部桥接逻辑与安全护栏。

---

## 3. 标准双小队流水线（S0 → S5）

```text
S0 需求对齐与分轨决策
   └─ 主控与用户明确目标、红线与范围；复杂 UI 任务拆为 Phase 1（功能线）与 Phase 2（外观线）

S1 产品设计小队出稿 → 首席架构师前置可行性审核 → 规格冻结
   ├─ 产品小队（Product Lead / Art Director / Interaction Designer）输出心智、交互与视觉方案
   ├─ 首席架构师前置审查：核对零迁表/零破坏性重构/既有状态机与契约兼容性
   └─ 主控冻结可执行规格单（契约、写域、红线、验收命令与截图清单）

S2 隔离实现与自检门禁
   └─ 对应仓库编码主力按规格实现 + 补齐单测/E2E + 跑通全仓门禁（build/typecheck/lint/test/e2e/diff）
      └─ 涉视觉阶段时，额外截取真实浏览器多场景截图供只读复核

S3 跨家族独立双审（并行只读）
   ├─ 技术红队（Chief Architect）：状态同步、并发幂等、安全权限、可访问性与零回归审查
   └─ 体验/视觉验收（Phase 1 由 Product Lead；Phase 2 由 Art Director）：核心旅程或实机截图逐帧核验
      └─ 任一方给出 CHANGES_REQUESTED → 退回编码主力定向修复并补回归测试 → 复审直至双 PASS

S4 集成与线上探活验收
   └─ 主控复核干净的工作区、零禁忌文案/零耦合扫描，确认无临时文件与回归

S5 备份、提交与发布
   └─ 主控按仓提交推送；上线前留存时间戳数据库备份 → 更新服务或热替换桌面端 → 执行线上健康与权限探活
```

---

## 4. 工程红线（所有角色共同遵守）

- **数据与生产安全**：严禁直接手工修改生产 SQLite 数据库；一切数据变更通过官方 HTTP API / CLI / MCP 执行；服务升级与迁移前必须先留存时间戳一致性备份。
- **密钥零入仓**：任何账号邮箱、API Token、WebDAV 密码、私钥或机器专用环境配置仅存放在未跟踪的本机/服务端配置文件中，严禁写入代码、测试、文档或日志。
- **最小权限原则**：面向后台无人值守自动化任务，仅放行精确的固定子命令与有界输入通道，严禁放开通用写文件、裸 shell 或破坏性变更权限。
- **独立构建防占用**：桌面端或运行中服务在编码与验证阶段使用独立构建输出目录，双审 `PASS` 后再由主控统一停旧、替换、重启并核验进程。

---

## 5. 模型无关双小队配方（YAML v2）

新会话可直接将以下抽象配方交由编排/组队技能，结合当下可用模型池求解具体绑定（模型偏好留空，按需现场匹配）：

```yaml
version: 2
summary: 双小队（产品设计小队 × 工程实施小队）、功能/外观分轨、分仓唯一写者与跨家族双审放行配方
template:
  topology: DualSquad_Coordinator_Plus_Two_Squads
  phases:
    - id: phase_1_functional
      reviewers: [Chief_Architect_RedTeam, Product_Lead]
      evidence: [unit_tests, e2e_tests, diff_check]
    - id: phase_2_visual
      optional: true
      reviewers: [Chief_Architect_RedTeam, Art_Director]
      evidence: [unit_tests, e2e_tests, real_browser_screenshots, diff_check]
  seats:
    - { squad: control, stage: S0~S5, role: Coordinator, index: 1, write_scope: orchestration_and_release, needs: [] }
    - { squad: product_design, stage: S0~S1, role: Product_Lead, index: 1, write_scope: read_only, needs: [S0~S5/Coordinator/1] }
    - { squad: product_design, stage: S0~S1, role: Art_Director, index: 1, optional: true, write_scope: read_only, needs: [S0~S5/Coordinator/1] }
    - { squad: product_design, stage: S0~S1, role: Interaction_Designer, index: 1, optional: true, write_scope: read_only, needs: [S0~S5/Coordinator/1] }
    - { squad: engineering, stage: S1, role: Chief_Architect_RedTeam, index: 1, write_scope: read_only, needs: [S0~S1/Product_Lead/1] }
    - { squad: engineering, stage: S2, role: Lead_Implementer, index: 1, write_scope: repo_isolated, needs: [S1/Chief_Architect_RedTeam/1] }
    - { squad: engineering, stage: S3, role: Chief_Architect_RedTeam, index: 1, write_scope: read_only, gate: veto, needs: [S2/Lead_Implementer/1] }
    - { squad: product_design, stage: S3, role: Product_Lead, index: 1, write_scope: read_only, gate: veto, phase: phase_1_functional, needs: [S2/Lead_Implementer/1] }
    - { squad: product_design, stage: S3, role: Art_Director, index: 1, optional: true, write_scope: read_only, gate: veto, phase: phase_2_visual, needs: [S2/Lead_Implementer/1] }
capabilities:
  Coordinator:
    focus: [decomposition, phase_splitting, cross_squad_mediation, verification, release_management]
    constraints: [no_direct_business_code]
  Product_Lead:
    focus: [product_mental_model, information_architecture, anti_overdesign, functional_ux_acceptance]
    constraints: [read_only, independent_from_implementer]
  Art_Director:
    focus: [visual_hierarchy, color_system, spacing_rhythm, real_screenshot_review]
    constraints: [read_only, independent_from_implementer, on_demand_for_ui]
  Interaction_Designer:
    focus: [micro_interactions, keyboard_pointer_flows, state_transition_edges, accessibility]
    constraints: [read_only, cross_family_preferred, on_demand_for_rich_ui]
  Chief_Architect_RedTeam:
    focus: [system_architecture, feasibility_gate, security_audit, concurrency_idempotency, adversarial_repro]
    constraints: [read_only, independent_from_implementer, higher_or_cross_family_reasoning]
  Lead_Implementer:
    focus: [production_coding, automated_unit_and_e2e_testing, screenshot_capture, fast_iteration]
    constraints: [single_writer_per_repo, no_unreviewed_commit_or_deploy]
```
