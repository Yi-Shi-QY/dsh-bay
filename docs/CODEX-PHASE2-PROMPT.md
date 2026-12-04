# Codex 任务：实现 DSH Bay Phase 2 — Worker 工具子集与权限网关

## 背景

这是 DSH Bay 工作台的 Phase 2 实现任务。Phase 1 已经完成并提交（commit f9902b0），包含 Bay Agent 的 Memory 注入、工具集、调度决策循环和 candidate 记忆审查。

**参考文件**：
- 完整开发计划：`docs/DEV-PLAN.zh-CN.md`（阶段二：第 195–277 行）
- Phase 1 实现参考：`packages/workbench-core/src/workbench-bay-agent-tools.ts`（工具定义范式）
- Worker 工具已有原型：`packages/workbench-core/src/host-bay-agent.ts`（`register()` 中的 `bay_report`、`bay_memory_read`、`bay_memory_write`，约 483–519 行）
- 执行 Lease 契约：`packages/workbench-core/src/foundation/workbench-bay-agent-adapter.ts`（`WorkbenchBayAgentExecutionLeaseV1`、`workbenchBayAgentExecutionStaleReason()`）
- AgentKit 合约：`packages/workbench-core/src/agent-kit-contract.ts`
- 工具挂载范式：`packages/workbench-core/src/host-agent-kit-binder.ts`（`mountScopedAgentKitTools()`）

## 任务范围

### 2.1 新建 `src/workbench-worker-tools.ts`

实现 7 个 Worker 工具（模块 ID `workbench.worker`），**全部通过 `WorkbenchBayAgentExecutionLeaseV1` 约束**：

| 工具 ID | effect | 说明 |
|---------|--------|------|
| `workbench.worker.read_context` | read | 读取 lease 内 Area/Project 的完整 Context（含 revision）|
| `workbench.worker.patch_agent_context` | write | 写 agent 分区，CAS（expectedRevision），只能写 lease 内 Area |
| `workbench.worker.write_memory` | write | 写 `candidate` 记忆，只能写 lease 内 projectId/areaId |
| `workbench.worker.read_memory` | read | 读记忆，只能读 lease 内 projectId/areaId 范围 |
| `workbench.worker.report_progress` | write | 更新进度：通过 Worker runtime 发送 `assignment.report` 事件（state: 'progress'），summary 限 1000 字 |
| `workbench.worker.open_attention` | write | 创建 attention：通过 runtime 发送 `assignment.report`（state: 'needs_input' 或 'blocked'），需 question 字段 |
| `workbench.worker.refresh_context` | read | 返回最新 Workbench Context + lease 内 Area Context + 最新 Memory projection（6000 字符限制） |

**关键约束**：
- 每个工具调用前必须检查 lease 是否过期：调用 `workbenchBayAgentExecutionStaleReason(snapshot, lease)` 若有结果则抛错（包含 stale reason）
- Worker 工具与 `bay_report`（已有）不冲突，`report_progress`/`open_attention` 是对 `bay_report` 的结构化封装
- `patch_agent_context` 必须用 `writer: 'bay-agent'`（Worker 写 agent 分区使用 bay-agent writer 角色，与现有权限模型一致），`section: 'agent'`
- `write_memory` 强制 `verification: 'candidate'`，不接受其他值
- 参数验证风格参考 `workbench-bay-agent-tools.ts`（`string()`、`integer()`、`record()`、`keys()` helpers）

**导出接口**（供 `host-bay-agent.ts` 使用）：
```typescript
export const WORKER_TOOL_MODULE = 'workbench.worker'

export interface WorkerToolDependencies {
  plane: Pick<WorkbenchControlPlane, 'inspect' | 'patchContext'>
  memory: WorkbenchMemoryStore | undefined
  reportRuntime: (runtimeAssignmentId: string, event: Pick<BayAgentWorkerRuntimeEventV1, 'type' | 'state' | 'summary' | 'question'>) => Promise<void>
}

export function createWorkbenchWorkerTools(deps: WorkerToolDependencies, lease: WorkbenchBayAgentExecutionLeaseV1): readonly AgentKitToolV1[]
```

### 2.2 在 `host-bay-agent.ts` 中挂载 Worker 工具

