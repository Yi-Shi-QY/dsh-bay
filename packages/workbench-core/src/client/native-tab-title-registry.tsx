import { useSyncExternalStore, type ReactNode } from 'react'

export type WorkbenchNativeTabTitleRenderer = () => ReactNode

const renderers = new Map<string, WorkbenchNativeTabTitleRenderer>()
const listeners = new Set<() => void>()

function notify(): void {
  for (const listener of [...listeners]) listener()
}

/**
 * Register the title seat rendered by one Area-local DSH tab occurrence.
 *
 * The Frame owns the Workbench tab chrome, while DSH still owns the title
 * component itself.  Keeping this registry outside the layout document means
 * React nodes and native store handles never enter persisted or shared state.
 */
export function registerWorkbenchNativeTabTitle(
  instanceId: string,
  render: WorkbenchNativeTabTitleRenderer,
): () => void {
  renderers.set(instanceId, render)
  notify()
  return () => {
    if (renderers.get(instanceId) !== render) return
    renderers.delete(instanceId)
    notify()
  }
}

export function getWorkbenchNativeTabTitle(instanceId: string): WorkbenchNativeTabTitleRenderer | undefined {
  return renderers.get(instanceId)
}

export function subscribeWorkbenchNativeTabTitles(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function WorkbenchNativeTabLabel({ instanceId, fallback, className, fontSize }: {
  instanceId: string
  fallback: string
  className?: string | undefined
  fontSize: number
}) {
  const getSnapshot = () => getWorkbenchNativeTabTitle(instanceId)
  const render = useSyncExternalStore(subscribeWorkbenchNativeTabTitles, getSnapshot, getSnapshot)
  const title = render?.()
  return <span className={className} style={{ fontSize }} data-workbench-native-tab-title={title == null ? undefined : ''}>{title ?? fallback}</span>
}

/** Runtime-only registry cleanup for tests and host teardown. */
export function clearWorkbenchNativeTabTitles(): void {
  if (renderers.size === 0) return
  renderers.clear()
  notify()
}
