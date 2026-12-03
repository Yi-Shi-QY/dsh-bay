import { createElement, useEffect, useState, type ReactNode } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { IconProps } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { resolveWorkbenchEditorPresentation, type WorkbenchEditorCatalog, type WorkbenchEditorCatalogRow } from '../foundation/catalog.ts'
import { WorkbenchEditorIcon } from '../foundation/WorkbenchEditorIcon.tsx'
import type { JsonValue } from '../foundation/model.ts'
import type { WorkbenchEditorDeclarationV1 } from '../module-contract.ts'
import type { WorkbenchEditorOwnerProps } from './editor-slots.ts'
import { createWorkbenchNativeAreaSlotRenderer } from './native-area-slot-renderer.tsx'
import { getWorkbenchSidebarProjection, workbenchSidebarPrefix } from './sidebar-compatibility.ts'

export function registerWorkbenchSidebarPage(
  ctx: Context,
  declaration: WorkbenchEditorDeclarationV1,
  Editor: (owner: WorkbenchEditorOwnerProps) => ReactNode,
  row?: WorkbenchEditorCatalogRow,
): () => void {
  const registry = ctx.sidebarRightTabs
  if (registry === undefined || declaration.requiredBinding === 'workspace') return () => {}
  const id = `${workbenchSidebarPrefix}${declaration.editorId}`
  const requiresSession = declaration.requiredBinding === 'session'
  const patterns = row?.resourceOnly
    ? [...new Set(declaration.conversationResources?.filter(resource => resource.defaultPlacement !== 'disabled')
      .flatMap(resource => resource.resourcePatterns))]
    : []
  const title = row?.label ?? declaration.label
  const { icon, iconSvg, nativeIcon } = resolveWorkbenchEditorPresentation(row ?? { id: declaration.editorId, scope: declaration.scope, label: title })
  const Icon = ({ size = 16 }: IconProps) => <WorkbenchEditorIcon name={icon} iconSvg={iconSvg} nativeIcon={nativeIcon} size={size} />
  const Title = ({ useTabInfo }: PropsRuntime<'sidebar.right.pane.tab.title'>) => <><Icon />{useTabInfo().tab.title}</>
  function SidebarEditor({ sessionId, useTabInfo }: PropsRuntime<'sidebar.right.pane.tab'>): ReactNode {
    const { panel, tab } = useTabInfo()
    if (requiresSession && sessionId === undefined) return null
    return <EditorInstance key={tab.id + ':' + (requiresSession ? sessionId : '')} tab={tab} panelId={String(panel.id)}
      sessionId={requiresSession ? sessionId : undefined} />
  }
  function EditorInstance({ tab, panelId, sessionId }: {
    tab: ReturnType<PropsRuntime<'sidebar.right.pane.tab'>['useTabInfo']>['tab']
    panelId: string
    sessionId: string | undefined
  }): ReactNode {
    const [localState, setState] = useState<{ navigation: typeof tab.navigation; value: JsonValue }>()
    const state = localState?.navigation === tab.navigation ? localState.value : {
      ...(row?.resourceOnly ? { nativeContentId: tab.navigation.address } : {}),
      ...(tab.navigation.params === undefined ? {} : { nativeParams: tab.navigation.params as JsonValue }),
    }
    return createElement(Editor, {
      instanceId: id + ':' + String(tab.id),
      editorId: declaration.editorId,
      areaId: panelId,
      areaClaim: String(tab.id),
      ...(sessionId === undefined ? {} : { sessionId }),
      state,
      declaration,
      lifecycle: { visibility: tab.visible ? 'visible' : 'background', focused: tab.visible },
      setState: next => { if (!tab.signal.aborted) setState({ navigation: tab.navigation, value: next }) },
      openNativeTab: (kind, options) => {
        if (tab.signal.aborted) return false
        const editorId = options?.editorId
        const projected = typeof editorId === 'string' ? registry.get(workbenchSidebarPrefix + editorId) : undefined
        const targetKind = projected?.kind ?? kind
        if (registry.get(targetKind) === undefined) return false
        tab.actions.openTab(targetKind, options as never)
        return true
      },
      openConversationResource: (address, placement) => {
        if (tab.signal.aborted) return 'rejected'
        tab.actions.openResource(address, placement as never)
        return 'handled'
      },
      close: tab.actions.close,
      focus: () => {},
    })
  }
  const offBody = ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
    name: 'sidebar.right.pane.tab', key: id,
  }, SidebarEditor))
  const offTitle = ctx.slots.inject('sidebar.right.pane.tab.title', () => ctx.slots.register({
    name: 'sidebar.right.pane.tab.title', key: id,
  }, Title))
  const offType = registry.register({
    id,
    kind: id,
    keepMounted: declaration.runtime.background === 'keep',
    title: () => title,
    ...(row?.resourceOnly ? { patterns, priority: 'fallback' as const } : { guide: [{ id: 'open', order: 200, title: () => title, icon: Icon }] }),
  })
  return () => { offType(); if (typeof offTitle === 'function') offTitle(); if (typeof offBody === 'function') offBody() }
}

