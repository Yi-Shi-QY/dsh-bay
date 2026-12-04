import { isDeepStrictEqual } from 'node:util'
import type { HostConnectionHandle } from '@deepseek-ai/dsh-client-connection'
import type { AgentKitCallContextV1, AgentKitToolV1 } from './agent-kit-contract.ts'
import { bayAgentToolRoute } from './bay-agent-contract.ts'
import type { HostWorkbenchDirectory } from './host-workbench-directory.ts'
import { WorkbenchAccessError, type HostWorkbenchAccess } from './host-workbench-access.ts'
import { agentKitToolName } from './host-agent-kit.ts'
import { withWorkbenchExecutionOrigin } from './host-workbench-native-access.ts'
import { WorkerToolAccessError } from './workbench-worker-tools.ts'

type ToolSession = { tools: readonly AgentKitToolV1[]; context: AgentKitCallContextV1; leaseId: string }
type ResolveToolSession = (workbenchId: string, sessionId: string, signal: AbortSignal, toolId?: string) => ToolSession
const response = (body: unknown, status = 200) => Response.json(body, { status, headers: { 'cache-control': 'no-store' } })
const record = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected object')
  return value as Record<string, unknown>
}
const identifier = (value: unknown, label: string): string => {
  if (typeof value !== 'string' || !value.trim() || value.length > 256) throw new Error('Invalid ' + label)
  return value
}

/** DSH Alpha.3 registers exact paths. Keep both routes in step with the directory. */
export function installBayAgentToolRoutes(fetch: NonNullable<HostConnectionHandle['fetch']>,
  directory: Pick<HostWorkbenchDirectory, 'getSnapshot' | 'subscribe'>,
  access: Pick<HostWorkbenchAccess, 'resolve' | 'authorize' | 'run'>, resolveSession: ResolveToolSession,
  readJson: (request: Request) => Promise<unknown>,
) {
  const registered = new Map<string, (() => Promise<void>)[]>()
  const requests = new Map<string, { args: Record<string, unknown>; pending: Promise<unknown>; finished: boolean }>()
  const handler = async (request: Request, workbenchId: string, action: 'inventory' | 'invoke') => {
    try {
      const actor = access.resolve(request.headers)
      if (actor.actor === 'lan-guest') throw new WorkerToolAccessError('Workbench tools are owner-only')
      access.authorize(actor, 'view', { workbenchId })
      const input = action === 'invoke' ? record(await readJson(request)) : undefined
      const headerSession = /^Bay-Session (\S+)$/iu.exec(request.headers.get('authorization') ?? '')?.[1]
      const selectedSession = input ? input.sessionId : new URL(request.url).searchParams.get('sessionId')
      if (headerSession && selectedSession && selectedSession !== headerSession) throw new WorkerToolAccessError('Conflicting session identifiers')
      const sessionId = identifier(selectedSession ?? headerSession, 'sessionId')
      const toolId = input ? identifier(input.toolId, 'toolId') : undefined
      const target = { workbenchId, sessionId }
      access.authorize(actor, 'view', target)
      const execute = async () => {
        const session = resolveSession(workbenchId, sessionId, request.signal, toolId)
        if (!input) return { tools: session.tools.map(({ id, description, effect, input }) => ({ id, name: agentKitToolName(id), description, effect, input })) }
        const tool = session.tools.find(tool => tool.id === toolId)
        if (!tool) throw new WorkerToolAccessError('Tool is unavailable for this session')
        const args = record(input.args)
        const requestId = identifier(input.requestId, 'requestId')
        const key = JSON.stringify([actor.accessId, workbenchId, sessionId, session.leaseId, requestId])
        const previous = requests.get(key)
        if (previous) {
          if (!isDeepStrictEqual(previous.args, { toolId, args })) throw new Error('Request ID was already used for a different invocation')
          return { result: await previous.pending ?? null }
        }
        const invoke = () => tool.execute(args, session.context)
        const pending = tool.effect === 'read' ? invoke() : access.run(actor, 'tasks', target, invoke)
        const entry = { args: { toolId, args }, pending, finished: false }
        requests.set(key, entry)
        try { return { result: await pending ?? null } }
        catch (error) { requests.delete(key); throw error }
        finally {
          entry.finished = true
          if (requests.size > 128) for (const [id, cached] of requests) {
            if (cached.finished) requests.delete(id)
            if (requests.size <= 128) break
          }
        }
      }
      const result = actor.actor === 'desktop' ? await execute()
        : await withWorkbenchExecutionOrigin({ accessId: actor.accessId, workbenchId, actor: actor.actor }, execute)
      return response(result)
    } catch (error) {
      return response({ error: error instanceof Error ? error.message : String(error) },
        error instanceof WorkerToolAccessError ? 403 : error instanceof WorkbenchAccessError ? error.status : 400)
    }
  }
  const reconcile = () => {
    const current = directory.getSnapshot().value.workbenches
    for (const [id, disposers] of registered) {
      if (Object.hasOwn(current, id) && current[id]!.archivedAt === undefined) continue
      registered.delete(id)
      for (const off of disposers) void off()
    }
    for (const item of Object.values(current)) {
      const id = item.workbenchId
      if (item.archivedAt !== undefined || registered.has(id)) continue
      const disposers = [
        fetch.register({ path: bayAgentToolRoute(id, 'inventory'), methods: ['GET'], requestBody: 'buffered', fetch: request => handler(request, id, 'inventory') }),
        fetch.register({ path: bayAgentToolRoute(id, 'invoke'), methods: ['POST'], requestBody: 'streaming', fetch: request => handler(request, id, 'invoke') }),
      ]
      registered.set(id, disposers)
    }
  }
  reconcile()
  const unsubscribe = directory.subscribe(reconcile)
  return () => {
    unsubscribe()
    for (const disposers of registered.values()) for (const off of disposers) void off()
    registered.clear()
    requests.clear()
  }
}
