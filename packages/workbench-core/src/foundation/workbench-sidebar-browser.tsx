import { useWorkbenchLocale, type WorkbenchTranslate } from './workbench-locale.ts'
import { useEffect, useMemo, useRef, useSyncExternalStore, type ReactNode } from 'react'
import type { ContextMenuButtonProps, ContextMenus } from '@deepseek-ai/dsh-client-ui-context-menu/client'
import type { HostObservable } from '@deepseek-ai/dsh-client-ui-slots'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import { IconEllipsisOutlineRegular, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives'
import type { SessionStatusSnapshot } from '@deepseek-ai/dsh-client-ui-session-status/client'
import { type SessionListState as ProjectedSessionListState, projectWorkbenchSidebarSessions } from './workbench-sidebar-session-list.ts'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { SessionListState, SessionSearchResultItem } from '@deepseek-ai/dsh-api-session-controller/client'
import type { WorkspaceId, WorkspaceSnapshot as WorkspaceListState, WorkspaceView } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { ContextMenuTarget } from '@deepseek-ai/dsh-client-ui-context-menu/client'
import type { WorkspaceShortcutState } from './workbench-sidebar/generated/upstream/ui-workspace/shortcuts.ts'
import type { UseSectionScroller } from './workbench-sidebar/generated/upstream/ui-sidebar/contract/slots.ts'
import { WorkspaceBrowser } from './workbench-sidebar/generated/upstream/ui-workspace/WorkspaceBrowser.tsx'
import { createWorkspaceViewStore } from './workbench-sidebar/generated/upstream/ui-workspace/stores.ts'
import { createWorkspaceShortcutControls } from './workbench-sidebar/generated/upstream/ui-workspace/shortcuts.ts'
import { en as workspaceEn, zh as workspaceZh } from './workbench-sidebar/generated/upstream/ui-workspace/locales.ts'
import type { DirectoryFlowOwnerProps, WorkspaceBrowserProps } from './workbench-sidebar/generated/upstream/ui-workspace/contract/slots.ts'
/** Structural routing face supplied by Core.  Shell deliberately does not
 * import Workbench's repository/session-placement implementation. */
export interface WorkbenchShellSidebarRoutingV1 {
  getSnapshot(): { focusedAreaId?: string; focusedSessionId?: string }
  subscribe(listener: () => void): () => void
  startSession(input: { workspaceId?: string; areaId: string; agentPreset?: string }): Promise<unknown>
  bindExistingSession(input: { sessionId: string; areaId: string; strategy: 'replace-focused-area' }): Promise<unknown>
}

export interface WorkbenchSidebarHostActionsV1 {
  sessionStatus: HostObservable<SessionStatusSnapshot>
  searchSessions(query: string, signal: AbortSignal): Promise<{ items: readonly SessionSearchResultItem[]; hasMore: boolean }>
  searchResultLimit: number
  renameSession(sessionId: SessionId, title: string): Promise<void>
  forkSession(sessionId: SessionId): Promise<SessionId>
  renameWorkspace(workspaceId: WorkspaceId, title: string): Promise<void>
  deleteWorkspace(workspaceId: WorkspaceId): Promise<void>
  insertWorkspaceBefore(workspaceId: WorkspaceId, beforeWorkspaceId?: WorkspaceId): Promise<void>
  archiveSession(sessionId: SessionId): Promise<void>
  insertSessionBefore(workspaceId: WorkspaceId, sessionId: SessionId, beforeSessionId?: SessionId): Promise<void>
  createWorkspace(input: { path: string }): Promise<WorkspaceView>
  unarchiveSession(sessionId: SessionId): Promise<void>
  pickDirectory?: () => Promise<string | null>
  hostHome?: string
}

export interface WorkbenchSidebarBrowserProps {
  wide: boolean
  expandSidebar: () => void
  useSessions: <T>(selector: (state: SessionListState) => T) => T
  useWorkspaces: <T>(selector: (state: WorkspaceListState) => T) => T
  routing: WorkbenchShellSidebarRoutingV1
  hostActions: WorkbenchSidebarHostActionsV1
  contextMenus?: ContextMenus
  useSessionStatus: PropsRuntime<'shell.overlay'>['useSessionStatus']
  useSessionRetainInfo: PropsRuntime<'shell.overlay'>['useSessionRetainInfo']
  useSessionAccess: PropsRuntime<'shell.overlay'>['useSessionAccess']
  useWorkspaceAccess: PropsRuntime<'shell.overlay'>['useWorkspaceAccess']
  usePanelInfo: PropsRuntime<'shell.overlay'>['usePanelInfo']
  useRemoteAccess: PropsRuntime<'shell.overlay'>['useRemoteAccess']
  useContextMenu: PropsRuntime<'shell.overlay'>['useContextMenu']
  useResource: PropsRuntime<'shell.overlay'>['useResource']
  useSectionScroller: UseSectionScroller
}

const EMPTY_CONTEXT_MENU: HostObservable<ContextMenuTarget | null> = {
  getSnapshot: () => null,
  subscribe: () => () => {},
}

const EMPTY_WORKSPACE_SHORTCUTS: WorkspaceShortcutState = {
  searchRequest: 0,
  addRequested: false,
  directoryBusy: false,
  renameTarget: null,
}

function workspaceTranslate(t: WorkbenchTranslate, labels: Readonly<Record<string, string>>, key: string, vars?: Record<string, string | number>): string {
  const value = key === 'workspace.defaultName' ? t('sidebar.defaultWorkspace')
    : key === 'copy' ? t('sidebar.copy')
    : key === 'search' ? t('sidebar.search')
    : key === 'close' ? t('action.close')
    : key === 'cancel' ? t('action.cancel')
    : labels[key] ?? key
  if (vars === undefined) return value
  return value.replace(/\{(\w+)\}/g, (_match, name: string) => String(vars[name] ?? `{${name}}`))
}

function DirectoryFlowDriver({ owner, pickDirectory }: {
  owner: DirectoryFlowOwnerProps
  pickDirectory: () => Promise<string | null>
}): ReactNode {
  useEffect(() => {
    if (!owner.open || owner.busy) return
    let live = true
    void pickDirectory().then(path => {
      if (!live) return
      if (path === null) owner.onCancel()
      else owner.onPicked(path)
    }, reason => {
      if (live) owner.onError(reason instanceof Error ? reason.message : String(reason))
    })
    return () => { live = false }
  }, [owner, pickDirectory])
  return null
}

function WorkbenchContextMenuButton({
  contextMenus, target, label, className,
}: {
  contextMenus: ContextMenus
  target: ContextMenuTarget
  label: string
  className?: string | undefined
}): ReactNode {
  const registeredKinds = useSyncExternalStore(
    contextMenus.registeredKinds.subscribe,
    contextMenus.registeredKinds.getSnapshot,
    contextMenus.registeredKinds.getSnapshot,
  )
  const activeTarget = useSyncExternalStore(
    contextMenus.active.subscribe,
    contextMenus.active.getSnapshot,
    contextMenus.active.getSnapshot,
  )
  if (!registeredKinds.includes(target.kind)) return null
  const expanded = activeTarget !== null && activeTarget.kind === target.kind
    && JSON.stringify(activeTarget.value) === JSON.stringify(target.value)
  return <Tooltip label={label} side="bottom" align="end" portal>
    <button
      type="button"
      className={className}
      data-context-menu-trigger=""
      aria-label={label}
      aria-haspopup="menu"
      aria-expanded={expanded}
      onPointerDown={event => { event.stopPropagation() }}
      onClick={event => {
        event.stopPropagation()
        event.currentTarget.focus({ preventScroll: true })
        const rect = event.currentTarget.getBoundingClientRect()
        contextMenus.open(target, { x: rect.left, y: rect.bottom })
      }}
    ><IconEllipsisOutlineRegular /></button>
  </Tooltip>
}

/**
 * Exact upstream WorkspaceBrowser with only its navigation callbacks adapted
 * to explicit Workbench Area placement. Search, grouping, drag ordering,
 * menus, dialogs and keyboard behavior remain in the locked upstream copy.
 */
export function WorkbenchSidebarBrowser({
  wide, expandSidebar, useSessions, useWorkspaces, routing, hostActions, contextMenus,
  useSessionStatus, useSessionRetainInfo, useSessionAccess, useWorkspaceAccess, usePanelInfo, useRemoteAccess, useContextMenu, useResource,
  useSectionScroller,
}: WorkbenchSidebarBrowserProps): ReactNode {
  const { t, language } = useWorkbenchLocale()
  const labels = language === undefined || language === 'zh' ? workspaceZh : workspaceEn
  const translate = useMemo(() => workspaceTranslate.bind(undefined, t, labels), [t, labels])
  const routeSnapshot = useSyncExternalStore(routing.subscribe, routing.getSnapshot, routing.getSnapshot)
  const storeRef = useRef<ReturnType<ReturnType<typeof createWorkspaceViewStore>['create']>>(undefined)
  if (storeRef.current === undefined) storeRef.current = createWorkspaceViewStore().create('workbench-mode')
  const store = storeRef.current
  // Publish one cached view snapshot to the tree. Apply selectors in render
  // so an allocating selector cannot turn a store notification into a loop.
  const view = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
  const useStore = <T,>(selector: (state: typeof view) => T): T => selector(view)
  // The upstream browser may read `current` for row emphasis and expansion.
  // Project the focused Workbench binding instead of DSH's global current.
  const officialList = useSessions(state => state)
  const pending = useSyncExternalStore(hostActions.sessionStatus.subscribe, hostActions.sessionStatus.getSnapshot)
  const areaList = useMemo(() => projectWorkbenchSidebarSessions(
    officialList, routeSnapshot.focusedSessionId as SessionId | undefined, pending,
  ), [officialList, routeSnapshot.focusedSessionId, pending])
  const useAreaSessions = <T,>(selector: (state: ProjectedSessionListState) => T): T => selector(areaList)
  const shortcutStateRef = useRef<ReturnType<typeof createWorkspaceShortcutControls>['state']>(undefined)
  if (shortcutStateRef.current === undefined) shortcutStateRef.current = createWorkspaceShortcutControls().state
  const shortcutState = shortcutStateRef.current
  const shortcutSnapshot = useSyncExternalStore(
    shortcutState.subscribe,
    shortcutState.getSnapshot,
    shortcutState.getSnapshot,
  )
  const contextMenuTarget = useSyncExternalStore(
    contextMenus?.active.subscribe ?? EMPTY_CONTEXT_MENU.subscribe,
    contextMenus?.active.getSnapshot ?? EMPTY_CONTEXT_MENU.getSnapshot,
    contextMenus?.active.getSnapshot ?? EMPTY_CONTEXT_MENU.getSnapshot,
  )
  const useContextMenuTarget = <T,>(selector: (target: ContextMenuTarget | null) => T): T => selector(contextMenuTarget)
  const useWorkspaceShortcuts = <T,>(selector: (state: WorkspaceShortcutState) => T): T => selector(
    shortcutSnapshot,
  )
  const areaId = routeSnapshot.focusedAreaId
  const bind = (sessionId: SessionId): void => {
    if (areaId === undefined) return
    void routing.bindExistingSession({ sessionId, areaId, strategy: 'replace-focused-area' })
  }
  const start = (workspaceId?: WorkspaceId): void => {
    if (areaId === undefined) return
    void routing.startSession({ ...(workspaceId === undefined ? {} : { workspaceId: String(workspaceId) }), areaId })
  }
  const fork = (sessionId: SessionId): void => {
    if (areaId === undefined) return
    void hostActions.forkSession(sessionId).then(childId => routing.bindExistingSession({
      sessionId: childId, areaId, strategy: 'replace-focused-area',
    }))
  }
  const requestSearch = (): void => {
    const state = shortcutState?.getSnapshot() ?? EMPTY_WORKSPACE_SHORTCUTS
    shortcutState?.set({ ...state, searchRequest: state.searchRequest + 1 })
  }
  const requestAddWorkspace = (): void => {
    const state = shortcutState?.getSnapshot() ?? EMPTY_WORKSPACE_SHORTCUTS
    if (!state.directoryBusy) shortcutState?.set({ ...state, addRequested: true })
  }
  const closeAddWorkspace = (): void => {
    const state = shortcutState?.getSnapshot() ?? EMPTY_WORKSPACE_SHORTCUTS
    shortcutState?.set({ ...state, addRequested: false })
  }
  const setDirectoryBusy = (busy: boolean): void => {
    const state = shortcutState?.getSnapshot() ?? EMPTY_WORKSPACE_SHORTCUTS
    if (state.directoryBusy === busy) return
    shortcutState?.set({ ...state, directoryBusy: busy })
  }
  const openSessionMenu = (sessionId: SessionId, displayTitle: string, point: { x: number; y: number }): void => {
    contextMenus?.open({ kind: 'session', value: { sessionId, displayTitle } }, point)
  }
  const openWorkspaceMenu = (workspaceId: WorkspaceId, path: string, displayTitle: string, point: { x: number; y: number }): void => {
    contextMenus?.open({ kind: 'workspace', value: { workspaceId, path, displayTitle } }, point)
  }
  const useDirectoryFlow = <T,>(selector: (available: boolean) => T): T => selector(hostActions.pickDirectory !== undefined)
  const useHostDescription = <T,>(selector: (description: { home?: string } | undefined) => T): T => selector(
    hostActions.hostHome === undefined ? {} : { home: hostActions.hostHome },
  )
  const renderSlot = (name: string, owner: object, options?: { fallback?: ReactNode }): ReactNode => {
    if (name === 'sidebar.workspaces.directoryFlow' && hostActions.pickDirectory !== undefined) {
      return <DirectoryFlowDriver owner={owner as DirectoryFlowOwnerProps} pickDirectory={hostActions.pickDirectory} />
    }
    return options?.fallback ?? null
  }
  const renderFactorySlot: WorkspaceBrowserProps['renderFactorySlot'] = (name, props) => {
    if (name !== 'contextMenu.button' || contextMenus === undefined) return null
    const button = props as ContextMenuButtonProps & { className?: string }
    return <WorkbenchContextMenuButton
      contextMenus={contextMenus}
      target={button.target}
      label={button.label}
      className={button.className}
    />
  }
  const browserProps = {
    wide,
    expandSidebar,
    useSessions: useAreaSessions,
    useWorkspaces,
    useStore,
    actions: store.actions,
    startSession: start,
    open: bind,
    searchSessions: hostActions.searchSessions,
    searchResultLimit: hostActions.searchResultLimit,
    renameSession: hostActions.renameSession,
    forkSession: fork,
    renameWorkspace: hostActions.renameWorkspace,
    deleteWorkspace: hostActions.deleteWorkspace,
    insertWorkspaceBefore: hostActions.insertWorkspaceBefore,
    archiveSession: hostActions.archiveSession,
    insertSessionBefore: hostActions.insertSessionBefore,
    createWorkspace: hostActions.createWorkspace,
    useDirectoryFlow,
    useHostDescription,
    usePanelInfo,
    useSessionStatus,
    useRemoteAccess,
    useSessionAccess,
    useWorkspaceAccess,
    useHostInfo: useHostDescription,
    useShortcuts: <T,>(selector: (state: readonly never[]) => T): T => selector([]),
    useWorkspaceShortcuts,
    requestSearch,
    requestAddWorkspace,
    closeAddWorkspace,
    setDirectoryBusy,
    requestSessionRename: () => {},
    notifyArchivedNotOpenable: () => {},
    useWorkspaceActionRequest: <T,>(selector: (state: null) => T): T => selector(null),
    settleWorkspaceAction: () => {},
    unarchiveSession: hostActions.unarchiveSession,
    openSessionMenu,
    openWorkspaceMenu,
    useContextMenuTarget,
    useContextMenu,
    useResource,
    useSectionScroller,
    renderFactorySlot,
    renderSlot,
    t: translate,
  } as unknown as WorkspaceBrowserProps
  return <WorkspaceBrowser {...browserProps} />
}
