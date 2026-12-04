import type { SidebarRightTabDefinition } from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type { Context } from '@deepseek-ai/cordis'
import { createElement, type ReactNode } from 'react'
import { CubeGlyph } from '@deepseek-ai/dsh-client-ui-sidebar-right/src/client/tabs/guide/GuideTitle.tsx'
import type { WorkbenchEditorCatalogRow } from '../foundation/catalog.ts'
import type { JsonValue, SessionBindingV1, TabDocument } from '../foundation/model.ts'
import { browserSafeUuid } from '../browser-safe-id.ts'
import type { WorkbenchEditorDeclarationV1 } from '../module-contract.ts'
import { WORKBENCH_CORE_VERSION, WORKBENCH_DSH_GENERATION } from '../release-compatibility.ts'
import type { WorkbenchEditorOwnerProps } from './editor-slots.ts'
import { NativeSidebarAreaEditor } from './native-sidebar-area-editor.tsx'
import { workbenchNativeSidebarForEditorId, workbenchNativeSidebarForKind } from './native-sidebar-registry.ts'

export const workbenchSidebarPrefix = 'dsh-bay.inner-page:'

export interface WorkbenchSidebarProjection {
  readonly definition: SidebarRightTabDefinition
  readonly declaration: WorkbenchEditorDeclarationV1
  readonly resourceOnly: boolean
  readonly registrant: string
  accepts(address: string, explicit?: boolean): boolean
  render(owner: WorkbenchEditorOwnerProps): ReactNode
}

const projections = new WeakSet<object>()

export const sidechatSidebarId = '@deepseek-ai/dsh-client-ui-sidechat'
export const timelineSidebarId = '@deepseek-ai/dsh-timeline'
export const inspectorSidebarId = '@deepseek-ai/dsh-experimental-session-inspector'
export const forgeSidebarRegistrant = '@deepseek-ai/dsh-experimental-client-ui-forge'
const sessionFilesSidebarId = '@deepseek-ai/dsh-client-ui-sidebar-files'

interface LegacyEditorContract {
  readonly binding: 'none' | 'session'
  readonly resourceOnly: boolean
}

const legacyEditorContracts: ReadonlyMap<string, LegacyEditorContract> = new Map([
  [sessionFilesSidebarId, { binding: 'session', resourceOnly: false }],
  [sidechatSidebarId, { binding: 'session', resourceOnly: true }],
  [timelineSidebarId, { binding: 'session', resourceOnly: false }],
  [inspectorSidebarId, { binding: 'session', resourceOnly: false }],
  [`${forgeSidebarRegistrant}/changes`, { binding: 'session', resourceOnly: true }],
  ['dsh-web-preview', { binding: 'none', resourceOnly: true }],
])

function sidebarEditorId(definition: SidebarRightTabDefinition): string {
  if (legacyEditorContracts.has(definition.id)) return `dsh-sidebar:${definition.kind}`
  let hash = 2166136261
  for (const character of definition.id) hash = Math.imul(hash ^ character.charCodeAt(0), 16777619)
  const kind = definition.kind.toLowerCase().replace(/[^a-z0-9._:-]/gu, '-').slice(0, 80) || 'extension'
  return `dsh-sidebar:${kind}:${(hash >>> 0).toString(36)}`
}

function sidebarLabel(definition: SidebarRightTabDefinition): string {
  const fallback = definition.kind.replace(/[-_.]+/gu, ' ')
  try {
    const guideLabel = definition.guide?.[0]?.title()
    if (typeof guideLabel === 'string' && guideLabel.trim()) return guideLabel
    const title = definition.title('')
    if (typeof title === 'string' && title.trim()) return title
  } catch { return fallback }
  return fallback
}

export function getWorkbenchSidebarProjection(row: WorkbenchEditorCatalogRow | undefined): WorkbenchSidebarProjection | undefined {
  const projection = row?.sidebarProjection
  return projection !== undefined && projections.has(projection) ? projection as WorkbenchSidebarProjection : undefined
}

export function isBuiltinWorkbenchSidebarProjection(row: WorkbenchEditorCatalogRow): boolean {
  const projection = getWorkbenchSidebarProjection(row)
  return row.id === 'dsh-sidebar:files' && projection?.definition.id === sessionFilesSidebarId
    && projection.registrant === sessionFilesSidebarId
}

function sidebarIcon(definition: SidebarRightTabDefinition): NonNullable<WorkbenchEditorCatalogRow['nativeIcon']> {
  return definition.guide?.find(entry => entry.icon !== undefined)?.icon ?? CubeGlyph
}

export function withWorkbenchNativeSidebarIcon<T extends WorkbenchEditorCatalogRow>(ctx: Context, editor: T): T {
  const legacy = workbenchNativeSidebarForEditorId(editor.id)
  if (legacy === undefined || legacy.kind === 'files') return editor
  const definition = ctx.sidebarRightTabs?.get(legacy.kind)
  return definition?.id === legacy.entryKey ? { ...editor, nativeIcon: sidebarIcon(definition) } : editor
}

