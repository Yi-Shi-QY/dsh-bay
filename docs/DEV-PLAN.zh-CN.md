# Bay 工作台开发计划

> 版本：draft-2026-12-04  
> 分支：codex/dsh-0.2.3-alpha3-candidate  
> 目标 DSH：0.2.3-alpha.3

---

## 总体目标

把 Bay 从"可手动调度工作项的工作台管理器"演进为"能在两种模式下自主运行的 AI 工作台"：

- **专家模式**：用户自上而下构建工作台，Bay Agent 负责任务代理与调度。  
- **Bay Agent 模式**：直接与 Bay Agent 对话，由它自主创建项目、选择 Agent、委托执行。

---

## 核心架构模型：Superagent + 执行者会话

Bay Agent 采用 DeepSeek 的 Superagent 概念：**工作台内唯一的总代理，其他对话会话都是执行者**。

```
┌─────────────────────────────────────────────┐
│            Bay Agent（Superagent）           │
│  · 唯一拥有跨 Area 权限的 Agent              │
│  · 唯一能读写全部 Memory 的 Agent            │
│  · 唯一能创建/调度 Work Item 的 Agent         │
│  · 会话：bay-agent-main（固定 tab）          │
└──────────────────┬──────────────────────────┘
                   │ 委派（Work Item + Assignment + Lease）
                   ▼
┌─────────────────────────────────────────────┐
│         执行者会话（普通 DSH 对话）           │
│  · 每个 Area/Project 绑定一个对话会话        │
│  · 只能操作自己 Lease 范围内的工具和 Context  │
│  · 只能写 candidate 记忆                    │
│  · 可被人直接对话（专家模式）或被委派（自动） │
└──────────────────┬──────────────────────────┘
                   │ 读写
                   ▼
┌─────────────────────────────────────────────┐
│     内页扩展（UI + AgentKit 工具集）          │
│  · 人操作 UI 和 Agent 调工具是同一套逻辑      │
└─────────────────────────────────────────────┘
```

**关键约束**（从现有代码继承）：

| 能力 | Bay Agent | 执行者会话 | 人 |
|------|-----------|-----------|-----|
| 跨 Area 读 Context | ✅ | ❌（仅 Lease 内）| ✅ |
| 写 agent 分区 | ✅ | ✅（Lease 内）| ❌ |
| 写 human 分区 | ❌ | ❌ | ✅ |
| 写 verified 记忆 | ✅ | ❌（仅 candidate）| ✅ |
| 创建/调度 Work Item | ✅ | ❌ | ✅ |
| 安装/配置扩展 | ✅ | ❌ | ✅ |

这个模型意味着：**执行者会话不需要是特殊的 Agent**——它们就是普通的 DSH 对话，Bay Agent 通过 Assignment 和 Lease 把它们"征用"为执行者。专家模式下用户可以直接和执行者对话，Bay Agent 模式下 Bay Agent 委派它们，同一条会话两种用法。

### 执行者的两种类型：创造类与使用类

早期工作台没有现成扩展，Bay Agent 的工具库是空的。引导路径是：**用户对 Bay Agent 提需求 → Bay Agent 发现没有可用扩展 → 委派 DSH 原版创造模式会话（装备 dsh-bay 扩展开发技能包）先把扩展造出来 → 安装注册后再委派普通执行者使用它**。

```
用户："我要分析销售数据"
  → Bay Agent：查工具库，无数据分析扩展
  → 创建 work item A：开发数据分析内页扩展
      委派给：DSH 原版创造模式会话（Creator Skill：dsh-bay 扩展开发技能包）
      产出：通过 preflight 验证的可安装扩展包
  → Bay Agent：安装扩展，注册到 Area
  → 创建 work item B：用扩展完成数据分析
      委派给：普通执行者会话（已具备 workbench.data-analyzer.* 工具）
      产出：任务成果（图表、报告）
```

| 维度 | 创造类执行者 | 使用类执行者 |
|------|-------------|-------------|
| 装备 | dsh-bay 扩展开发技能包（Creator Skill） | 目标扩展的 AgentKit 工具集 |
| 输入 | "开发一个 X 扩展" 的 work item | "用 X 完成任务" 的 work item |
| 输出 | 可安装的内页扩展包（UI + 工具集） | 任务成果 |
| preset | DSH 原版创造模式 | 普通模式 + 扩展工具 |
| 验收 | workbench package preflight 通过 | successCriteria 达成 |

