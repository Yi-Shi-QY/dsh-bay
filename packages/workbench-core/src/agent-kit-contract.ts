import type { ToolContributionV1 } from './tool-gateway.ts'

/**
 * Host contract for extension tools and skills that assembled agents can use.
 *
 * An extension's Host plugin registers executors with the `workbenchAgentKit`
 * Cordis service. Nothing registered here is visible to any agent by default:
 * Core mounts a tool or skill only into the scope of an agent whose assembled
 * definition selected it.
 */

export const AGENT_KIT_SERVICE = 'workbenchAgentKit'
export const AGENT_KIT_MODULE_PATTERN = /^workbench\.[a-z0-9][a-z0-9.-]*$/u

export type AgentKitToolEffectV1 = 'read' | 'write' | 'external'
export type AgentKitCapabilityKindV1 = 'tool' | 'skill'

/**
 * Semantic capability tags that tools can declare to help agents match tasks to tools.
 * Extensions register tools with these tags; Bay Agent uses them to select the right
 * Agent mode for a given task.
 */
export type AgentKitToolCapabilityTagV1 =
  | 'file-access'        // File read/write, project browsing, code search
  | 'web-search'         // Web search, content fetching, URL scraping
  | 'data-query'         // Database queries, API calls, structured data retrieval
  | 'code-execution'     // Code execution, REPL, sandboxed runtime
  | 'external-service'   // External service integration (Slack, GitHub, CI/CD...)
  | 'user-interaction'   // Requires real-time user interaction (OAuth, approval prompts...)

export interface AgentKitCapabilityV1 {
  readonly id: string
  readonly kind: AgentKitCapabilityKindV1
  readonly version: string
  readonly name?: string
  readonly description: string
  readonly effect?: AgentKitToolEffectV1
  readonly input?: Readonly<Record<string, unknown>>
}

/** Facts about the call, so an executor can scope its work to one workbench. */
export interface AgentKitCallContextV1 {
  readonly workbenchId: string
  readonly agentId: string
  readonly revision: number
  readonly sessionId: string
  readonly guest: boolean
  readonly signal: AbortSignal
}

export interface AgentKitToolV1 {
  /** `<moduleId>.<name>`; must be owned by the contributing module. */
  readonly id: string
  readonly version: string
  readonly name?: string
  readonly description: string
  /** JSON Schema object for the arguments. */
  readonly input: Record<string, unknown>
  /** AgentKit extension capabilities are currently restricted to desktop and browser-owner sessions. */
  readonly effect: AgentKitToolEffectV1
  /**
   * Semantic capability tags help Bay Agent match tasks to tools.
   * Optional for backward compatibility; strongly recommended for new tools.
   */
  readonly capabilities?: readonly AgentKitToolCapabilityTagV1[]
  execute(args: unknown, context: AgentKitCallContextV1): Promise<unknown>
}

export interface AgentKitSkillV1 {
  /** `<moduleId>.<name>`; must be owned by the contributing module. */
  readonly id: string
  readonly version: string
  readonly name?: string
  readonly description: string
  readonly whenToUse?: string
  /** Markdown instruction body. */
  readonly content: string
}

export interface AgentKitCliToolV1 extends Omit<AgentKitToolV1, 'execute'> {
  readonly command: string
  readonly args?: readonly string[]
  readonly cwd: string
  readonly timeoutMs?: number
}

export interface AgentKitContributionV1 {
  readonly moduleId: string
  readonly tools?: readonly AgentKitToolV1[]
  readonly cliTools?: readonly AgentKitCliToolV1[]
  readonly skills?: readonly AgentKitSkillV1[]
}

export interface AgentKitInventoryV1 {
  readonly capabilities: readonly AgentKitCapabilityV1[]
  readonly tools: readonly { readonly id: string; readonly effect: AgentKitToolEffectV1 }[]
  readonly skills: readonly string[]
}

export function agentKitCapabilityContribution(capability: AgentKitCapabilityV1): ToolContributionV1 {
  const separator = capability.id.lastIndexOf('.')
  if (separator < 1) throw new Error('AgentKit capability id is invalid')
  return {
    id: capability.id,
    kind: capability.kind,
    moduleId: capability.id.slice(0, separator),
    version: capability.version,
    display: { name: capability.name ?? capability.id.slice(separator + 1), description: capability.description },
    execution: { providerId: 'workbenchAgentKit', reference: { id: capability.id } },
    ...(capability.effect === undefined ? {} : { effect: capability.effect }),
    ...(capability.input === undefined ? {} : { schema: { input: capability.input } }),
  }
}

export interface WorkbenchAgentKitV1 {
  /** Register one extension's executors. Returns a disposer. */
  register(contribution: AgentKitContributionV1): () => void
  inventory(): AgentKitInventoryV1
}
