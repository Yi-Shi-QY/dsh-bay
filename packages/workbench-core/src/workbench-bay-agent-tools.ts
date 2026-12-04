import type { AgentKitToolEffectV1, AgentKitToolV1 } from './agent-kit-contract.ts'
import { BayAgentDispatchConstraintError, type BayAgentController } from './foundation/workbench-bay-agent-work.ts'
import type { WorkbenchControlPlane } from './foundation/workbench-control-plane.ts'
import type { WorkbenchMemoryStore, WorkbenchMemoryWrite, MemorySource } from './workbench-memory-contract.ts'
import type { WorkbenchExtensionAccessSnapshotV1 } from './workbench-extension-access.ts'
import { areaContextOf } from './foundation/workbench-context.ts'

export const BAY_AGENT_TOOL_MODULE = 'workbench.bay'

type ToolDependencies = {
  plane: Pick<WorkbenchControlPlane, 'inspect' | 'patchContext'>
  controller(id: string): BayAgentController
  memory: WorkbenchMemoryStore | undefined
  createWork(id: string, args: Record<string, unknown>): Promise<unknown>
  /** Optional: returns the current extension access snapshot for the active Workbench. */
  extensionAccess?: () => WorkbenchExtensionAccessSnapshotV1
  /**
   * Optional: AgentKit registry for reading extension tool capabilities.
   * Type is `unknown` to avoid importing host-only HostAgentKit in client build.
   * Runtime: must be HostAgentKit with `inventory()` and `tool(id)` methods.
   */
  kit?: unknown
  /**
   * Optional: list available Agent modes with their IDs and names.
   * Type is `unknown` to avoid host-only imports in client build.
   * Runtime: must return Array<{ id: string; name: string; ... }>.
   */
  listAgentModes?: () => unknown
  /**
   * Optional: get approved capabilities for a given Agent mode (preset).
   * Type is `unknown` to avoid host-only imports in client build.
   * Runtime: binding(presetId) → { approvedCapabilities: Array<{ id, kind, version }> } | undefined.
   */
  modeBinding?: (presetId: string) => unknown
}

const text = { type: 'string', minLength: 1 }
const textList = { type: 'array', items: { type: 'string' }, maxItems: 64 }
const revision = { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER }
const schema = (properties: Record<string, unknown>, required: string[] = []) => ({ type: 'object', properties, required, additionalProperties: false })
const scopeFields = { areaId: text, projectId: text }
const contextFields = { summary: { type: 'string' }, nextActions: textList, blockers: textList, proposals: textList }
const sourceKinds = ['user', 'task', 'session', 'file'] as const
const taskStatuses = ['proposed', 'queued', 'running', 'waiting', 'needs_input', 'ready', 'blocked', 'failed', 'completed', 'stopped']

const record = (value: unknown): Record<string, unknown> => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected an object')
  return value as Record<string, unknown>
}
const string = (value: unknown, label: string, max = 20_000, allowEmpty = false): string => {
  if (typeof value !== 'string' || (!allowEmpty && !value.trim()) || value.length > max) throw new Error('Invalid ' + label)
  return value
}
const optionalString = (value: unknown, label: string): string | undefined => value === undefined ? undefined : string(value, label)
const integer = (value: unknown, label: string, min = 0, max = Number.MAX_SAFE_INTEGER): number => {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) throw new Error('Invalid ' + label)
  return value
}
const keys = (value: Record<string, unknown>, allowed: Record<string, unknown>) => {
  for (const key of Object.keys(value)) if (!Object.hasOwn(allowed, key)) throw new Error('Unexpected property: ' + key)
}
const memoryStore = (deps: ToolDependencies) => {
  if (!deps.memory) throw new Error('Workbench memory service unavailable')
  return deps.memory
}