**dsh-bay 扩展开发技能包**是这整个引导循环的种子：它把"怎么写一个合格的内页扩展"（规范见阶段四 4.5）固化为 Skill，让任何 DSH 创造模式会话拿到它就能产出符合规范（UI + 工具集 + 状态订阅 + 人机操作等价）的扩展。工作台因此具备**自举能力**：缺工具就先造工具，工具越用越多，复用库自然增长。

---

## 现状评估

### 已有（可直接复用）

| 模块 | 文件 | 状态 |
|------|------|------|
| Memory CRUD | `host-workbench-memory.ts` | ✅ 完整，append-only 修订 |
| Context 分区所有权 | `workbench-context.ts` | ✅ human/agent 分区，乐观锁 |
| Prompt 上下文构建 | `workbench-bay-agent-adapter.ts` | ✅ `renderWorkbenchBayAgentPromptContext()` |
| Work Item 状态机 | `workbench-bay-agent-work.ts` | ✅ 10 态 + orchestration 事件账本 |
| AgentKit 合约 | `agent-kit-contract.ts` | ✅ tool/skill 注册接口 |
| Floating workspace UI | `WorkbenchFloatingWorkspace.tsx` | ✅ Bay Agent tab 固定（bay-agent-main） |
| 任务面板 UI | `WorkbenchBayAgentTasks.tsx` | ✅ 手动 dispatch 表单 + attention 队列 |
| HTTP 路由 | `host-bay-agent.ts` | ✅ `/api/workbench/bay-agent` |

### 关键 Gap（按优先级）

1. **Memory → Prompt 注入断开**：`WorkbenchBayAgentPromptContextV1` 没有 `memory` 字段，Bay Agent 读不到历史记忆。
2. **Bay Agent 工具集为空**：Bay Agent 会话里没有任何工具，无法自主操作工作台（读 context、创建 work item、读记忆、委派 agent）。
3. **自主调度逻辑不存在**：`BayAgentController` 能执行操作，但没有"下一步该做什么"的决策循环。
4. **candidate 记忆无闭环**：Worker 写 `candidate`，但没有 Bay Agent 自动 review → `verified` 的流程。
5. **Bay Agent 模式入口缺失**：没有"直接对话 Bay Agent 由它驱动工作台"的 UI 路径。

---

## 四阶段开发计划

### 阶段一：项目背景、记忆与调度基础

**目标**：Bay Agent 能读到完整上下文，能通过工具自主管理任务，记忆形成闭环。

#### 1.1 Memory 注入 Prompt

**涉及文件**：`workbench-bay-agent-adapter.ts`、`workbench-memory-contract.ts`

- 在 `WorkbenchBayAgentPromptContextV1` 添加 `memory` 字段：
  ```typescript
  memory?: {
    entries: readonly { id: string; title: string; summary: string; verification: MemoryVerification }[]
    totalChars: number
    truncated: boolean
  }
  ```
- 修改 `buildWorkbenchBayAgentPromptContext()` 接受可选 `memory` 参数（`HostWorkbenchMemory` 实例）。
- 修改 `renderWorkbenchBayAgentPromptContext()` 增加 Memory 章节渲染（按 `verification` 分组，`candidate` 加标注）。
- `BayAgentHost` 在构建 prompt 时自动注入（调用 `memory.projection()`，限 6000 字符）。

**验收**：Bay Agent 对话开始时 prompt 包含工作台级和项目级记忆摘要。

---

#### 1.2 Bay Agent 专属工具集（WorkbenchKit）

**涉及文件**：新建 `src/workbench-bay-agent-tools.ts`，修改 `host-agent-kit-binder.ts`

Bay Agent 会话独占一套工具，通过 AgentKit 注册，模块 ID `workbench.bay`：

