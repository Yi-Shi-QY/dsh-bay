---
name: workbench-agentkit-extension
description: Builds and validates DSH Bay inner-page extensions with a matching AgentKit tool set. Use when a Creator session is asked to build, update, or package a project-scoped extension that people and agents can both operate.
---

# 开发可由人和 Agent 使用的工作台扩展

从官方内页模板创建扩展。采用同一套项目级命令处理界面操作和 AgentKit 调用。按真实上下文需求声明侧栏兼容性。

## 文件结构

~~~text
csv-loader/
  package.json
  cordis.patch.yml
  LICENSE
  tsconfig.json
  src/
    index.tsx      # Client 插槽和内页
    host.ts        # Host 插件和 AgentKit 注册
    tools.ts       # 共享命令、验证和 Context CAS
  client.js       # DSH 客户端构建产物
  index.js        # DSH Host 构建产物
~~~

保留模板的 DSH 版本与来源声明。给包、Bundle 配置、AgentKit 模块和内页设置独立 ID，并使运行时与 manifest 的内页声明一致。使用 Host 的包声明 `distribution.runtimeKind: "client-host"`，列出精确的 `runtimeFiles` 和所需能力。让构建工具把第三方依赖打入对应产物。模板中有原生注册、图标和导出清单的完整写法。 [内页模板](../packages/workbench-core/presets/workbench-creator/skills/workbench-extension-development/templates/workbench-editor/README.md)

## 三项交付要求

1. **同时交付 UI 和 AgentKit 工具。** Client 注册内页，Host 用 `workbenchAgentKit.register()` 注册工具及其 effect、JSON Schema 和版本，插件卸载时撤销注册。由工作台所有者把工具授予需要它的专用 Agent。
2. **订阅 WorkbenchControlPlane。** 以当前内页的工作台与项目作为查询范围。Client 通过 `plane.subscribe(listener)` 接收底层设置变更，在每次通知后重新读取对应的 Context，在卸载时取消订阅。使用 React 时，可用 `useEffect` 管理订阅。用 `useSyncExternalStore` 时，给相同版本返回同一个缓存快照。
3. **保持操作等价。** UI 的保存按钮和工具的 `execute` 调用同一领域命令，使用相同的项目身份、校验、目标字段和 CAS。工具从调用会话解析项目。版本冲突返回当前版本，由操作者重新读取后提交。带来真实项目依赖的内页需要项目上下文，设置 `presentation.sidebar: false`。

每个扩展提供 **3–10 个面向用户任务的工具**，单工具最多 **3 个必需参数**。把经常一起完成的步骤合并成一个领域操作，拿实际使用流程核对 **80% 的操作在两次调用内完成**。工具省略可从受信任会话推导的项目 ID，带写入效果的工具明确列出目标及结果。

## 预检和交付

在 DSH Creator 会话发起 `workbench package preflight` 时，调用已有工具 `workbench_package_check`。先检查源码目录，再检查最终制品。

~~~json
{"action":"extension","path":"csv-loader"}
~~~

~~~json
{"action":"extension","path":"csv-loader-0.1.0.tgz"}
~~~

所有页面声明支持普通侧栏时，两个调用都加 `"requireSidebar": true`。预检通过后，在隔离 Profile 安装同一制品、启用并授权。手工加载 CSV，再在已获准的 Agent 会话读取摘要。用工具清除摘要，检查已打开的内页随 Context 变更刷新。提交最终 `.tgz` 和预检结果，在 Worker 对话用 `bay_report` 的 `ready` 报告交付路径。

## CSV 加载器示例

以下示例使用模板的 Slot 注册和图标。将编辑器声明改为 `scope: "root"`、`requiredBinding: "workspace"`，在正文用 `owner.workbenchId` 和 `owner.projectId` 渲染 `CsvPage`。通过 `ctx.get('workbenchControlPlane', false)` 获取 Core Client 提供的 Control Plane。Host 使用 `workbenchSessionRuntime.plane`，并注入 `workbenchAgentKit`。将 `csv-parse/sync` 打入 Client 和 Host 构建产物。

### src/tools.ts

~~~ts
import { parse } from 'csv-parse/sync'
import type { AgentKitToolV1, WorkbenchControlPlane } from 'dsh-bay'

type Project = { workbenchId: string; projectId: string }
type Plane = Pick<WorkbenchControlPlane, 'inspect' | 'readContext' | 'patchContext'>
type CsvSummary = { rows: number; columns: string[] }
const prefix = 'workbench.csv-loader:'
const moduleId = 'workbench.csv-loader'
const revision = { type: 'integer', minimum: 0 }
const csvText = { type: 'string', minLength: 1, maxLength: 30_000 }

export function csvState(plane: Plane, project: Project) {
  const context = plane.readContext({ ...project, scope: 'project' })
  const note = context.agent.proposals.find(value => value.startsWith(prefix))
  const summary = note ? JSON.parse(note.slice(prefix.length)) as CsvSummary : null
  return { revision: context.revision, summary }
}

