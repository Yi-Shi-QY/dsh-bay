import type { WorkbenchEditorCatalog, WorkbenchEditorCatalogRow } from '../foundation/catalog.ts'
import type { WorkbenchSettingsV4 } from '../foundation/persistence.ts'
import { getWorkbenchSidebarProjection } from './sidebar-compatibility.ts'
import {
  resolveWorkbenchExtensionAccessV1,
  type WorkbenchDshExtensionInventoryV1,
  WorkbenchExtensionInventoryReadError,
  type WorkbenchExtensionInventoryFailureV1,
  type WorkbenchExtensionAccessSnapshotV1,
} from '../workbench-extension-access.ts'

export interface WorkbenchExtensionRegistryV1 {
  readonly catalog: WorkbenchEditorCatalog
  getSnapshot(): WorkbenchExtensionAccessSnapshotV1
  subscribe(listener: () => void): () => void
  startInventory(): void
  refresh(): Promise<void>
  dispose(): void
}

/** Join live editor Slots to DSH's read-only bundle and Loader inventories. */
export function createWorkbenchExtensionRegistryV1(options: {
  readonly catalog: WorkbenchEditorCatalog
  readonly settings: { getSnapshot(): { value: WorkbenchSettingsV4 | undefined }; subscribe(listener: () => void): () => void }
  readonly coreEditorIds: readonly string[]
  readonly isBuiltinEditor?: (row: WorkbenchEditorCatalogRow) => boolean
  readonly coreVersion: string
  readonly dshGeneration: string
  readonly deferInventory?: boolean
  readonly readDshInventory?: () => Promise<WorkbenchDshExtensionInventoryV1>
  readonly subscribeDshChanges?: (listener: () => void) => () => void
  readonly subscribeConnectionReset?: (listener: () => void) => () => void
}): WorkbenchExtensionRegistryV1 {
  let dshInventory: WorkbenchDshExtensionInventoryV1 | undefined
  let inventoryFailures: readonly WorkbenchExtensionInventoryFailureV1[] = []
  let visibleEditors: readonly WorkbenchEditorCatalogRow[] = []
  let accessSnapshot: WorkbenchExtensionAccessSnapshotV1 = { status: 'unavailable', extensions: [] }
  let disposed = false
  let inventoryStarted = false
  let refreshGeneration = 0
  let latestRefresh: Promise<void> | undefined
  const listeners = new Set<() => void>()

  const recompute = (publish: boolean) => {
    const catalog = options.catalog.getSnapshot()
    const builtin = options.isBuiltinEditor === undefined ? [] : catalog.filter(options.isBuiltinEditor)
    const builtinIds = new Set(builtin.map(row => row.id))
    const resolved = resolveWorkbenchExtensionAccessV1({
      editors: catalog.filter(row => !builtinIds.has(row.id)),
      dshSidebarEditors: new Set(catalog.filter(row => getWorkbenchSidebarProjection(row) !== undefined)),
      ...(dshInventory === undefined ? {} : { inventory: dshInventory }),
      consents: options.settings.getSnapshot().value?.extensionConsents ?? {},
      coreVersion: options.coreVersion,
      dshGeneration: options.dshGeneration,
      coreEditorIds: options.coreEditorIds,
    })
    // The resolver returns a minimal structural projection for the Host-safe
    // contract module; these are the same original Slot rows, already filtered.
    const visible = new Set([...resolved.editors, ...builtin])
    visibleEditors = catalog.filter(row => visible.has(row))
    accessSnapshot = inventoryFailures.length === 0
      ? resolved.snapshot
      : { ...resolved.snapshot, inventoryFailures }
    if (publish) for (const listener of listeners) listener()
  }
  recompute(false)

  const registry: WorkbenchExtensionRegistryV1 = {
    catalog: {
      getSnapshot: () => visibleEditors,
      subscribe: listener => registry.subscribe(listener),
    },
    getSnapshot: () => accessSnapshot,
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener) },
    startInventory() {
      if (inventoryStarted || disposed) return
      inventoryStarted = true
      refreshInBackground()
    },
    refresh() {
      const work = refreshInventory()
      latestRefresh = work
      // A newer inventory request must not let an awaited export observe the
      // older (possibly empty) catalog. Follow superseding refreshes to completion.
      return (async () => {
        let pending = work
        for (;;) {
          await pending
          if (latestRefresh === pending || disposed) return
          pending = latestRefresh!
        }
      })()
    },
    dispose() {
      if (disposed) return
      disposed = true
      refreshGeneration += 1
      offCatalog()
      offSettings()
      offDsh?.()
      offConnectionReset?.()
      listeners.clear()
    },
  }
  async function refreshInventory() {
      if (disposed) return
      const generation = ++refreshGeneration
      if (options.readDshInventory === undefined) {
        dshInventory = undefined
        recompute(true)
        return
      }
      try {
        const next = await options.readDshInventory()
        if (disposed || generation !== refreshGeneration) return
        dshInventory = next
        inventoryFailures = []
      } catch (error) {
        if (disposed || generation !== refreshGeneration) return
        dshInventory = undefined
        inventoryFailures = error instanceof WorkbenchExtensionInventoryReadError
          ? error.failures
          : [{
            operation: 'unknown',
            ...(typeof error === 'object' && error !== null && 'code' in error
              && typeof (error as { code?: unknown }).code === 'string'
              ? { code: (error as { code: string }).code.slice(0, 96) } : {}),
            message: (error instanceof Error ? error.message : String(error)).slice(0, 500),
          }]
      }
      recompute(true)
  }

  const refreshInBackground = () => { if (inventoryStarted) void registry.refresh() }
  const onCatalogChange = () => {
    recompute(true)
    refreshInBackground()
  }
  const offCatalog = options.catalog.subscribe(onCatalogChange)
  const offSettings = options.settings.subscribe(() => recompute(true))
  const offDsh = options.subscribeDshChanges?.(refreshInBackground)
  const offConnectionReset = options.subscribeConnectionReset?.(refreshInBackground)
  if (!options.deferInventory) registry.startInventory()
  return registry
}
