import { setTimeout as delay } from 'node:timers/promises'
import { Context } from '@deepseek-ai/cordis'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import LlmRuntime from '@deepseek-ai/dsh-llm'
import SessionStore from '@deepseek-ai/dsh-session'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolsService from '@deepseek-ai/dsh-tools'
import { apply as applyNativeToolRegistry } from '@deepseek-ai/dsh-tool-registry-native'
import { expect, it, vi } from 'vitest'
import { HostAgentKit } from '../src/host-agent-kit.ts'
import { installAgentKitBinder } from '../src/host-agent-kit-binder.ts'
import type { WorkbenchAgentDefinitionV1 } from '../src/agent-assembly-model.ts'
import { openWorkbenchMcp } from '../src/host-workbench-mcp.ts'
import { currentWorkbenchExecutionOrigin, withWorkbenchExecutionOrigin } from '../src/host-workbench-native-access.ts'

const toolId = 'workbench.fixture.echo'
const skill = { id: 'workbench.fixture.guide', version: '1', description: 'Guide', content: '# Use echo' }
const schema = { type: 'object', properties: { message: { type: 'string' } }, required: ['message'], additionalProperties: false }

function cliKit(args: readonly string[]) {
  const kit = new HostAgentKit()
  kit.register({ moduleId: 'workbench.fixture', cliTools: [{
    id: toolId, version: '1', description: 'Echo', effect: 'read', input: schema,
    command: process.execPath, cwd: process.cwd(), args,
  }], skills: [skill] })
  return kit
}

it('offers only versioned approvals for the named workbench and calls the actual CLI over MCP', async () => {
  const cliArgs = ['-e', 'let input = ""; process.stdin.on("data", chunk => input += chunk); process.stdin.on("end", () => process.stdout.write(input));']
  const kit = cliKit(cliArgs)
  cliArgs.splice(0, cliArgs.length)
  const tool = kit.tool(toolId)!
  const registeredSkill = kit.skill(skill.id)!
  const approvals = new Set([tool, registeredSkill])
  const first = openWorkbenchMcp({
    workbenchId: 'first', title: 'First workbench', sessionId: 'first-session', agentId: 'assistant', revision: 2,
    tools: [tool], skills: [registeredSkill], approved: capability => approvals.has(capability),
    authorized: () => currentWorkbenchExecutionOrigin()?.actor !== 'lan-guest',
  })
  const second = openWorkbenchMcp({
    workbenchId: 'second', title: 'Second workbench', sessionId: 'second-session', agentId: 'assistant', revision: 1,
    tools: [tool], skills: [registeredSkill], approved: () => false, authorized: () => true,
  })
  try {
    const [client, other] = await Promise.all([first.connect(), second.connect()])
    expect(client.getServerVersion()).toMatchObject({ name: 'dsh-bay:first', title: 'First workbench' })
    expect(other.getServerVersion()).toMatchObject({ name: 'dsh-bay:second', title: 'Second workbench' })
    const { tools } = await client.listTools()
    expect(tools).toMatchObject([{ name: 'workbench_fixture_echo', _meta: { 'dsh-bay/capabilityId': toolId, 'dsh-bay/version': '1' } }])
    expect(await other.listTools()).toMatchObject({ tools: [] })
    const { resources } = await client.listResources()
    expect(resources).toHaveLength(1)
    const uri = resources[0]!.uri
    expect(await client.readResource({ uri })).toMatchObject({ contents: [{ uri, mimeType: 'text/markdown', text: skill.content }] })
    await expect(other.readResource({ uri })).rejects.toThrow()
    const invalid = await first.invoke(tool, { message: 123 }, new AbortController().signal)
    expect(invalid.isError).toBe(true)
    const input = { message: '--unsafe & this stays data' }
    expect(await first.invoke(tool, input, new AbortController().signal)).toMatchObject({
      structuredContent: { value: { input, context: { workbenchId: 'first', sessionId: 'first-session', agentId: 'assistant', revision: 2 } } },
    })
    const guest = { accessId: 'guest', actor: 'lan-guest' as const, workbenchId: 'first' }
    await expect(withWorkbenchExecutionOrigin(guest, () => client.readResource({ uri }))).rejects.toThrow()
    await expect(withWorkbenchExecutionOrigin(guest, () => first.invoke(tool, input, new AbortController().signal))).rejects.toThrow(/授权/)
    approvals.clear()
    expect(await client.listTools(undefined, { cacheMode: 'refresh' })).toMatchObject({ tools: [] })
    await expect(client.readResource({ uri })).rejects.toThrow()
    await expect(first.invoke(tool, input, new AbortController().signal)).rejects.toThrow()
  } finally {
    first.dispose()
    second.dispose()
  }
})

