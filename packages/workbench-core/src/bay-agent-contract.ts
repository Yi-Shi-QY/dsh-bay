/** Owner-only host namespace; runtime state is not a portable package field. */
export const BAY_AGENT_ROUTE = '/api/workbench/bay-agent'
/** Host-owned, non-session one-shot background draft endpoint. */
export const BAY_AGENT_DRAFT_ROUTE = '/api/workbench/bay-agent/draft'

export function bayAgentToolRoute(workbenchId: string, action: 'inventory' | 'invoke'): string {
  return `${BAY_AGENT_ROUTE}/${encodeURIComponent(workbenchId)}/tools/${action}`
}

export function isBayAgentToolRoute(pathname: string): boolean {
  return /^\/api\/workbench\/bay-agent\/[^/]+\/tools\/(?:inventory|invoke)$/u.test(pathname)
}
