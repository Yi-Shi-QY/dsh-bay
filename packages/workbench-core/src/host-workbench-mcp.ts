import { randomUUID } from 'node:crypto'
import { Client } from '@modelcontextprotocol/client'
import { InMemoryTransport, Server } from '@modelcontextprotocol/server'
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/server/validators/ajv'
import type { AgentKitSkillV1, AgentKitToolV1 } from './agent-kit-contract.ts'
import { agentKitToolName } from './host-agent-kit.ts'

interface WorkbenchMcpOptions {
  readonly workbenchId: string
  readonly title: string
  readonly agentId: string
  readonly revision: number
  readonly sessionId: string
  readonly tools: readonly AgentKitToolV1[]
  readonly skills: readonly AgentKitSkillV1[]
  authorized(): boolean
  approved(capability: AgentKitToolV1 | AgentKitSkillV1, kind: 'tool' | 'skill'): boolean
}

interface PendingCall {
  readonly signal: AbortSignal
  completion?: Promise<unknown>
}

const REQUEST_ID = 'dsh-bay/requestId'

export function openWorkbenchMcp(options: WorkbenchMcpOptions) {
  const { workbenchId, title, agentId, revision, sessionId } = options
  const tools = new Map(options.tools.map(tool => [agentKitToolName(tool.id), tool]))
  const skills = new Map(options.skills.map(skill => [
    'dshbay-skill://workbench/' + encodeURIComponent(workbenchId) + '/' + encodeURIComponent(skill.id) + '?version=' + encodeURIComponent(skill.version), skill,
  ]))
  const lifetime = new AbortController()
  const calls = new Map<string, PendingCall>()
  let connection: Promise<Client> | undefined

  function authorize() {
    if (lifetime.signal.aborted || !options.authorized()) throw new Error('工作台能力授权已撤销或当前会话无权调用。')
  }

  async function start(): Promise<Client> {
    const server = new Server({ name: 'dsh-bay:' + workbenchId, title, version: '1.0.0' }, { capabilities: { tools: {}, resources: {} } })
    const validator = new AjvJsonSchemaValidator()
    const checks = new Map<AgentKitToolV1, ReturnType<typeof validator.getValidator>>()
    server.setRequestHandler('tools/list', () => {
      authorize()
      return { tools: [...tools].filter(([, tool]) => options.approved(tool, 'tool')).map(([name, tool]) => ({
        name,
        description: tool.description,
        inputSchema: { ...tool.input, type: 'object' },
        annotations: { readOnlyHint: tool.effect === 'read', openWorldHint: tool.effect === 'external' },
        _meta: { 'dsh-bay/capabilityId': tool.id, 'dsh-bay/version': tool.version },
      })) }
    })
    server.setRequestHandler('tools/call', async ({ params }, context) => {
      authorize()
      const tool = tools.get(params.name)
      if (!tool || !options.approved(tool, 'tool')) throw new Error('工作台工具授权已撤销或版本已变化。')
      const input = params.arguments ?? {}
      let validate = checks.get(tool)
      if (!validate) {
        validate = validator.getValidator(tool.input)
        checks.set(tool, validate)
      }
      if (!validate(input).valid) return { isError: true, content: [{ type: 'text', text: '工作台工具参数不符合定义。' }] }
      const requestId = params._meta?.[REQUEST_ID]
      const pending = typeof requestId === 'string' ? calls.get(requestId) : undefined
      if (requestId !== undefined && !pending) throw new Error('工作台工具调用已取消。')
      const signals = [lifetime.signal, context.mcpReq.signal]
      if (pending) signals.push(pending.signal)
      const signal = AbortSignal.any(signals)
      signal.throwIfAborted()
      const completion = tool.execute(input, { workbenchId, agentId, revision, sessionId, guest: false, signal })
      if (pending) pending.completion = completion
      const value = await completion
      signal.throwIfAborted()
      authorize()
      if (!options.approved(tool, 'tool')) throw new Error('工作台工具授权已撤销或版本已变化。')
      return {
        content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) ?? '' }],
        structuredContent: value === undefined ? {} : { value },
      }
    })
    server.setRequestHandler('resources/list', () => {
      authorize()
      return { resources: [...skills].filter(([, skill]) => options.approved(skill, 'skill')).map(([uri, skill]) => ({
        uri, name: skill.id, description: skill.description, mimeType: 'text/markdown',
      })) }
    })
    server.setRequestHandler('resources/read', ({ params }) => {
      authorize()
      const skill = skills.get(params.uri)
      if (!skill || !options.approved(skill, 'skill')) throw new Error('工作台 Skill 授权已撤销或版本已变化。')
      return { contents: [{ uri: params.uri, mimeType: 'text/markdown', text: skill.content }] }
    })

    const client = new Client({ name: 'dsh-bay', version: '1.0.0' })
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    const close = () => { void Promise.allSettled([client.close(), server.close()]) }
    lifetime.signal.addEventListener('abort', close, { once: true })
    try {
      await server.connect(serverTransport)
      lifetime.signal.throwIfAborted()
      await client.connect(clientTransport)
      return client
    } catch (error) {
      lifetime.signal.removeEventListener('abort', close)
      close()
      connection = undefined
      throw error
    }
  }

  async function connect() {
    authorize()
    const client = await (connection ??= start())
    authorize()
    return client
  }

  async function invoke(tool: AgentKitToolV1, args: Record<string, unknown>, signal: AbortSignal) {
    const client = await connect()
    signal.throwIfAborted()
    const name = agentKitToolName(tool.id)
    const requestId = randomUUID()
    const call: PendingCall = { signal }
    calls.set(requestId, call)
    try {
      return await client.callTool({ name, arguments: args, _meta: { [REQUEST_ID]: requestId } }, {
        signal, timeout: 125_000, toolDefinition: { name, inputSchema: { ...tool.input, type: 'object' } },
      })
    } finally {
      calls.delete(requestId)
      await call.completion?.catch(() => undefined)
    }
  }

  return { connect, invoke, dispose: () => lifetime.abort() }
}