export function projectWorkbenchSidebar(
  ctx: Context,
  definition: SidebarRightTabDefinition,
  registrant: string,
  accepts: (address: string, explicit?: boolean) => boolean,
): WorkbenchSidebarProjection | undefined {
  if (definition.id.startsWith(workbenchSidebarPrefix) || registrant.trim() === '') return undefined
  const legacy = legacyEditorContracts.get(definition.id)
  const resourceOnly = legacy?.resourceOnly ?? (definition.patterns?.length ?? 0) > 0
  const binding = legacy?.binding ?? 'session'
  const label = sidebarLabel(definition)
  const editorId = sidebarEditorId(definition)
  const titleForAddress = (address: string) => definition.title(address)
  return {
    definition,
    registrant,
    resourceOnly,
    accepts,
    render: owner => createElement(NativeSidebarAreaEditor, {
      key: definition.id,
      owner,
      ctx,
      kind: definition.kind,
      entryKey: definition.id,
      title: label,
      titleForAddress,
      standalone: binding === 'none',
      requiresResource: resourceOnly,
      acceptsResource: address => accepts(address, true),
      fallback: createElement('p', { role: 'status' }, label),
    }),
    declaration: {
      editorId,
      scope: binding === 'none' ? 'root' : 'session',
      label,
      state: { schemaVersion: 1, maxBytes: 256 * 1024, restore: 'if-valid', share: 'reference-only' },
      requiredBinding: binding,
      runtime: { background: definition.keepMounted ? 'keep' : 'pause', collapsed: 'pause', reacquire: 'on-visible' },
    },
  }
}

export function readWorkbenchSidebarCatalog(ctx: Context): Array<WorkbenchEditorCatalogRow & { order: number }> {
  const registry = ctx.sidebarRightTabs
  if (registry === undefined) return []
  const bodies = ctx.slots.entriesOfSlot('sidebar.right.pane.tab')
  return registry.entries().flatMap<WorkbenchEditorCatalogRow & { order: number }>(definition => {
    if (definition.id.startsWith(workbenchSidebarPrefix)) return []
    if (definition.id !== sessionFilesSidebarId && workbenchNativeSidebarForKind(definition.kind)?.entryKey === definition.id) return []
    const body = bodies.find(entry => (entry.options.key ?? entry.options.id) === definition.id)
    const registrant = body?.module ?? body?.registrant
    const projection = !registrant ? undefined : projectWorkbenchSidebar(ctx, definition, registrant, (address, explicit) => {
      try {
        if (registry.get(definition.kind) !== definition) return false
        if (explicit) {
          registry.claim(address, definition.kind)
          return true
        }
        return registry.candidates(address)[0] === definition
      } catch { return false }
    })
    if (projection === undefined) {
      let hash = 2166136261
      for (const character of definition.id) hash = Math.imul(hash ^ character.charCodeAt(0), 16777619)
      return [{
        id: `dsh-sidebar-discovery:${(hash >>> 0).toString(36)}`,
        label: definition.id,
        scope: 'root' as const,
        ...(registrant === undefined ? {} : { pluginId: registrant }),
        resourceOnly: true,
        order: 150,
      }]
    }
    projections.add(projection)
    const { declaration } = projection
    return [{
      id: declaration.editorId,
      label: declaration.label,
      scope: declaration.scope,
      pluginId: projection.registrant,
      resourceOnly: projection.resourceOnly,
      nativeIcon: sidebarIcon(definition),
      declaration,
      sidebarProjection: projection,
      extension: {
        schemaVersion: 1,
        moduleId: declaration.editorId,
        editorIds: [declaration.editorId],
        apiVersion: 1,
        coreCompatibility: WORKBENCH_CORE_VERSION,
        dshGeneration: WORKBENCH_DSH_GENERATION,
      },
      order: definition.guide?.[0]?.order ?? 150,
    }]
  })
}

export function workbenchSidebarResourceEditor(
  editors: readonly WorkbenchEditorCatalogRow[],
  address: string,
  kind?: string,
): WorkbenchEditorCatalogRow | undefined {
  return editors.find(editor => {
    const projection = getWorkbenchSidebarProjection(editor)
    return projection !== undefined && (kind === undefined || projection.definition.kind === kind)
      && projection.accepts(address, kind !== undefined)
  })
}

export function sidebarImplementationState(editor: WorkbenchEditorCatalogRow, state: import('../foundation/model.ts').JsonValue): import('../foundation/model.ts').JsonValue {
  const projection = getWorkbenchSidebarProjection(editor)
  if (projection === undefined) return state
  const fields = state !== null && typeof state === 'object' && !Array.isArray(state) ? state : {}
  return { ...fields, sidebarEntryId: projection.definition.id }
}

export function matchesSidebarImplementation(editor: WorkbenchEditorCatalogRow | undefined, state: unknown): boolean {
  const saved = (state as { sidebarEntryId?: unknown } | null | undefined)?.sidebarEntryId
  return saved === getWorkbenchSidebarProjection(editor)?.definition.id
}

export function findWorkbenchSidebarRevealTab(
  editor: WorkbenchEditorCatalogRow,
  tabs: readonly TabDocument[],
  binding: SessionBindingV1 | undefined,
  address: string | undefined,
  revealIfOpened: unknown,
): TabDocument | undefined {
  const projection = getWorkbenchSidebarProjection(editor)
  if (projection === undefined || (address === undefined
    ? projection.definition.multiple === true
    : revealIfOpened === false)) return undefined
  return tabs.find(tab => tab.editorId === editor.id && tab.editorScope === editor.scope
    && (editor.scope === 'root' || tab.sessionId === binding?.sessionId && tab.binding?.workspaceId === binding?.workspaceId)
    && !tab.pendingBinding && matchesSidebarImplementation(editor, tab.state)
    && (address === undefined || (tab.state as { nativeContentId?: unknown } | null)?.nativeContentId === address))
}

export function nativeSidebarRevealState(previous: JsonValue, incoming: JsonValue, address: string | undefined): JsonValue {
  const { nativeParams: _oldParams, ...saved } = previous !== null && typeof previous === 'object' && !Array.isArray(previous) ? previous : {}
  const { nativeContentId, ...next } = incoming !== null && typeof incoming === 'object' && !Array.isArray(incoming) ? incoming : {}
  return { ...saved, ...next, ...(address === undefined || nativeContentId === undefined ? {} : { nativeContentId }), nativeNavigationId: browserSafeUuid() }
}