export async function saveCsv(plane: Plane, project: Project,
  expectedRevision: unknown, csv: string | null, writer: 'human' | 'bay-agent') {
  if (typeof expectedRevision !== 'number' || !Number.isSafeInteger(expectedRevision) || expectedRevision < 0) {
    throw new Error('需要有效的 Context revision')
  }
  const context = plane.readContext({ ...project, scope: 'project' })
  if (context.revision !== expectedRevision) {
    return { status: 'conflict', actualRevision: context.revision }
  }
  const proposals = context.agent.proposals.filter(text => !text.startsWith(prefix))
  if (csv !== null) {
    if (!csv.trim() || csv.length > 30_000) throw new Error('CSV 为空或超过 30,000 字符')
    const [columns, ...rows] = parse(csv, { bom: true, skip_empty_lines: true }) as string[][]
    if (!columns?.length || columns.length > 16 || columns.some(name => !name.trim() || name.length > 32)) {
      throw new Error('表头需要 1–16 列，列名最多 32 字符')
    }
    const note = prefix + JSON.stringify({ rows: rows.length, columns })
    if (note.length > 1000) throw new Error('CSV 摘要超过 Context 的单项上限')
    proposals.push(note)
  }
  return plane.patchContext({ ...project, scope: 'project', writer,
    section: 'agent', expectedRevision, patch: { proposals } })
}

export function csvTools(plane: Plane): AgentKitToolV1[] {
  const definitions = [
    { name: 'load', effect: 'write', description: '加载 CSV 并保存项目摘要', fields: { csv: csvText, expectedRevision: revision } },
    { name: 'inspect', effect: 'read', description: '读取已加载的 CSV 摘要和版本', fields: {} },
    { name: 'clear', effect: 'write', description: '清除项目中的 CSV 摘要', fields: { expectedRevision: revision } },
  ] as const
  return definitions.map(({ name, effect, description, fields }) => ({
    id: moduleId + '.' + name, effect, description, version: '0.1.0',
    input: { type: 'object', properties: fields, required: Object.keys(fields), additionalProperties: false },
    async execute(value, { workbenchId, sessionId, guest, signal }) {
      signal.throwIfAborted()
      if (guest) throw new Error('此工具需要工作台所有者权限')
      const session = plane.inspect(workbenchId).sessions?.find(row => row.sessionId === sessionId)
      if (!session?.projectId) throw new Error('在所属项目的 Agent 会话中使用')
      const project = { workbenchId, projectId: session.projectId }
      if (name === 'inspect') return csvState(plane, project)
      const args = value as { csv?: unknown; expectedRevision?: unknown }
      if (name === 'load' && typeof args.csv !== 'string') throw new Error('请提供 CSV 文本')
      return saveCsv(plane, project, args.expectedRevision, name === 'clear' ? null : args.csv as string, 'bay-agent')
    },
  }))
}
~~~

### src/host.ts

~~~ts
import type { Context } from '@deepseek-ai/cordis'
import type { WorkbenchAgentKitV1, WorkbenchControlPlane } from 'dsh-bay'
import { csvTools } from './tools.js'

export const name = 'csv-loader-host'
export const inject = ['workbenchAgentKit', 'workbenchSessionRuntime']
export function apply(ctx: Context) {
  const kit = ctx.get<WorkbenchAgentKitV1>('workbenchAgentKit')
  const { plane } = ctx.get<{ plane: WorkbenchControlPlane }>('workbenchSessionRuntime')
  ctx.effect(() => kit.register({ moduleId: 'workbench.csv-loader', tools: csvTools(plane) }))
}
~~~

### src/index.tsx

~~~tsx
import { useEffect, useState } from 'react'
import type { WorkbenchControlPlane } from 'dsh-bay'
import { csvState, saveCsv } from './tools.js'

export function CsvPage({ plane, workbenchId, projectId }: {
  plane: WorkbenchControlPlane; workbenchId: string; projectId: string
}) {
  const project = { workbenchId, projectId }
  const [csv, setCsv] = useState('')
  const [status, setStatus] = useState('')
  const [busy, setBusy] = useState(false)
  const [data, setData] = useState(() => csvState(plane, project))
  useEffect(() => {
    const refresh = () => setData(csvState(plane, { workbenchId, projectId }))
    const unsubscribe = plane.subscribe(refresh)
    refresh()
    return unsubscribe
  }, [plane, workbenchId, projectId])
  const update = async (value: string | null) => {
    setBusy(true)
    try {
      const result = await saveCsv(plane, project, data.revision, value, 'human')
      setStatus(result.status === 'committed' ? '已保存' : '保存未完成，请查看最新项目状态后重试')
    } catch (error) { setStatus(String(error)) }
    finally { setBusy(false) }
  }
  return <section>
    <label>CSV 文本<textarea maxLength={30_000} value={csv} onChange={event => setCsv(event.target.value)} /></label>
    <button disabled={busy || !csv.trim()} onClick={() => void update(csv)}>加载 CSV</button>
    <button disabled={busy || !data.summary} onClick={() => void update(null)}>清除摘要</button>
    <p>{data.summary ? `${data.summary.rows} 行 · ${data.summary.columns.join('、')}` : '还没有加载数据'}</p>
    <p role="status">{status}</p>
  </section>
}
~~~

在模板的 Client Slot 中用项目身份作为 React `key`，待 `projectId` 就绪后再挂载。示例只保存行数和列名，原 CSV 由项目文件或原始输入保管。`proposals` 中带模块前缀的条目是该示例唯一维护的字段，其他条目在 CAS 写入时原样保留。