| 工具 ID | 效果 | 说明 |
|---------|------|------|
| `workbench.bay.read_context` | read | 读取 Workbench + 指定 Area 的完整 Context |
| `workbench.bay.patch_agent_context` | write | 写 Workbench 或 Area 的 agent 分区（CAS） |
| `workbench.bay.list_work_items` | read | 列出工作项，支持 status/areaId 过滤 |
| `workbench.bay.create_work_item` | write | 创建工作项（objective, areaId, agentPreset, successCriteria） |
| `workbench.bay.dispatch_work_item` | write | 启动/停止/重试工作项 |
| `workbench.bay.resolve_attention` | write | 回答 attention 问题 |
| `workbench.bay.list_memory` | read | 列出记忆（query, areaId, limit） |
| `workbench.bay.read_memory` | read | 读取单条记忆正文 |
| `workbench.bay.write_memory` | write | 写记忆（Bay Agent 只能写 `verified`） |
| `workbench.bay.list_areas` | read | 列出工作台所有 Area 及其项目、状态 |
| `workbench.bay.list_projects` | read | 列出工作台所有项目及其路径 |

工具绑定到 Bay Agent 会话（`workerSessionId === bayAgentSessionId`），其他 Worker session 只能用 Worker 专属子集。

**验收**：Bay Agent 对话中可调用以上工具，各工具有完整的 JSON Schema 和错误处理。

---

#### 1.3 Bay Agent 调度决策循环

**涉及文件**：`host-bay-agent.ts`、`host-bay-agent-worker.ts`

设计一个轻量"调度 turn"：每当 Bay Agent 会话收到 `work-item.status` / `assignment.report` 事件时，向 Bay Agent 注入一条系统消息（`kind: 'bay-agent'`，不显示给用户），内容为当前 orchestration 快照摘要，触发 Bay Agent 的下一轮决策。

决策内容（Bay Agent 通过工具执行）：
- 是否推进某个 `ready` 的工作项
- 是否拆分或合并工作项
- 是否更新 Context（`patch_agent_context`）
- 是否写一条新记忆

这个 turn 是**后台静默的**：Bay Agent 在浮动工作台 tab 中操作，用户在日志里看到决策摘要，不打断当前对话。

**验收**：一个 work item 从 `running` → `ready` 后，Bay Agent 自动在下一个 turn 更新 agent context 的 `completed` 列表并标记任务可验收。

---

#### 1.4 Candidate 记忆审查闭环

**涉及文件**：`host-bay-agent.ts`

在调度决策循环中加入记忆审查步骤：
- 当 `memory.list()` 返回 `candidate` 条目时，把条目摘要注入调度 turn。
- Bay Agent 通过 `workbench.bay.write_memory`（expectedRevision 传入）将其升级为 `verified` 或 `needs-revalidation`。

**验收**：Worker 写的 `candidate` 记忆在下一个调度 turn 内被 Bay Agent 核验或标记待复查。

---

### 阶段二：AgentKit 与工作台工具集成

**目标**：Worker Agent 通过 AgentKit 工具读写项目上下文和记忆，工具与 workbench 权限模型对齐。

#### 2.1 Worker 专属工具子集

**涉及文件**：新建 `src/workbench-worker-tools.ts`，修改 `host-agent-kit-binder.ts`

Worker 只能操作被分配的 Area/Project 范围：

| 工具 ID | 效果 | 限制 |
|---------|------|------|
| `workbench.worker.read_context` | read | 只能读自己 lease 内的 Area |
| `workbench.worker.patch_agent_context` | write | 只能写 agent 分区，受 CAS 保护 |
| `workbench.worker.write_memory` | write | 只能写 `candidate` |
| `workbench.worker.read_memory` | read | 只能读自己 projectId 下的记忆 |
| `workbench.worker.report_progress` | write | 更新 assignment 的 `reportSummary` |
| `workbench.worker.open_attention` | write | 创建 attention（needs_input / blocked） |
| `workbench.worker.refresh_context` | read | 拉取最新 Workbench Context + Memory 增量 |

**注意**：`workbench.worker.*` 是通用 Worker 工具集，与扩展的 AgentKit 工具（如 `workbench.data-analyzer.*`）**并存**。执行者会话同时拥有两套工具：
- `workbench.worker.*`：操作工作台状态（Context、Memory、Progress）
- 扩展工具：操作业务逻辑（加载数据、生成图表、执行分析）