export async function patchBayAgentContext(deps: Pick<ToolDependencies, 'plane' | 'controller'>, workbenchId: string, args: Record<string, unknown>) {
  const areaId = optionalString(args.areaId, 'areaId')
  const projectId = optionalString(args.projectId, 'projectId')
  if (areaId && projectId) throw new Error('Specify areaId or projectId')
  const expectedRevision = integer(args.expectedRevision, 'expectedRevision')
  const patch = record(args.patch)
  const scoped = !!(areaId || projectId)
  const allowed = scoped ? { ...contextFields, completed: textList } : { ...contextFields, currentFocus: { type: 'string' } }
  if (Object.keys(patch).some(key => !Object.hasOwn(allowed, key))) return { status: 'rejected' as const, reason: 'agent-context-fields-only' }
  if (!Object.keys(patch).length) throw new Error('Context patch is empty')
  const target = { ...(areaId ? { areaId } : {}), ...(projectId ? { projectId } : {}) }
  const result = await deps.plane.patchContext({ workbenchId, ...target, scope: projectId ? 'project' : areaId ? 'area' : 'workbench',
    writer: 'bay-agent', section: 'agent', expectedRevision, patch })
  if (result.status === 'committed' || result.status === 'conflict') {
    const actualRevision = result.status === 'conflict' && result.source === 'context' ? result.value?.revision : undefined
    await deps.controller(workbenchId).recordContextPatch({ ...target, expectedRevision, status: result.status,
      ...(actualRevision === undefined ? {} : { actualRevision }), patchFields: Object.keys(patch) })
  }
  return result
}

export function writeBayAgentMemory(memory: WorkbenchMemoryStore, workbenchId: string, args: Record<string, unknown>) {
  const id = string(args.id, 'id', 121)
  const requestId = string(args.requestId, 'requestId', 121)
  const expectedRevision = integer(args.expectedRevision, 'expectedRevision')
  const verification = args.verification
  if (verification !== 'verified' && verification !== 'needs-revalidation') throw new Error('Invalid review status')
  const index = memory.index(workbenchId).entries
  const actualRevision = Object.hasOwn(index, id) ? index[id]!.revision : 0
  if (expectedRevision > actualRevision) return { status: 'conflict' as const, actualRevision }
  const base = expectedRevision > 0 ? memory.read(workbenchId, id, expectedRevision) : undefined
  if (base?.entry.removed) throw new Error('Memory was removed')
  if (base?.entry.verification === 'candidate' || base?.entry.verification === 'needs-revalidation') {
    const { entry, body } = base
    if (args.title !== undefined || args.summary !== undefined || args.body !== undefined || args.source !== undefined
      || args.environmentDependent !== undefined || args.projectId !== undefined || args.areaId !== undefined) throw new Error('A review preserves the original memory and source')
    if (entry.verification === verification) throw new Error('Memory already has this review status')
    return memory.write(workbenchId, { ...entry, requestId, expectedRevision, body, verification }, 'bay-agent')
  }
  if (verification !== 'verified') throw new Error('Only an existing candidate can be marked for revalidation')
  const source = record(args.source)
  keys(source, { kind: true, reference: true, description: true })
  const kind = sourceKinds.find(kind => kind === source.kind)
  if (!kind || typeof args.environmentDependent !== 'boolean') throw new Error('Invalid memory source or environmentDependent')
  const parsedSource: MemorySource = { kind, reference: string(source.reference, 'source.reference', 2000), description: string(source.description, 'source.description', 2000, true) }
  const projectId = optionalString(args.projectId, 'projectId') ?? base?.entry.projectId
  const areaId = optionalString(args.areaId, 'areaId') ?? base?.entry.areaId
  const input: WorkbenchMemoryWrite = { id, requestId, expectedRevision, verification, source: parsedSource,
    title: string(args.title, 'title', 160), summary: string(args.summary, 'summary', 1200, true),
    body: string(args.body, 'body', 100_000, true), environmentDependent: args.environmentDependent,
    ...(areaId ? { areaId } : {}), ...(projectId ? { projectId } : {}) }
  return memory.write(workbenchId, input, 'bay-agent')
}

