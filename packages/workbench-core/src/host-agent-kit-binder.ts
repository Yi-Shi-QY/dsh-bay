/**
 * Mount the tools and skills an assembled agent selected into that agent's own scope.
 *
 * Extension executors live in `HostAgentKit`, outside every agent. When an
 * agent is created or switches preset, the binder reads its preset id and,
 * for a registered `bay:` revision, registers exactly the selected tools and
 * skills on `agent.ctx`. Nothing else can see them, and they disappear with
 * the agent scope.
 */

import type { Agent } from '@deepseek-ai/dsh-agent'
import { createMcpToolDefinition } from '@deepseek-ai/dsh-mcp-client'
import type { AgentPresetRegistry } from '@deepseek-ai/dsh-agent-preset-registry'
import type { WorkbenchAgentDefinitionV1 } from './agent-assembly-model.ts'
import type { AgentCapabilityApprovalV2 } from './agent-assembly-model.ts'
import type { AgentKitSkillV1, AgentKitToolV1 } from './agent-kit-contract.ts'
import { agentKitSkillName, agentKitToolName, type HostAgentKit } from './host-agent-kit.ts'
import { openWorkbenchMcp } from './host-workbench-mcp.ts'
import type { AgentKitCallContextV1 } from './agent-kit-contract.ts'

/** Built-in tools use the AgentKit contract, but are scoped to their owning native session. */
export function mountScopedAgentKitTools(agent: Agent, tools: readonly AgentKitToolV1[],
  context: (signal: AbortSignal) => AgentKitCallContextV1): () => void {
  const disposers: (() => void)[] = []
  const dispose = () => { for (const off of disposers.splice(0).reverse()) off() }
  try {
    for (const tool of tools) {
      disposers.push(agent.ctx.tools.register({
        name: agentKitToolName(tool.id), description: tool.description, parameters: tool.input,
        output: { schema: {}, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value ?? null) }] },
        execute: async (args, execution) => {
          if (execution.agent !== agent) throw new Error('Bay Agent tool session mismatch')
          return { result: await tool.execute(args, context(execution.signal)) }
        },
      }))
    }
  } catch (error) {
    dispose()
    throw error
  }
  return dispose
}

export interface AgentKitBinding { readonly workbenchId: string; readonly definition: WorkbenchAgentDefinitionV1; readonly approvedCapabilities: readonly AgentCapabilityApprovalV2[] }

type BinderContext = {
  on(event: 'agent/created', listener: (payload: { agent: Agent }) => void): () => void
  on(event: 'agent/disposed', listener: (payload: { agent: Agent }) => void): () => void
  on(event: 'agent-preset/selected', listener: (sessionId: string, agentPreset: string) => void): () => void
}

interface AgentKitBinderOptions {
  kit: HostAgentKit
  presets: Pick<AgentPresetRegistry, 'composedPreset'>
  binding(presetId: string): AgentKitBinding | undefined
  workbenchTitle?(workbenchId: string): string | undefined
  ownsSession(workbenchId: string, sessionId: string): boolean
  authorizeInvocation(workbenchId: string, sessionId: string): boolean
  subscribe?(listener: () => void): () => void
  subscribeDirectory?(listener: () => void): () => void
}

export function installAgentKitBinder(ctx: BinderContext, options: AgentKitBinderOptions): () => void {
  const liveAgents = new Map<string, Agent>()
  const selectedPresets = new Map<string, string | undefined>()
  const mounted = new Map<string, {
    presetId: string; title: string; agent: Agent; dispose: () => void
    tools: readonly AgentKitToolV1[]; skills: readonly AgentKitSkillV1[]
  }>()
  const unbind = (agentId: string) => { const row = mounted.get(agentId); mounted.delete(agentId); row?.dispose() }
  const bind = (agent: Agent, presetId: string | undefined) => {
    const binding = presetId === undefined ? undefined : options.binding(presetId)
    if (presetId === undefined || !binding || !options.ownsSession(binding.workbenchId, agent.id)) {
      unbind(agent.id)
      return
    }
    const title = options.workbenchTitle?.(binding.workbenchId) ?? binding.workbenchId
    const { tools, skills } = selectedCapabilities(binding, options.kit)
    const previous = mounted.get(agent.id)
    if (previous?.presetId === presetId && previous.title === title && previous.agent === agent &&
      sameEntries(previous.tools, tools) && sameEntries(previous.skills, skills)) return
    unbind(agent.id)
    mounted.set(agent.id, { presetId, title, agent, tools, skills, dispose: mount(agent, presetId, title, binding, options, tools, skills) })
  }
  const refresh = () => {
    for (const agent of liveAgents.values()) bind(agent, selectedPresets.get(agent.id))
  }
  const offs = [
    ctx.on('agent/created', ({ agent }) => {
      liveAgents.set(agent.id, agent)
      const presetId = selectedPresets.get(agent.id) ?? options.presets.composedPreset(agent.ctx)
      selectedPresets.set(agent.id, presetId)
      bind(agent, presetId)
    }),
    ctx.on('agent/disposed', ({ agent }) => {
      liveAgents.delete(agent.id)
      selectedPresets.delete(agent.id)
      unbind(agent.id)
    }),
    ctx.on('agent-preset/selected', (sessionId, agentPreset) => {
      selectedPresets.set(sessionId, agentPreset)
      const agent = liveAgents.get(sessionId)
      if (agent) bind(agent, agentPreset)
    }),
    options.kit.subscribe(refresh),
    ...(options.subscribe === undefined ? [] : [options.subscribe(refresh)]),
    ...(options.subscribeDirectory === undefined ? [] : [options.subscribeDirectory(refresh)]),
  ]
  return () => {
    for (const off of offs) off()
    for (const id of [...mounted.keys()]) unbind(id)
    liveAgents.clear()
    selectedPresets.clear()
  }
}

