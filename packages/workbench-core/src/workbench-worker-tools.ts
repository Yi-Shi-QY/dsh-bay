import type { AgentKitToolV1 } from './agent-kit-contract.ts'
import { buildWorkbenchBayAgentPromptContext, workbenchBayAgentExecutionStaleReason,
  type WorkbenchBayAgentExecutionLeaseV1 } from './foundation/workbench-bay-agent-adapter.ts'
import type { BayAgentWorkerRuntimeEventV1 } from './foundation/workbench-bay-agent-work.ts'
import type { WorkbenchControlPlane } from './foundation/workbench-control-plane.ts'
import type { WorkbenchMemoryEntry, WorkbenchMemoryPromptSource, WorkbenchMemoryStore } from './workbench-memory-contract.ts'

export const WORKER_TOOL_MODULE = 'workbench.worker'

type WorkerReport = Omit<Extract<BayAgentWorkerRuntimeEventV1, { type: 'assignment.report' }>, 'runtimeAssignmentId'>

export interface WorkerToolDependencies {
  plane: Pick<WorkbenchControlPlane, 'inspect' | 'patchContext'>
  memory: (WorkbenchMemoryStore & WorkbenchMemoryPromptSource) | undefined
  runtimeAssignmentId: string
  reportRuntime: (runtimeAssignmentId: string, event: WorkerReport) => Promise<void>
}

export class WorkerToolAccessError extends Error {
  constructor(message: string) { super(message); this.name = 'WorkerToolAccessError' }
}

const object = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected object')
  return value as Record<string, unknown>
}
const string = (value: unknown, name: string, max: number, allowEmpty = false): string => {
  if (typeof value !== 'string' || value.length > max || (!allowEmpty && !value.trim())) throw new Error('Invalid ' + name)
  return value
}
const integer = (value: unknown, name: string, min = 0): number => {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min) throw new Error('Invalid ' + name)
  return value
}
const keys = (args: Record<string, unknown>, properties: Record<string, unknown>) => {
  for (const key of Object.keys(args)) if (!Object.hasOwn(properties, key)) throw new Error('Unexpected property: ' + key)
}
const text = (maxLength: number, minLength = 1) => ({ type: 'string', maxLength, minLength })
const revision = (minimum = 0) => ({ type: 'integer', minimum, maximum: Number.MAX_SAFE_INTEGER })
const schema = (properties: Record<string, unknown>, required: string[] = []) =>
  ({ type: 'object', properties, required, additionalProperties: false })
const list = { type: 'array', maxItems: 64, items: text(1000, 0) }
const patchFields = { summary: text(20_000, 0), completed: list, nextActions: list, blockers: list, proposals: list }
const sourceKinds = ['user', 'task', 'session', 'file'] as const
const sourceFields = { kind: { enum: sourceKinds }, reference: text(2000), description: text(2000, 0) }

export function assertWorkerToolLease(plane: WorkerToolDependencies['plane'], workbenchId: string, sessionId: string, lease: WorkbenchBayAgentExecutionLeaseV1) {
  if (workbenchId !== lease.workbenchId) throw new WorkerToolAccessError('Worker lease stale: workbench-replaced')
  if (!lease.sessionId || sessionId !== lease.sessionId) throw new WorkerToolAccessError('Worker lease stale: session-changed')
  const snapshot = plane.inspect(workbenchId)
  const reason = workbenchBayAgentExecutionStaleReason(lease, snapshot)
  if (reason) throw new WorkerToolAccessError('Worker lease stale: ' + reason)
  return snapshot
}