工具在 Worker 进入 `running` 状态时绑定，在 `ended` 时移除。

**验收**：Worker 可在执行过程中读取 Area context、写 candidate 记忆、上报进度和 attention，不能跨 Area 操作。

---

#### 2.2 创造类 Worker 的扩展开发技能包

**涉及文件**：新建 `docs/EXTENSION-DEV-SKILL.md`（Skill 格式），修改 `host-agent-kit-binder.ts`

**目标**：把"怎么写一个合格的内页扩展"固化为 Skill，让 DSH 原版创造模式会话能产出符合规范的扩展。

**技能包内容**：
- **模板结构**：内页扩展的文件布局（package.json、tsconfig、src/index.tsx、src/tools.ts）
- **规范清单**：
  - UI + AgentKit 工具集必须同时存在
  - 订阅 `WorkbenchControlPlane` 的正确方式
  - 人机操作等价性（人点按钮 = Agent 调工具 = 写同一个 Context 字段）
  - 工具粒度原则（见开放问题 6）
- **preflight 验证**：调用 `workbench package preflight` 检查扩展是否符合规范
- **示例扩展**：数据加载器、简单图表渲染器（< 200 行，可直接复制修改）

**使用流程**：
1. Bay Agent 创建 work item："开发 X 扩展，需要具备 Y 功能"
2. 委派 DSH 创造模式会话，注入扩展开发技能包
3. 创造会话输出扩展代码 + package.json
4. 创造会话调用 `workbench package preflight`，输出验证报告
5. 验证通过后，创造会话调用 `workbench.worker.report_progress` 标记 `ready`，附带扩展安装包路径
6. Bay Agent 读取 `ready` 状态，调用 `workbench.bay.install_extension()`

**验收**：给 Bay Agent 一句话"我需要一个 CSV 加载器"，它自动委派创造会话，20 分钟内产出通过 preflight 的扩展，安装后人和 Agent 都能用。

---

#### 2.3 工具网关权限对齐

**涉及文件**：`host-agent-kit-binder.ts`、`tool-gateway.ts`

- Bay Agent 工具标记 `effect: 'write'`，需要在 `WorkbenchConversationInteractionPolicyV1` 中声明。
- Worker 工具受 `WorkbenchBayAgentExecutionLeaseV1` 约束：每次调用前检查 lease 是否过期（`workbenchBayAgentExecutionStaleReason()`）。
- 超出 lease 范围的工具调用返回 `403`，不静默失败。
- **创造类 Worker 的权限边界**：除 `workbench.worker.*` 外，还拥有 `workbench.creator.*`（读取扩展模板、调用 preflight、写入扩展输出目录），但不拥有任何扩展业务工具。

**验收**：Worker 在 lease 过期后调用工具得到明确错误，不会写入错误的 Area；创造类 Worker 调用 preflight 通过权限检查，普通执行者调用 preflight 返回 `403`。

---

#### 2.4 Browser/Host 工具路由

**涉及文件**：`host-bay-agent.ts`（`/api/workbench/bay-agent/tools` 路由）

在现有 `/api/workbench/bay-agent` 下新增：
- `POST /tools/invoke` — 执行工具调用（由 Worker 会话发起，经 bay agent route 鉴权）
- `GET /tools/inventory` — 返回当前 session 可用的工具清单

这让 Browser 侧的 Worker 也能通过 HTTP 访问工具，而不只是 native Worker。

**验收**：Browser 和 native Worker 都能通过统一路由调用工具，响应时间 < 500ms（本地）。

---

### 阶段三：Bay Agent 交互完善

**目标**：Bay Agent 成为有完整上下文感知的真正"总代理"，能接收自然语言任务并自主分解委派。

#### 3.1 Bay Agent 会话系统提示

**涉及文件**：`host-bay-agent.ts`

设计 Bay Agent 专属 system prompt，包含：
- 工作台身份（workbenchId, name, goal）
- 可用工具清单（从 `workbench.bay.*` 自动生成）
- 调度规则（何时拆分任务、何时直接执行、何时等待人工）
- 记忆使用规范（何时写记忆、`candidate` vs `verified` 语义）
- 两种模式说明（专家模式 / Bay Agent 模式的行为差异）