修改 `decorate()` 方法中 `if (worker)` 分支（约第 508 行后）：

```typescript
// 在 bay_report 注册之前，挂载 workbench.worker.* 工具集
if (worker?.assignment.lease) {
  disposers.push(mountScopedAgentKitTools(agent, createWorkbenchWorkerTools({
    plane: this.plane,
    memory: this.memory,
    reportRuntime: (runtimeAssignmentId, event) =>
      this.worker.report({ ...event, runtimeAssignmentId } as BayAgentWorkerRuntimeEventV1),
  }, worker.assignment.lease), signal => this.workerToolContext(workbenchId, worker.assignment, agent.id, signal)))
}
```

需新增 `workerToolContext()` 私有方法，参考 `bayToolContext()`，但额外检查 assignment 是否仍为 current。

### 2.3 Lease 过期检查（工具网关权限对齐）

在 `workbench-worker-tools.ts` 的每个工具 `execute` 中：
1. 调用 `workbenchBayAgentExecutionStaleReason(plane.inspect(workbenchId), lease)` 
2. 若返回非 undefined，抛出包含原因的错误（`throw new Error('Worker lease stale: ' + reason)`）
3. 检查时机：在工具主逻辑之前，在参数解析之后

### 2.4 Browser/Host 工具路由（新增两个 HTTP 端点）

在 `host-bay-agent.ts` 的 HTTP 路由部分（`handleRequest()`）新增：

```
GET /api/workbench/bay-agent/{id}/tools/inventory
  → 返回当前 session（通过 Authorization header 或 query param 中的 sessionId 鉴权）可用的工具清单
  → 格式：{ tools: Array<{ id: string; name: string; description: string; effect: string; input: object }> }

POST /api/workbench/bay-agent/{id}/tools/invoke
  → body: { toolId: string; args: object; requestId: string; sessionId: string }
  → 鉴权：sessionId 必须是当前工作台的 active worker session
  → 执行对应 WorkerTool 或 BayTool（根据 toolId 前缀判断）
  → 返回：{ result: unknown } 或 { error: string }
```

**鉴权规则**：
- `workbench.worker.*` 工具：sessionId 必须是当前有效 assignment 的 `workerSessionId`，且 lease 未过期
- `workbench.bay.*` 工具：sessionId 必须是 bayAgentSession 的 sessionId
- 其他：返回 403

### 2.5 新建 `docs/EXTENSION-DEV-SKILL.md`（Skill 文档）

这是给 DSH 创造模式会话看的技能包，不是代码，是 Markdown 文档。内容包含：

1. **扩展结构模板**（文件布局）
2. **必须实现的 3 点规范**：
   - UI + AgentKit 工具集同时存在
   - 订阅 WorkbenchControlPlane 状态变更
   - 人机操作等价（人点按钮 = Agent 调工具 = 写同一个 Context 字段）
3. **工具粒度原则**（3–10 个工具，每工具 ≤ 3 个必需参数，80% 操作 ≤ 2 次调用）
4. **preflight 验证命令**：`workbench package preflight`
5. **完整示例**：一个 CSV 加载器扩展（< 200 行）

## 不要做的事

- 不要改 `workbench-bay-agent-tools.ts`（Bay Agent 工具，Phase 1 完成）
- 不要改 Context 分区所有权规则（human 分区不可写）
- 不要改 work item 状态机
- 不要在 2.4 中引入 WebSocket
- 不要删除或改变 `bay_report`、`bay_memory_write`、`bay_memory_read` 这些已有工具（它们是兼容接口）
- `report_progress` 和 `open_attention` 是新的结构化工具，底层复用 `worker.report()` runtime 事件路径

## 验收标准

- TypeScript 编译通过（`pnpm typecheck`）
- 所有现有测试通过（`pnpm test`，1270 个用例）
- 新测试覆盖：
  - Worker 工具在 lease 过期时返回明确错误
  - `patch_agent_context` CAS 冲突时返回 actualRevision
  - `write_memory` 只能写 candidate，写其他 verification 时抛错
  - `report_progress` 触发 `assignment.report` 事件（state: 'progress'）
  - `/tools/inventory` 返回当前 session 可用工具列表
  - Worker session 调用 Bay Agent 工具返回 403