function sameEntries<T>(previous: readonly T[], next: readonly T[]): boolean {
  return previous.length === next.length && next.every((item, index) => item === previous[index])
}

function selectedCapabilities(binding: AgentKitBinding, kit: HostAgentKit) {
  const { definition } = binding
  const skillIds = new Set(definition.skills)
  const tools = binding.approvedCapabilities.flatMap(approval => {
    if (approval.kind !== 'tool' || skillIds.has(approval.id)) return []
    const tool = kit.tool(approval.id)
    return tool?.version === approval.version ? [tool] : []
  })
  const skills = definition.blocks.includes('skill') ? binding.approvedCapabilities.flatMap(approval => {
    if (approval.kind !== 'skill' || !skillIds.has(approval.id)) return []
    const skill = kit.skill(approval.id)
    return skill?.version === approval.version ? [skill] : []
  }) : []
  return { tools, skills }
}

function mount(agent: Agent, presetId: string, title: string, binding: AgentKitBinding, options: AgentKitBinderOptions,
  tools: readonly AgentKitToolV1[], skills: readonly AgentKitSkillV1[]): () => void {
  const { definition, workbenchId } = binding
  if (tools.length === 0 && skills.length === 0) return () => {}

  const mcp = openWorkbenchMcp({
    workbenchId, title, agentId: definition.agentId, revision: definition.revision, sessionId: agent.id, tools, skills,
    authorized: () => options.authorizeInvocation(workbenchId, agent.id),
    approved: (capability, kind) => {
      const current = options.binding(presetId)
      return current?.workbenchId === workbenchId && current.definition.revision === definition.revision &&
        (kind === 'tool' ? options.kit.tool(capability.id) : options.kit.skill(capability.id)) === capability &&
        current.approvedCapabilities.some(approval => approval.id === capability.id && approval.kind === kind && approval.version === capability.version)
    },
  })
  const disposers: (() => void)[] = []
  const dispose = () => {
    mcp.dispose()
    for (const remove of disposers.reverse()) remove()
  }
  try {
    for (const tool of tools) {
      const name = agentKitToolName(tool.id)
      const adapter = createMcpToolDefinition(agent.ctx, {
        name, rawName: name, description: tool.description, inputSchema: tool.input,
        call: async (args, execution) => {
          if (execution.agent && execution.agent.id !== agent.id) throw new Error('当前会话无权调用工作台能力。')
          execution.signal.throwIfAborted()
          return mcp.invoke(tool, args, execution.signal)
        },
      })
      disposers.push(agent.ctx.tools.register({
        name: adapter.name,
        description: adapter.description,
        parameters: adapter.parameters,
        output: { schema: {}, render: (_args, value) => [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }] },
        execute: async (args, execution) => {
          const result = await adapter.execute(args, execution) as { structuredContent?: { value?: unknown } }
          return result.structuredContent?.value
        },
      }))
    }
    for (const skill of skills) {
      disposers.push(agent.ctx.skills.register({
        name: agentKitSkillName(skill.id),
        description: skill.description,
        ...(skill.whenToUse === undefined ? {} : { whenToUse: skill.whenToUse }),
        content: skill.content,
        source: 'runtime',
        invocation: { modelInvocable: true, userInvocable: false },
      }))
    }
  } catch (error) {
    dispose()
    throw error
  }
  return dispose
}