**验收**：Bay Agent 在新会话开始时能正确描述当前工作台状态，能响应"创建一个任务让 Agent 写一份分析报告"这类请求并完整执行。

---

#### 3.2 Agent 间消息协议

**涉及文件**：新建 `src/workbench-agent-message-protocol.ts`

定义 Bay Agent ↔ Worker 之间的结构化消息格式（通过 `BayAgentAttentionV1` 和 `BayAgentOrchestrationEventV1` 传递，不走 LLM 对话流）：

```typescript
interface BayToWorkerDirectiveV1 {
  kind: 'directive'
  workItemId: string
  objective: string
  context: WorkbenchBayAgentPromptContextV1
  memory: MemoryProjectionV1
  constraints: string[]
}

interface WorkerToBayReportV1 {
  kind: 'report'
  workItemId: string
  assignmentId: string
  state: BayAgentReportStateV1
  summary: string
  memoryWrites?: WorkbenchMemoryWrite[]
  contextPatch?: Partial<AreaAgentContextV1>
  attentionRequest?: { kind: BayAgentAttentionV1['kind']; question: string }
}
```

**验收**：Bay Agent 下达 directive 时 Worker 能解析并据此构造自己的执行上下文；Worker 上报 report 时 Bay Agent 能无歧义处理。

---

#### 3.3 多 Agent 调度优先级与依赖

**涉及文件**：`workbench-bay-agent-work.ts`

在 `BayAgentWorkItemV1` 增加字段：
```typescript
priority?: 'low' | 'normal' | 'high'
dependsOn?: readonly string[]  // workItemId[]
estimatedDuration?: number     // 分钟
tags?: readonly string[]
```

Bay Agent 在调度 turn 中基于这些字段做：
- 依赖图检查（`dependsOn` 未完成则不启动）
- 并发限制（同一时间最多 N 个 `running` work item，N 可配置）
- 优先级排序（`high` 优先 dispatch）

**验收**：创建两个工作项，B 依赖 A；A 完成前 B 保持 `queued`，A 进入 `ready` 后 B 自动启动。

---

### 阶段四：Bay Agent 模式与内页容器联动

**目标**：Bay Agent 成为工作台的"扩展编排者"，通过对话驱动内页扩展的安装、配置和交互，人与 Agent 通过内页状态协作。

**核心设计原则**：
1. **一个内页 = UI + AgentKit 工具集**：不允许只有 UI 或只有工具的扩展。
2. **人和 Agent 通过 Context/Memory 协作，不通过对话传递数据**：对话是控制界面，内页是交付物。
3. **Bay Agent 的输出是内页状态变更**：图表、报告、配置文件在内页中呈现，不是文本回复。

---

#### 4.1 内页与 Bay Agent 状态同步

**涉及文件**：`WorkbenchFrame.tsx`、`foundation/workbench-control-plane.ts`、扩展示例

**设计要点**：
- 内页通过 `WorkbenchControlPlane.subscribe()` 订阅 Context、Memory、Work Items 变更。
- Bay Agent 调用工具（如 `workbench.data-analyzer.load_csv()`）时，内页通过订阅回调实时刷新 UI。
- 人在内页操作（调整参数、点选数据）时，同步写入 Context 的 `human` 分区。

**具体实现**：
- 在 `WorkbenchControlPlane` 增加细粒度订阅：
  ```typescript
  subscribeArea(areaId: string, listener: (snapshot: AreaSnapshot) => void): () => void
  subscribeMemory(areaId: string, listener: (entries: MemoryEntry[]) => void): () => void
  ```
- 内页扩展在 `mounted` 时订阅，`unmounted` 时取消订阅。
- Bay Agent 工具调用完成后触发 `controlPlane.invalidate(areaId)`，推送变更给所有订阅者。

**验收**：
- Bay Agent 执行 `load_csv()` 后，数据分析器内页自动刷新表格视图，无需人工刷新。
- 人在内页调整图表参数，Bay Agent 在下一轮调度时读到更新后的 `human.preferences`。

---

#### 4.2 Bay Agent 推荐与安装扩展

