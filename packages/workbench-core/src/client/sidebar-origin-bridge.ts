import type { Context } from '@deepseek-ai/cordis'

type Sidebar = Context['sidebarRight']
type ResourceOpen = Sidebar['openResource']
type Registry = Context['sidebarRightTabs']

const webAddressPrefix = 'dsh-resource://web/'
const legacyWebPattern = webAddressPrefix + '[\\s\\S]+'
const webPattern = `${webAddressPrefix}**`

function normalizeWebPreview(definition: Parameters<Registry['register']>[0]) {
  if (definition.id !== 'dsh-web-preview' || definition.kind !== 'web-preview'
    || definition.patterns?.[0] !== legacyWebPattern || definition.patterns.length !== 1) return undefined
  const guide = definition.guide?.map(item => {
    const { title, description } = item
    return {
      ...item,
      title: typeof title === 'string' ? () => title : title,
      ...(typeof description === 'string' ? { description: () => description } : {}),
    }
  })
  return { ...definition, patterns: [webPattern], ...(guide === undefined ? {} : { guide }) }
}

type Alpha3Registry = {
  kinds?: Map<string, { inForce: {
    definition: Parameters<Registry['register']>[0]
    matchers: readonly { pattern: string; test(address: string): boolean }[]
  } }>
  refresh?: () => void
}

function normalizeRegisteredWebPreview(registry: Registry): void {
  const alpha3 = registry as unknown as Alpha3Registry
  const entry = alpha3.kinds?.get('web-preview')?.inForce
  if (entry === undefined || entry.definition !== registry.get('web-preview') || entry.matchers[0]?.pattern !== legacyWebPattern
    || typeof alpha3.refresh !== 'function') return
  const definition = normalizeWebPreview(entry.definition)
  if (definition === undefined) return
  entry.definition = definition
  entry.matchers = [{ pattern: webPattern, test: address => address.toLowerCase().startsWith(webAddressPrefix) }]
  alpha3.refresh()
}

export function installWorkbenchWebPreviewRegistration(registry: Registry | undefined): () => void {
  if (registry === undefined) return () => {}
  const original = registry.register
  const register: Registry['register'] = function (this: Registry, definition) {
    return original.call(this, normalizeWebPreview(definition) ?? definition)
  }
  registry.register = register
  normalizeRegisteredWebPreview(registry)
  return () => { if (registry.register === register) registry.register = original }
}

interface WebPreviewOwner {
  readonly sidebar: Sidebar
  readonly open: (address: string, options?: Record<string, unknown>) => void
}

const webPreviewOwners = new WeakMap<EventTarget, WebPreviewOwner>()

export function registerWorkbenchWebPreviewOwner(element: HTMLElement, owner: WebPreviewOwner): () => void {
  webPreviewOwners.set(element, owner)
  return () => { if (webPreviewOwners.get(element) === owner) webPreviewOwners.delete(element) }
}

export function installWorkbenchWebPreviewNavigation(sidebar: Sidebar | undefined): () => void {
  if (sidebar === undefined) return () => {}
  const native = sidebar.openResource
  const openResource: ResourceOpen = function (address, options) {
    const event = typeof window === 'undefined' ? undefined : window.event
    if (address.startsWith(webAddressPrefix) && event && /^(?:click|submit|keydown)$/u.test(event.type)) {
      for (const target of event.composedPath()) {
        const owner = webPreviewOwners.get(target)
        if (owner?.sidebar === sidebar) {
          owner.open(address, { ...options, kind: 'web-preview', floating: false })
          return
        }
      }
    }
    native.call(sidebar, address, options)
  }
  sidebar.openResource = openResource
  return () => { if (sidebar.openResource === openResource) sidebar.openResource = native }
}