export function createWorkbenchBayAgentTools(deps: ToolDependencies): readonly AgentKitToolV1[] {
  const tool = (name: string, effect: AgentKitToolEffectV1, description: string, properties: Record<string, unknown>, required: string[],
    execute: (id: string, args: Record<string, unknown>) => unknown): AgentKitToolV1 => ({
    id: BAY_AGENT_TOOL_MODULE + '.' + name, version: '1.0.0', effect, description, input: schema(properties, required),
    async execute(value, context) {
      context.signal.throwIfAborted()
      if (context.guest) throw new Error('Bay Agent tools are owner-only')
      const args = record(value)
      keys(args, properties)
      return execute(context.workbenchId, args)
    },
  })

  return [
    tool('read_context', 'read', 'Read exact Workbench and optional Area or Project context with current revisions.', scopeFields, [], (id, args) => {
      const snapshot = deps.plane.inspect(id)
      const areaId = optionalString(args.areaId, 'areaId'), projectId = optionalString(args.projectId, 'projectId')
      if (areaId && projectId) throw new Error('Specify areaId or projectId')
      const area = areaId ? snapshot.areas.find(row => row.areaId === areaId) : undefined
      const project = projectId ? snapshot.projects?.find(row => row.projectId === projectId) : undefined
      if ((areaId && !area) || (projectId && !project)) throw new Error('Area or Project not found in this Workbench')
      return { workbenchId: id, workbench: snapshot.context, ...(area ? { areaId, area: area.context } : {}), ...(project ? { projectId, project: areaContextOf(project.context) } : {}) }
    }),
    tool('patch_agent_context', 'write', 'Patch only the agent section. Read its revision first. On conflict re-read and merge. Preserve existing completed entries.', {
      ...scopeFields, expectedRevision: revision, patch: schema({ ...contextFields, completed: textList, currentFocus: { type: 'string' } }),
    }, ['expectedRevision', 'patch'], (id, args) => patchBayAgentContext(deps, id, args)),
    tool('list_work_items', 'read', 'List Work Items with optional status and Area filters.', { status: { enum: taskStatuses }, areaId: text }, [], (id, args) => {
      const areaId = optionalString(args.areaId, 'areaId'), status = optionalString(args.status, 'status')
      if (status && !taskStatuses.includes(status)) throw new Error('Invalid Work Item status')
      return deps.controller(id).getSnapshot().workItems.filter(item => (!status || item.status === status) && (!areaId || item.areaId === areaId))
    }),
    tool('create_work_item', 'write', 'Draft a Work Item without starting it. Omit agentPreset to discover eligible presets without creating an item.', {
      areaId: text, objective: text, agentPreset: text, workspaceId: text, successCriteria: textList, inputs: textList, requestId: text,
      priority: { enum: ['low', 'normal', 'high'] }, dependsOn: { type: 'array', items: text, maxItems: 16 },
    }, ['areaId', 'objective'], (id, args) => deps.createWork(id, { ...args, start: false })),
    tool('dispatch_work_item', 'write', 'Start, stop or retry an existing Work Item. Ready items are reserved for human acceptance.', {
      workItemId: text, action: { enum: ['start', 'stop', 'retry'] },
    }, ['workItemId', 'action'], async (id, args) => {
      const controller = deps.controller(id), workItemId = string(args.workItemId, 'workItemId')
      const item = controller.getSnapshot().workItems.find(row => row.workItemId === workItemId)
      if (!item) throw new Error('Work Item not found in this Workbench')
      if (item.status === 'ready' || item.status === 'completed') throw new Error('Work Item already ready for review or completed')
      try {
        switch (args.action) {
          case 'start': return await controller.startWorkItem(workItemId)
          case 'stop': return await controller.stopWorkItem(workItemId)
          case 'retry': return await controller.retryWorkItem(workItemId)
          default: throw new Error('Invalid dispatch action')
        }
      } catch (error) {
        if (error instanceof BayAgentDispatchConstraintError) return error.result
        throw error
      }
    }),
    tool('resolve_attention', 'write', 'Resume a Work Item using a confirmed answer. Native approvals must be handled in DSH.', {
      attentionId: text, answer: text,
    }, ['attentionId', 'answer'], (id, args) => deps.controller(id).resolveAttention(string(args.attentionId, 'attentionId'), string(args.answer, 'answer'))),
    tool('list_memory', 'read', 'List current memory summaries and revisions.', {
      query: { type: 'string' }, areaId: text, limit: { type: 'integer', minimum: 1, maximum: 100 },
    }, [], (id, args) => memoryStore(deps).list(id, args.query === undefined ? '' : string(args.query, 'query', 20_000, true), optionalString(args.areaId, 'areaId'),
      args.limit === undefined ? undefined : integer(args.limit, 'limit', 1, 100))),
    tool('read_memory', 'read', 'Read the body and evidence source of a memory at a specific revision.', {
      id: text, revision: { ...revision, minimum: 1 },
    }, ['id'], (id, args) => memoryStore(deps).read(id, string(args.id, 'memory id'), args.revision === undefined ? undefined : integer(args.revision, 'revision', 1))),
    tool('write_memory', 'write', 'Write verified memory using expectedRevision=0 for new entries. To review a candidate, read its body and source, then pass only id, requestId, expectedRevision and verification. Use needs-revalidation when evidence cannot be confirmed.', {
      id: text, requestId: text, expectedRevision: revision, verification: { enum: ['verified', 'needs-revalidation'] },
      ...scopeFields, title: text, summary: { type: 'string' }, body: { type: 'string' }, environmentDependent: { type: 'boolean' },
      source: schema({ kind: { enum: sourceKinds }, reference: text, description: { type: 'string' } }, ['kind', 'reference', 'description']),
    }, ['id', 'requestId', 'expectedRevision', 'verification'], (id, args) => writeBayAgentMemory(memoryStore(deps), id, args)),
    tool('list_areas', 'read', 'List Areas and Projects with their workbench-relative folders. Pass view=projects to list only Projects.', {
      view: { enum: ['all', 'projects'] },
    }, [], (id, args) => {
      if (args.view !== undefined && args.view !== 'all' && args.view !== 'projects') throw new Error('Invalid layout view')
      const snapshot = deps.plane.inspect(id)
      return { projects: snapshot.projects?.map(({ projectId, name, relativePath, workspaceId }) => ({ projectId, name, relativePath, workspaceId })) ?? [],
        ...(args.view === 'projects' ? {} : { areas: snapshot.areas.map(({ areaId, label, active, archived, ownership, project }) => ({ areaId, label, active, archived, ownership, project })) }) }
    }),
    tool('list_available_extensions', 'read', 'List inner-page extensions installed in this Workbench with their AgentKit module IDs and availability status.', {}, [], () => {
      const access = deps.extensionAccess?.()
      if (!access) return { status: 'unavailable' as const, extensions: [] }
      const kit = deps.kit as { inventory(): { tools: readonly { id: string }[] }; tool(id: string): { capabilities?: readonly string[] } | undefined } | undefined
      return {
        status: access.status,
        extensions: access.extensions.map(({ moduleId, label, editorIds, allowed, availability }) => {
          const tools = kit === undefined ? [] : kit.inventory().tools
            .filter(tool => tool.id.startsWith(moduleId + '.'))
            .map(tool => {
              const fullTool = kit.tool(tool.id)
              return {
                name: tool.id,
                capabilities: fullTool?.capabilities ?? [],
              }
            })
          return { moduleId, label, editorIds, allowed, availability, tools }
        }),
      }
    }),
    tool('list_mode_tool_bindings', 'read', 'List which AgentKit tools each available Agent mode is authorized to use, with tool capability tags. Use this to match task requirements to the right mode.', {}, [], () => {
      const listModes = deps.listAgentModes as (() => Array<{ id: string; name: string; description?: string }>) | undefined
      const binding = deps.modeBinding as ((presetId: string) => { approvedCapabilities: readonly { id: string; kind: string; version: string }[] } | undefined) | undefined
      const kit = deps.kit as { tool(id: string): { capabilities?: readonly string[] } | undefined } | undefined
      if (!listModes || !binding || !kit) {
        return { status: 'unavailable' as const, modes: [] }
      }
      const modes = listModes()
      return {
        status: 'available' as const,
        modes: modes.map(mode => {
          const modeBinding = binding(mode.id)
          const authorizedTools = modeBinding === undefined ? [] : modeBinding.approvedCapabilities
            .filter(cap => cap.kind === 'tool')
            .map(cap => {
              const tool = kit.tool(cap.id)
              return {
                name: cap.id,
                capabilities: tool?.capabilities ?? [],
              }
            })
          return {
            modeId: mode.id,
            modeName: mode.name,
            description: mode.description,
            authorizedTools,
          }
        }),
      }
    }),
  ]
}