**涉及文件**：新建 `src/workbench-extension-recommender.ts`，修改 `host-bay-agent.ts`

**设计要点**：
- Bay Agent 工具集增加扩展管理工具：
  - `workbench.bay.list_available_extensions(query?, tags?)`：列出可安装扩展及其 AgentKit 工具清单
  - `workbench.bay.recommend_extensions(task)`：根据任务描述推荐扩展组合
  - `workbench.bay.install_extension(moduleId, areaId?)`：安装扩展到指定 Area
  - `workbench.bay.configure_extension(moduleId, areaId, config)`：配置扩展参数

**推荐算法（MVP 版本）**：
- 维护一个 `extension-tags.json` 映射：
  ```json
  {
    "workbench.data-analyzer": ["数据分析", "CSV", "统计", "可视化"],
    "workbench.report-builder": ["报告", "文档", "模板", "导出"],
    "workbench.code-reviewer": ["代码审查", "静态分析", "重构建议"]
  }
  ```
- Bay Agent 通过 `recommend_extensions()` 工具获取候选列表，读取各扩展的 `description` 和 `whenToUse`，用 LLM 判断匹配度。
- 返回 Top 3 推荐 + 理由。

**验收**：
- 输入："我要分析销售数据并生成报告"
- Bay Agent 推荐：`data-analyzer` + `report-builder`，说明："数据分析器用于加载和统计 CSV，报告生成器用于基于模板导出文档"
- 用户确认后 Bay Agent 自动调用 `install_extension()` 两次，然后调用 `create_work_item()` 生成两个任务。

---

#### 4.3 Bay Agent 模式的交互布局

**涉及文件**：`WorkbenchFrame.tsx`、`WorkbenchFloatingWorkspace.tsx`

**布局设计**：

```
┌────────────────────────────────────────────────────┐
│  工作台工具栏  [Bay Agent 模式: ON]  [设置] [帮助] │
├─────────────────┬──────────────────────────────────┤
│ Bay Agent 对话  │  活跃内页（DSH 扩展渲染区）       │
│                │  ┌────────────────────────────┐  │
│ 用户: 分析数据  │  │  数据分析器                │  │
│                │  │  ━━━━━━━━━━━━━━━━━━━━━━━  │  │
│ Bay: 好的，     │  │  [表格] [统计] [图表]      │  │
│ 正在加载...     │  │                            │  │
│ [进度: 60%]    │  │  ▮▮▮▮▮▮▮▮▮▮ 100 rows      │  │
│                │  │  Mean: 1234.5             │  │
│ Bay: 统计完成   │  │  Median: 1100             │  │
│                │  │  📊 [查看图表]            │  │
│                │  └────────────────────────────┘  │
│                │                                  │
│ [任务队列 ▼]   │  标签: [Area A] [Area B]         │
│  ✓ 加载数据     │                                  │
│  ⏳ 生成报告    │                                  │
└─────────────────┴──────────────────────────────────┘
```

**交互流程**：
1. 左侧对话输入任务 → Bay Agent 推荐扩展 → 确认后右侧渲染内页
2. Bay Agent 调用工具 → 右侧内页实时更新（通过 `subscribe`）
3. 人在右侧内页操作 → Context 更新 → Bay Agent 下一轮决策时读到

**关键点**：
- 右侧不是"日志面板"，是**真正的内页扩展 UI**（和专家模式看到的完全一样）
- 左侧对话不显示"工具调用细节"，只显示"我正在做什么"和进度
- 任务队列折叠在左下角，默认隐藏，点击展开才看到 work items

**验收**：
- Bay Agent 模式下，用户看到的内页和专家模式下手动打开的内页**完全一致**，包括所有交互功能。
- Bay Agent 工具调用导致的内页变化延迟 < 1 秒。

---

#### 4.4 专家模式 vs Bay Agent 模式的本质区别

**涉及文件**：`WorkbenchFrame.tsx`、`WorkbenchCoreSettingsDialog.tsx`