export function createWorkbenchWorkerTools(deps: WorkerToolDependencies, lease: WorkbenchBayAgentExecutionLeaseV1): readonly AgentKitToolV1[] {
  const tool = (name: string, effect: AgentKitToolV1['effect'], description: string, properties: Record<string, unknown>, required: string[],
    run: (args: Record<string, unknown>, snapshot: ReturnType<WorkerToolDependencies['plane']['inspect']>) => unknown): AgentKitToolV1 => ({
    id: WORKER_TOOL_MODULE + '.' + name, version: '1.0.0', effect, description, input: schema(properties, required),
    async execute(input, context) {
      const args = object(input)
      if (['workbenchId', 'areaId', 'projectId', 'sessionId', 'runtimeAssignmentId'].some(key => Object.hasOwn(args, key))) {
        throw new WorkerToolAccessError('Worker tool target is fixed by its lease')
      }
      keys(args, properties)
      context.signal.throwIfAborted()
      if (context.guest) throw new WorkerToolAccessError('Worker tools require Workbench owner access')
      return run(args, assertWorkerToolLease(deps.plane, context.workbenchId, context.sessionId, lease))
    },
  })
  const memory = () => {
    if (!deps.memory) throw new Error('Workbench memory service unavailable')
    return deps.memory
  }
  const owns = (entry: WorkbenchMemoryEntry) => lease.projectId === undefined
    ? entry.projectId === undefined && entry.areaId === lease.areaId
    : entry.projectId === lease.projectId
  const scope = lease.projectId ? { projectId: lease.projectId } : { areaId: lease.areaId }
  const prompt = (snapshot: ReturnType<WorkerToolDependencies['plane']['inspect']>, includeMemory: boolean) => buildWorkbenchBayAgentPromptContext({
    snapshot, areaId: lease.areaId, ...scope, ...(includeMemory && deps.memory ? { memory: deps.memory } : {}),
  })
  const report = async (state: WorkerReport['state'], summary: string, question?: string) => {
    await deps.reportRuntime(deps.runtimeAssignmentId, { type: 'assignment.report', state, summary, ...(question === undefined ? {} : { question }) })
    return { accepted: true }
  }
  return [
    tool('read_context', 'read', 'Read the assigned Area or Project context and its revision.', {}, [], (_args, snapshot) => {
      const { area } = prompt(snapshot, false)
      return {
        areaId: lease.areaId, ...scope, revision: area!.contextRevision,
        human: area!.human, agent: area!.agent,
      }
    }),
    tool('patch_agent_context', 'write', 'Patch the assigned context agent section using its expected revision.', {
      expectedRevision: revision(), patch: schema(patchFields),
    }, ['expectedRevision', 'patch'], async args => {
      const patch = object(args.patch)
      keys(patch, patchFields)
      if (!Object.keys(patch).length) throw new Error('Context patch is empty')
      const result = await deps.plane.patchContext({ workbenchId: lease.workbenchId, ...scope, scope: lease.projectId ? 'project' : 'area',
        writer: 'bay-agent', section: 'agent', expectedRevision: integer(args.expectedRevision, 'expectedRevision'), patch })
      if (result.status !== 'conflict') return result
      const latest = result.value?.revision ?? prompt(deps.plane.inspect(lease.workbenchId), false).area?.contextRevision
      return { ...result, actualRevision: latest }
    }),
    tool('write_memory', 'write', 'Write a sourced candidate memory in the assigned scope.', {
      id: text(121), requestId: text(121), expectedRevision: revision(), title: text(160), summary: text(1200, 0),
      body: text(100_000, 0), source: schema(sourceFields, Object.keys(sourceFields)), environmentDependent: { type: 'boolean' },
      verification: { const: 'candidate' },
    }, ['id', 'requestId', 'expectedRevision', 'title', 'summary', 'body', 'source', 'environmentDependent'], args => {
      if (args.verification !== undefined && args.verification !== 'candidate') throw new Error('Worker memory verification must be candidate')
      const id = string(args.id, 'id', 121)
      const store = memory()
      const entries = store.index(lease.workbenchId).entries
      const previous = Object.hasOwn(entries, id) ? entries[id] : undefined
      if (previous && (!owns(previous) || previous.author !== 'worker' || previous.verification !== 'candidate' || previous.removed)) {
        throw new WorkerToolAccessError('Memory is outside this Worker candidate scope')
      }
      const source = object(args.source)
      keys(source, sourceFields)
      const kind = sourceKinds.find(kind => kind === source.kind)
      if (!kind || typeof args.environmentDependent !== 'boolean') throw new Error('Invalid source or environmentDependent')
      return store.write(lease.workbenchId, {
        ...scope, id, requestId: string(args.requestId, 'requestId', 121), expectedRevision: integer(args.expectedRevision, 'expectedRevision'),
        title: string(args.title, 'title', 160), summary: string(args.summary, 'summary', 1200, true), body: string(args.body, 'body', 100_000, true),
        source: { kind, reference: string(source.reference, 'source.reference', 2000), description: string(source.description, 'source.description', 2000, true) },
        verification: 'candidate', environmentDependent: args.environmentDependent,
      }, 'worker')
    }),
    tool('read_memory', 'read', 'Read a memory revision from the assigned scope.', {
      id: text(121), revision: revision(1),
    }, ['id'], args => {
      const store = memory(), id = string(args.id, 'id', 121)
      const entries = store.index(lease.workbenchId).entries
      const entry = Object.hasOwn(entries, id) ? entries[id] : undefined
      if (!entry || entry.removed || !owns(entry)) throw new WorkerToolAccessError('Memory is outside this Worker scope')
      const result = store.read(lease.workbenchId, id, args.revision === undefined ? undefined : integer(args.revision, 'revision', 1))
      if (result.entry.removed || !owns(result.entry)) throw new WorkerToolAccessError('Memory revision is outside this Worker scope')
      return result
    }),
    tool('report_progress', 'write', 'Update the current Assignment progress.', { summary: text(1000) }, ['summary'],
      args => report('progress', string(args.summary, 'summary', 1000))),
    tool('open_attention', 'write', 'Ask the operator for input or report a blocker.', {
      state: { enum: ['needs_input', 'blocked'] }, question: text(1000),
    }, ['state', 'question'], args => {
      const question = string(args.question, 'question', 1000)
      if (args.state !== 'needs_input' && args.state !== 'blocked') throw new Error('Invalid attention state')
      // The existing runtime converts a waiting report into needs_input and opens the question.
      return report(args.state === 'needs_input' ? 'waiting' : 'blocked', question, question)
    }),
    tool('refresh_context', 'read', 'Read Workbench context, assigned context and up to 6000 characters of memory summaries.', {}, [],
      (_args, snapshot) => prompt(snapshot, true)),
  ]
}