/** Expose eligible pages from the same authorized catalog the Workbench renders. */
export function installWorkbenchSidebarPages(ctx: Context, catalog: WorkbenchEditorCatalog): () => void {
  if (ctx.sidebarRightTabs === undefined) return () => {}
  type Entry = ReturnType<Context['slots']['entriesOfSlot']>[number]
  const current = new Map<string, { entry: Entry; dispose: () => void }>()
  let live = true
  let syncing = false
  const sync = () => {
    if (!live || syncing) return
    syncing = true
    try {
      const next = new Map<string, { entry: Entry; row: WorkbenchEditorCatalogRow; declaration: WorkbenchEditorDeclarationV1 }>()
      const ambiguous = new Set<string>()
      for (const row of catalog.getSnapshot()) {
        const declaration = row.declaration
        if (declaration?.presentation?.sidebar !== true || declaration.requiredBinding === 'workspace'
          || getWorkbenchSidebarProjection(row) !== undefined
          || row.resourceOnly && !declaration.conversationResources?.some(resource => resource.defaultPlacement !== 'disabled')) continue
        if (next.has(row.id)) ambiguous.add(row.id)
        const slot = `workbench.editor.${row.scope}` as const
        const entries = ctx.slots.entriesOfSlot(slot).filter(entry => entry.options.id === row.id)
        if (entries.length === 1) next.set(row.id, { entry: entries[0]!, row, declaration })
      }
      for (const id of ambiguous) next.delete(id)
      for (const [id, registration] of current) {
        if (next.get(id)?.entry === registration.entry) continue
        current.delete(id)
        registration.dispose()
      }
      for (const [id, { entry, row, declaration }] of next) {
        if (current.has(id)) continue
        const slot = `workbench.editor.${row.scope}` as const
        function WorkbenchPage(owner: WorkbenchEditorOwnerProps) {
          const [renderer, setRenderer] = useState<ReturnType<typeof createWorkbenchNativeAreaSlotRenderer>>()
          useEffect(() => {
            const renderer = createWorkbenchNativeAreaSlotRenderer(ctx, undefined, {}, { scopeKey: owner.instanceId })
            setRenderer(renderer)
            return () => renderer.dispose()
          }, [owner.instanceId])
          return renderer?.render(slot, owner, { only: row.id }) ?? null
        }
        current.set(id, { entry, dispose: registerWorkbenchSidebarPage(ctx, declaration, WorkbenchPage, row) })
      }
    } finally {
      syncing = false
    }
  }
  const unsubscribe = catalog.subscribe(sync)
  sync()
  return () => {
    live = false
    unsubscribe()
    for (const registration of current.values()) registration.dispose()
    current.clear()
  }
}