it('waits for a running tool to release its resources on cancellation', async () => {
  const started = Promise.withResolvers<void>()
  const cancelled = Promise.withResolvers<void>()
  const canFinish = Promise.withResolvers<void>()
  const finished = vi.fn()
  const tool = {
    id: toolId, version: '1', description: 'Wait', effect: 'read' as const, input: schema,
    execute: async (_args: unknown, context: { signal: AbortSignal }) => {
      context.signal.addEventListener('abort', () => cancelled.resolve(), { once: true })
      started.resolve()
      await canFinish.promise
      finished()
    },
  }
  const mcp = openWorkbenchMcp({
    workbenchId: 'first', title: 'First', sessionId: 'session', agentId: 'assistant', revision: 1,
    tools: [tool], skills: [], approved: () => true, authorized: () => true,
  })
  const controller = new AbortController()
  const settled = vi.fn()
  const result = mcp.invoke(tool, { message: 'wait' }, controller.signal).finally(settled)
  const rejection = expect(result).rejects.toThrow()
  try {
    await started.promise
    controller.abort()
    await cancelled.promise
    await delay(10)
    expect(settled).not.toHaveBeenCalled()
    canFinish.resolve()
    await rejection
    expect(finished).toHaveBeenCalledOnce()
  } finally {
    canFinish.resolve()
    mcp.dispose()
  }
})

it('mounts into the real DSH session scope and keeps other workbench and ordinary sessions separate', async () => {
  const root = new Context()
  const kit = new HostAgentKit()
  const execute = vi.fn(async (_args: unknown, context: { workbenchId: string }) => ({ workbench: context.workbenchId }))
  kit.register({ moduleId: 'workbench.fixture', tools: [{ id: toolId, version: '1', description: 'Echo', effect: 'read', input: schema, execute }] })
  const selections = new Map([['first', 'bay:first:assistant@1'], ['second', 'bay:second:assistant@1']])
  const definition: WorkbenchAgentDefinitionV1 = {
    schemaVersion: 2, agentId: 'assistant', revision: 1, name: 'Assistant', description: 'Test', basePreset: 'standard',
    blocks: [], tools: [toolId], skills: [], origin: { kind: 'manual' }, updatedAt: new Date().toISOString(),
  }
  try {
    await root.plugin(SessionProjectionRegistry)
    await root.plugin(SessionStore)
    await root.plugin(AgentRegistry)
    await root.plugin(LlmRuntime)
    await root.plugin(SystemPrompt)
    await root.plugin(ToolsService)
    await root.plugin({ apply: applyNativeToolRegistry, inject: ['tools'] })
    await root.plugin(AgentLoop, { agents: [] })
    const dispose = installAgentKitBinder(root as never, {
      kit, presets: { composedPreset: () => undefined },
      binding: presetId => {
        const match = [...selections].find(([, value]) => value === presetId)
        return match && { workbenchId: match[0], definition, approvedCapabilities: [{ id: toolId, kind: 'tool', version: '1' }] }
      },
      ownsSession: (workbenchId, sessionId) => workbenchId === sessionId,
      authorizeInvocation: (workbenchId, sessionId) => workbenchId === sessionId,
    })
    try {
      const create = (sessionId: string) => root.agents.create({ sessionId, agentOptions: { provider: 'fake', model: 'tiny' } })
      const first = (await create('first')).agent
      const second = (await create('second')).agent
      const ordinary = (await create('ordinary')).agent
      root.emit('agent-preset/selected', first.id, selections.get('first')!)
      root.emit('agent-preset/selected', second.id, selections.get('second')!)
      root.emit('agent-preset/selected', ordinary.id, selections.get('first')!)
      const name = 'workbench_fixture_echo'
      expect(root.tools.get(name)).toBeUndefined()
      expect(root.tools.get(name, ordinary)).toBeUndefined()
      const firstTool = root.tools.get(name, first)!
      const secondTool = root.tools.get(name, second)!
      const args = { message: 'hello' }
      await expect(firstTool.execute(args, { agent: first, signal: new AbortController().signal } as never)).resolves.toEqual({ workbench: 'first' })
      await expect(secondTool.execute(args, { agent: second, signal: new AbortController().signal } as never)).resolves.toEqual({ workbench: 'second' })
      root.emit('agent-preset/selected', ordinary.id, 'standard')
      expect(root.tools.get(name, first)).toBe(firstTool)
      expect(root.tools.get(name, second)).toBe(secondTool)
      root.emit('agent-preset/selected', first.id, 'standard')
      expect(root.tools.get(name, first)).toBeUndefined()
      expect(root.tools.get(name, second)).toBe(secondTool)
      await expect(firstTool.execute(args, { agent: first, signal: new AbortController().signal } as never)).rejects.toThrow(/授权/)
    } finally {
      dispose()
    }
  } finally {
    await root.fiber.dispose()
  }
})