| 维度 | 专家模式 | Bay Agent 模式 |
|------|---------|----------------|
| **扩展安装** | 人从模块中心手动选择和安装 | Bay Agent 推荐并自动安装 |
| **内页配置** | 人在设置面板手动填写参数 | Bay Agent 通过 `configure_extension()` 预填充 |
| **任务创建** | 人在 UI 上点"创建任务" | Bay Agent 根据对话自动拆解任务 |
| **调度触发** | 人手动点"开始"按钮 | Bay Agent 自动调度（人只批准 attention） |
| **协作方式** | 人主导，Bay Agent 执行 | Bay Agent 主导，人审批和微调 |
| **UI 布局** | 多区域网格 + 浮动工作台 | 对话 + 单活跃内页（聚焦） |

**切换逻辑**：
- 在 `WorkbenchCoreSettingsDialog` 增加"工作模式"选项（单选：专家/Bay Agent）
- 切换后：
  - **专家 → Bay Agent**：隐藏多余工具栏按钮，左侧固定显示 Bay Agent 对话，右侧只显示当前活跃 Area 的内页
  - **Bay Agent → 专家**：恢复完整工具栏，允许多 Area 并排，浮动工作台恢复多标签模式
- 底层数据（Context、Memory、Work Items）**完全共享**，只是 UI 组织方式不同

**验收**：
- 在专家模式创建的工作台，切换到 Bay Agent 模式后，所有 Area、项目、记忆都还在，只是界面变成对话驱动。
- 在 Bay Agent 模式创建的扩展配置，切换回专家模式后，在设置面板里能看到完整参数。

---

#### 4.5 内页扩展开发规范

**涉及文件**：新建 `docs/EXTENSION-DEVELOPMENT.zh-CN.md`

为了让内页既能被人操作也能被 Agent 调用，制定规范：

**必需实现**：
1. **AgentKit 工具注册**：每个内页至少提供 3 个工具（读状态、写状态、执行核心功能）
2. **状态订阅**：在 `mounted` 时订阅 `WorkbenchControlPlane`，收到变更时刷新 UI
3. **人机操作等价**：人点按钮 = Agent 调工具，最终都写同一个 Context 字段

**推荐模式**：
```typescript
// 内页扩展示例
class DataAnalyzerExtension {
  private subscription?: () => void

  async mounted(context: ExtensionContext) {
    // 订阅状态变更
    this.subscription = context.controlPlane.subscribeArea(
      context.areaId,
      snapshot => this.render(snapshot)
    )
    
    // 注册 AgentKit 工具
    context.agentKit.register({
      moduleId: 'workbench.data-analyzer',
      tools: [
        {
          id: 'workbench.data-analyzer.load_csv',
          description: '加载 CSV 文件到分析器',
          input: { path: { type: 'string' } },
          effect: 'read',
          execute: async (args, ctx) => {
            const data = await this.loadCSV(args.path)
            await ctx.controlPlane.patchContext({
              areaId: ctx.areaId,
              section: 'agent',
              patch: { summary: `已加载 ${data.rows.length} 行数据` }
            })
            return { rows: data.rows.length }
          }
        }
      ]
    })
  }

  unmounted() {
    this.subscription?.()
  }
}
```

**验收标准**（给扩展开发者）：
- 一个合格的内页扩展，人手动操作和 Agent 工具调用的结果**必须一致**（同样的参数产生同样的 Context 变更）
- 内页在收到 `controlPlane` 推送后 500ms 内完成 UI 刷新

---

## 技术约束与决策

### 不引入的东西

- 不新增 LLM 提供方依赖，工具链复用现有 `@deepseek-ai/dsh-llm`。
- 不改变 Context 分区所有权规则（human 分区不可被 Bay Agent 写入）。
- 不破坏现有 work item 状态机（扩展字段，不改 status 枚举）。
- 不在阶段一-二引入 WebSocket，轮询先用起来，阶段四再优化。

### 记忆分层规范

| 层级 | 存储位置 | 生命周期 | 写入方 |
|------|---------|---------|-------|
| 工作台级 | `.dshbay/memory/` | 工作台存在期间 | human / bay-agent |
| 项目级 | `<project>/.dshbay/memory/` | 项目存在期间 | bay-agent / worker（candidate）|
| 会话级 | 不持久化，Context 的 agent 分区 | 会话/任务范围 | bay-agent / worker |

