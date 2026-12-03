import { createElement, useEffect, useLayoutEffect, useState, type ComponentType } from 'react'
import type { WebTerminalInfo } from '@deepseek-ai/dsh-api-terminal-controller'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { StoredEntry } from '@deepseek-ai/dsh-client-ui-slots'
import type { SidebarRightTabInfo } from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import { forgeSidebarRegistrant, inspectorSidebarId, timelineSidebarId } from './sidebar-compatibility.ts'

interface SidebarActions {
  openTab(kind: string, options?: Record<string, unknown>): void
  openResource(address: string): void
  chatRoot?: (() => HTMLElement | undefined) | undefined
  signal?: AbortSignal | undefined
  terminals?: {
    watch(sessionId: SessionId, listener: (entries: readonly WebTerminalInfo[]) => void): () => void
    isRepresented(sessionId: SessionId, id: WebTerminalInfo['id']): boolean
  } | undefined
}

const emptySelection = { getSnapshot: () => null, subscribe: () => () => {} }

export function usesWorkbenchSidebarOccurrenceStore(entry: StoredEntry): boolean {
  const provider = entry.module ?? entry.registrant
  return provider === timelineSidebarId || provider === forgeSidebarRegistrant && entry.options.key === `${forgeSidebarRegistrant}/changes`
}

type InspectorTarget = { nodeKey?: string; groupPart?: string; groupKey?: string; callId?: string; turn?: number; nodeKind?: string }

export function workbenchInspectorChatRoot(body: HTMLElement | null, workbenchId: string | undefined,
  sessionId: string | undefined, state: unknown): HTMLElement | undefined {
  const source = (state as { inspectorSource?: { areaId?: unknown; instanceId?: unknown; bindingGeneration?: unknown } } | null)?.inspectorSource
  if (!body?.isConnected || workbenchId === undefined || sessionId === undefined || !source
    || typeof source.areaId !== 'string' || typeof source.instanceId !== 'string' || !Number.isInteger(source.bindingGeneration)) return undefined
  const chatRoots = [...body.ownerDocument.querySelectorAll<HTMLElement>('[data-workbench-native-conversation="chat"]')].filter(element => {
    const region = element.closest<HTMLElement>('[data-workbench-group]')
    return region?.dataset.workbenchGroupOwner === workbenchId && region.dataset.workbenchGroup === source.areaId
      && element.dataset.workbenchSessionId === sessionId && element.dataset.workbenchConversationInstance === source.instanceId
      && element.dataset.workbenchConversationBinding === String(source.bindingGeneration) && element.getClientRects().length > 0
  })
  return chatRoots.length === 1 ? chatRoots[0]?.querySelector<HTMLElement>('[data-chat-flow]') ?? undefined : undefined
}

