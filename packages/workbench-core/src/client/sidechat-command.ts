import type { Context } from '@deepseek-ai/cordis'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { getWorkbenchClientSessions } from './session-service.ts'

export interface WorkbenchSidechatOrigin {
  readonly allowed: boolean
  isCurrent(): boolean
  open(address: string): void
}

export interface WorkbenchSidebarCommandPick {
  readonly token: '/side'
  readonly span: object
  dismiss(): void
}

type CommandKeyboard = {
  snapshot?: { draft: string; phase: string }
  attachmentIds?: readonly unknown[]
  consumeToken?: (guard: { kind: 'bare-token'; token: string } | { kind: 'span'; span: object }) => boolean
  notify?: (level: 'info' | 'error', text: string) => void
}

function commandMatches(shell: CommandKeyboard, token: WorkbenchSidebarCommandPick['token'], pick?: WorkbenchSidebarCommandPick): boolean {
  return shell.snapshot?.phase === 'plain' && (pick === undefined ? shell.snapshot.draft.trim() === token : pick.token === token)
}

function consumeCommand(shell: CommandKeyboard, token: WorkbenchSidebarCommandPick['token'], pick?: WorkbenchSidebarCommandPick): boolean {
  if (shell.consumeToken?.(pick ? { kind: 'span', span: pick.span } : { kind: 'bare-token', token }) !== true) return false
  pick?.dismiss()
  return true
}

export function submitWorkbenchSidechat(
  ctx: Context,
  sessionId: SessionId | undefined,
  keyboard: object,
  getOrigin: () => WorkbenchSidechatOrigin | undefined,
  pick?: WorkbenchSidebarCommandPick,
): boolean {
  const shell = keyboard as CommandKeyboard
  if (!commandMatches(shell, '/side', pick)) return false
  const definition = ctx.sidebarRightTabs?.get('sidechat')
  if (definition === undefined) return false
  const origin = getOrigin()
  if (!origin?.allowed || !origin.isCurrent() || sessionId === undefined) return true
  if (!consumeCommand(shell, '/side', pick)) return true
  const sessions = getWorkbenchClientSessions(ctx)
  if (sessions.list.getSnapshot().byId[sessionId]?.origin === 'subagent') {
    ctx.logger.warn('Cannot start a side conversation from a subagent')
    return true
  }
  let childId: SessionId | undefined
  void (async () => {
    try {
      await sessions.fork({ sessionId, origin: 'side', increaseTitle: true, onCreated: id => { childId = id } })
    } catch (error) {
      ctx.logger.warn('Side conversation creation failed', error)
    }
    if (childId !== undefined && origin.isCurrent() && ctx.sidebarRightTabs.get('sidechat') === definition) {
      origin.open(`dsh-resource://sidechat/session/${encodeURIComponent(childId)}`)
    }
  })()
  return true
}