### Agent 间消息协议约束

- Bay Agent → Worker：通过 work item + `WorkbenchBayAgentPromptContextV1`，不走 LLM 对话流。
- Worker → Bay Agent：通过 `BayAgentAttentionV1` + assignment report，不直接写 Bay Agent 的会话。
- Bay Agent 是唯一能跨 Area 访问 Context 的 Agent。

---

## 里程碑与验收

| 里程碑 | 完成标志 | 预估优先级 |
|--------|---------|----------|
| M1：Memory 注入 | Bay Agent prompt 包含记忆摘要 | 高 |
| M2：Bay Agent 工具集 | 10 个工具可在会话中调用 | 高 |
| M3：调度决策循环 | work item `ready` 后 Bay Agent 自动更新 Context | 高 |
| M4：Worker 工具子集 | Worker 可在执行中读写 Area 范围内数据 | 中 |
| M4.5：扩展开发技能包 | 创造会话通过技能包产出通过 preflight 的扩展 | 中（依赖 M4）|
| M5：Agent 间消息协议 | Directive + Report 格式定义并通过测试 | 中 |
| M6：多任务依赖调度 | B 依赖 A 的场景自动处理 | 中 |
| M7：内页状态同步 | Bay Agent 工具调用后内页 <1s 刷新 | 低（依赖 M1-M3）|
| M8：扩展推荐安装 | 一句话推荐扩展组合并自动安装 | 低（依赖 M4-M6）|
| M9：Bay Agent 模式 UI | 对话+内页布局可用，两模式共享数据 | 低（依赖 M7-M8）|

---

## 开放问题

1. **调度 turn 的触发频率**：每个 orchestration 事件都触发还是批量？高频事件（assignment.progress）可能触发过多 LLM 调用。建议：只在 `work-item.status` 变化时触发，`assignment.progress` 只更新 UI 不触发 Bay Agent。

2. **Bay Agent 工具的 approval_required 语义**：`patch_agent_context` 和 `write_memory` 是否需要用户显式批准？建议默认不需要（agent 分区是 Bay Agent 权限范围），但在 `human.approvalRequired` 中声明则需要。

3. **Bay Agent 模式的"主动性"边界**：Bay Agent 能否主动删除/归档 Area？建议阶段四只允许创建和修改，不允许删除，删除需要用户手动确认。

4. **并发 Worker 数量上限**：`BayAgentHost` 目前没有全局并发限制，纯依赖 preset 配置。需要在阶段三确定工作台级别的上限（建议默认 3，人可在设置中调整 1-10，超出时新 work item 保持 `queued` 排队）。

5. **执行者会话的 Directive 注入路径**（已调研，见阶段三 3.2）：现状是 `NativeBayWorkerRuntime.createAssignment()` 在 `deliver()` 时把 `renderWorkbenchBayAgentPromptContext()` 的输出作为第一条用户消息注入执行者会话。风险是长任务经 compaction 后 Directive 关键信息可能被压缩丢失，以及 `reuseSession: true` 复用会话时旧 Directive 会残留。**采用方案 C（混合注入）**：静态部分（Workbench Context、Memory 摘要）通过 Agent preset 的 `systemPromptExtension` 钩子注入 system prompt；动态部分（Work Item、Lease）保持作为首条用户消息；执行者工具集增加 `bay.refresh_context()` 主动拉取最新 Context 和 Memory。验收：执行者会话 compaction 10 次后仍能正确读取工作台 goal；Bay Agent 更新 Memory 后执行者可通过 `bay.refresh_context()` 拿到新记忆。

6. **工具粒度设计原则**：一个内页扩展的 AgentKit 工具数量控制在 3-10 个，每个工具必需参数 ≤ 3，80% 的用户操作可通过 ≤ 2 次工具调用完成。"一个工具 = 一个用户意图"：人在 UI 上点一个按钮完成的操作 = Agent 调一次工具；复杂操作提供快捷封装工具（如 `quick_analyze_sales_data(path)` 封装 `load_csv` + `compute_stats` + `render_chart`）。常用参数可选、默认值智能推断，避免"人一步做完、Agent 要调三次"的粒度失衡。