function pickWorkbenchChatNode(getRoot: () => HTMLElement | undefined, signal: AbortSignal | undefined,
  button: HTMLElement, picked: (target: InspectorTarget) => boolean, cancelled: () => void): (() => void) | undefined {
  const root = getRoot()
  if (root === undefined || signal?.aborted) return undefined
  const lifetime = new AbortController()
  const dispose = () => { lifetime.abort(); observer.disconnect(); signal?.removeEventListener('abort', dispose) }
  const cancel = () => { dispose(); cancelled() }
  const observer = new MutationObserver(() => {
    if (!button.isConnected || getRoot() !== root) cancel()
  })
  observer.observe(button.ownerDocument.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden', 'inert'] })
  signal?.addEventListener('abort', dispose, { once: true })
  root.addEventListener('click', event => {
    if (getRoot() !== root || !button.isConnected) { cancel(); return }
    const element = event.target
    if (!(element instanceof Element)) return
    const find = (selector: string) => {
      const match = element.closest<HTMLElement>(selector)
      return match && root.contains(match) ? match.dataset : undefined
    }
    const node = find('[data-chat-node-key]')
    const groupKey = find('[data-chat-group-key]')?.chatGroupKey
    const callId = find('[data-chat-call-id]')?.chatCallId
    const rawTurn = find('[data-chat-turn]')?.chatTurn
    const turn = rawTurn && /^\d+$/u.test(rawTurn) ? Number(rawTurn) : undefined
    if (!node && !groupKey && !callId && turn === undefined) return
    event.preventDefault()
    event.stopImmediatePropagation()
    const target: InspectorTarget = {
      ...(node?.chatNodeKey === undefined ? {} : { nodeKey: node.chatNodeKey }),
      ...(node?.chatGroupPart === undefined ? {} : { groupPart: node.chatGroupPart }),
      ...(node?.chatFlowKind === undefined ? {} : { nodeKind: node.chatFlowKind }),
      ...(groupKey === undefined ? {} : { groupKey }),
      ...(callId === undefined ? {} : { callId }),
      ...(turn === undefined ? {} : { turn }),
    }
    if (picked(target)) dispose()
  }, { capture: true, signal: lifetime.signal })
  button.ownerDocument.addEventListener('keydown', event => {
    if (event.key === 'Escape') { event.preventDefault(); cancel() }
  }, { signal: lifetime.signal })
  return dispose
}

export function adaptWorkbenchExperimentalSidebarEntry(
  entry: StoredEntry,
  slot: string,
  owner: SidebarActions,
): StoredEntry {
  const inject = entry.inject
  if (inject === undefined) return entry
  const provider = entry.module ?? entry.registrant
  const identity = entry.options.key ?? entry.options.id

  if (provider === '@deepseek-ai/dsh-client-ui-sidebar-terminal'
    && slot === 'conversation.session.header.actions' && identity === 'agent-terminals') {
    const terminals = owner.terminals
    function ScopedAgentTerminals({ sessionId, t }: { sessionId: SessionId; t(key: string): string }) {
      const [roster, setRoster] = useState<{ sessionId: SessionId; items: readonly WebTerminalInfo[] }>()
      useEffect(() => terminals?.watch(sessionId, items => setRoster({ sessionId, items })), [sessionId])
      if (roster?.sessionId !== sessionId || terminals === undefined) return null
      return roster.items.filter(item => item.origin === 'agent' && item.state === 'running').map(item =>
        <button key={item.id} type="button" title={item.title} onClick={() => {
          if (!terminals.isRepresented(sessionId, item.id)) owner.openTab('terminal', { params: { terminalId: item.id } })
        }}>{t('title')} · {item.title}</button>)
    }
    return { ...entry, component: ScopedAgentTerminals, inject: () => ({}) }
  }

  if (provider === inspectorSidebarId && slot === 'sidebar.right.pane.tab' && identity === inspectorSidebarId) {
    const chatRoot = owner.chatRoot ?? (() => undefined)
    return { ...entry, inject: (...args) => ({
      ...inject(...args), chatRoot,
      pickChat: (button: HTMLElement, picked: (target: InspectorTarget) => boolean, cancelled: () => void) =>
        pickWorkbenchChatNode(chatRoot, owner.signal, button, picked, cancelled),
    }) }
  }

  if (provider === timelineSidebarId && slot === 'conversation.input.dock' && identity === 'timeline') {
    const Dock = entry.component as ComponentType<Record<string, unknown>>
    function ScopedTimelineDock(props: Record<string, unknown> & {
      useProjection(key: 'timeline'): { activeTreeId?: string } | undefined
    }) {
      const tree = props.useProjection('timeline')?.activeTreeId
      return createElement(Dock, { ...props, toggleSidebar: () => {
        owner.openTab('timeline', tree === undefined ? undefined : { params: { tree } })
      } })
    }
    return { ...entry, component: ScopedTimelineDock }
  }
  if (provider === timelineSidebarId && slot === 'tool.call.toolview' && identity === 'timeline_tasks') {
    return { ...entry, inject: (...args) => ({
      ...inject(...args),
      openTask: (tree: string, task?: string) => owner.openTab('timeline', { params: { tree, ...(task === undefined ? {} : { task }) } }),
    }) }
  }
  if (provider === timelineSidebarId && slot === 'sidebar.right.pane.tab' && identity === timelineSidebarId) {
    const Panel = entry.component as ComponentType<Record<string, unknown>>
    function ScopedTimeline(props: Record<string, unknown> & {
      useTabInfo(): SidebarRightTabInfo
      actions: { open(tree: string, task?: string): void }
    }) {
      const { navigation } = props.useTabInfo().tab
      const selection = navigation.params as { tree?: unknown; task?: unknown } | undefined
      useLayoutEffect(() => {
        if (typeof selection?.tree === 'string') props.actions.open(selection.tree, typeof selection.task === 'string' ? selection.task : undefined)
      }, [navigation.revision, props.actions, selection?.tree, selection?.task])
      return createElement(Panel, props)
    }
    return { ...entry, component: ScopedTimeline, inject: (...args) => {
      const face = inject(...args)
      return { ...face, hooks: { ...(face.hooks as object), selection: emptySelection }, consumeSelection: () => {} }
    } }
  }
  if (provider !== forgeSidebarRegistrant) return entry
  const sessionIdFrom = (args: readonly unknown[]) => typeof args[0] === 'string' ? encodeURIComponent(args[0]) : undefined
  if (slot === 'conversation.session.panel.environment.row' && identity === 'forge.local') {
    return { ...entry, inject: (...args) => ({
      ...inject(...args),
      viewLocalChanges: () => {
        const sessionId = sessionIdFrom(args)
        if (sessionId !== undefined) owner.openResource(`dsh-resource://forge-changes/${sessionId}/local`)
      },
    }) }
  }
  if (slot === 'conversation.session.panel.section' && identity === 'change-requests') {
    return { ...entry, inject: (...args) => ({
      ...inject(...args),
      viewChanges: (change: { url: string }) => {
        const sessionId = sessionIdFrom(args)
        if (sessionId !== undefined) owner.openResource(`dsh-resource://forge-changes/${sessionId}/change/${encodeURIComponent(change.url)}`)
      },
    }) }
  }
  return entry
}
