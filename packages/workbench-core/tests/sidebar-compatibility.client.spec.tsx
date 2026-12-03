// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import { SidebarRightTabRegistry } from '@deepseek-ai/dsh-client-ui-sidebar-right/src/client/tab-registry.ts'
import { GuideArtworkBrowser } from '@deepseek-ai/dsh-client-ui-primitives'
import { CubeGlyph } from '@deepseek-ai/dsh-client-ui-sidebar-right/src/client/tabs/guide/GuideTitle.tsx'
import type { SidebarRightTabDefinition } from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import { findWorkbenchSidebarRevealTab, getWorkbenchSidebarProjection, inspectorSidebarId, isBuiltinWorkbenchSidebarProjection, matchesSidebarImplementation, nativeSidebarRevealState, readWorkbenchSidebarCatalog, sidebarImplementationState, sidechatSidebarId, timelineSidebarId, withWorkbenchNativeSidebarIcon } from '../src/client/sidebar-compatibility.ts'
import { createSessionTab } from '../src/foundation/model.ts'
import { installWorkbenchWebPreviewNavigation, installWorkbenchWebPreviewRegistration, registerWorkbenchWebPreviewOwner } from '../src/client/sidebar-origin-bridge.ts'
import { submitWorkbenchSidechat } from '../src/client/sidechat-command.ts'
import { installWorkbenchSidebarPages, registerWorkbenchSidebarPage } from '../src/client/workbench-sidebar-pages.tsx'
import type { WorkbenchEditorCatalogRow } from '../src/foundation/catalog.ts'
import { createWorkbenchNativeTabOccurrence, withWorkbenchFilesNavigation } from '../src/client/native-tab-occurrence.ts'
import { adaptWorkbenchExperimentalSidebarEntry, workbenchInspectorChatRoot } from '../src/client/sidebar-experimental-actions.tsx'
import type { WorkbenchDshExtensionInventoryV1 } from '../src/workbench-extension-access.ts'
import { createWorkbenchExtensionRegistryV1 } from '../src/client/workbench-extension-registry.ts'
import { routeWorkbenchConversationResource } from '../src/client/workbench-resource-opener.ts'
import { WORKBENCH_CORE_VERSION, WORKBENCH_DSH_GENERATION } from '../src/release-compatibility.ts'
import { resolveWorkbenchEditorPresentation } from '../src/foundation/catalog.ts'
import { WorkbenchEditorPicker } from '../src/foundation/WorkbenchEditorPicker.tsx'
import { WorkbenchEditorIcon } from '../src/foundation/WorkbenchEditorIcon.tsx'
import { createProjectNeutralFrameSettings } from '../src/foundation/frame-settings-adapter.ts'
import { mutableSettings } from './settings-fixtures.ts'

function registry() {
  return new SidebarRightTabRegistry({ effect: (apply: () => () => void) => apply() } as unknown as Context)
}

const preview = { id: 'dsh-web-preview', kind: 'web-preview', patterns: ['dsh-resource://web/**'], title: () => 'Web preview' } as const
const address = 'dsh-resource://web/https%3A%2F%2Fexample.test'
const sidechat = { id: sidechatSidebarId, kind: 'sidechat', patterns: ['dsh-resource://sidechat/session/**'], title: () => 'Sidechat' } as const

it('uses the active sidebar entry artwork in the picker and restores it when an override is removed', () => {
  const tabs = registry()
  const artwork = () => <svg data-testid="sidebar-original-artwork" />
  const override = () => <svg data-testid="sidebar-override-artwork" />
  const bodies = [{ options: { key: 'first' }, module: 'first' }, { options: { key: 'second' }, module: 'second' }]
  const ctx = { sidebarRightTabs: tabs, slots: { entriesOfSlot: () => bodies } } as unknown as Context
  tabs.register({ id: 'first', kind: 'community', priority: 'builtin', title: () => 'Community', guide: [
    { id: 'no-icon', order: 10, title: () => 'Community' },
    { id: 'illustrated', order: 20, title: () => 'Community', icon: artwork },
  ] })
  const content = () => <WorkbenchEditorPicker editors={readWorkbenchSidebarCatalog(ctx)} mode="add" onSelect={vi.fn()} />
  const view = render(content())
  expect(screen.getByTestId('sidebar-original-artwork')).toBeTruthy()
  const dispose = tabs.register({ id: 'second', kind: 'community', priority: 'extension', title: () => 'Community', guide: [
    { id: 'open', order: 10, title: () => 'Community', icon: override },
  ] })
  view.rerender(content())
  expect(screen.getByTestId('sidebar-override-artwork')).toBeTruthy()
  expect(screen.queryByTestId('sidebar-original-artwork')).toBeNull()
  dispose()
  view.rerender(content())
  expect(screen.getByTestId('sidebar-original-artwork')).toBeTruthy()

  tabs.register({ id: 'browser-original', kind: 'misc', title: () => 'Without artwork' })
  bodies.push({ options: { key: 'browser-original' }, module: 'browser-original' })
  const plain = readWorkbenchSidebarCatalog(ctx).find(editor => editor.label === 'Without artwork')
  expect(resolveWorkbenchEditorPresentation(plain).nativeIcon).toBe(CubeGlyph)
})

it('reuses the official Browser artwork only for its matching legacy editor', () => {
  const tabs = registry()
  const ctx = { sidebarRightTabs: tabs } as unknown as Context
  const browser = { id: 'workbench.browser', scope: 'session' as const, label: 'Browser' }
  const bayBrowser = { id: 'workbench.browser.standalone', scope: 'root' as const, label: 'Bay browser' }
  const bayFiles = { id: 'workbench.workspace-files', scope: 'root' as const, label: 'Bay files' }
  tabs.register({ id: '@deepseek-ai/dsh-client-ui-sidebar-browser', kind: 'browser', priority: 'builtin', title: () => 'Browser',
    guide: [{ id: 'open', order: 10, title: () => 'Browser', icon: GuideArtworkBrowser }] })
  expect(resolveWorkbenchEditorPresentation(withWorkbenchNativeSidebarIcon(ctx, browser)).nativeIcon).toBe(GuideArtworkBrowser)
  expect(withWorkbenchNativeSidebarIcon(ctx, bayBrowser)).toBe(bayBrowser)
  tabs.register({ id: '@deepseek-ai/dsh-client-ui-sidebar-files', kind: 'files', title: () => 'Session files' })
  expect(withWorkbenchNativeSidebarIcon(ctx, bayFiles)).toBe(bayFiles)
  tabs.register({ id: 'community-browser', kind: 'browser', priority: 'extension', title: () => 'Override' })
  expect(withWorkbenchNativeSidebarIcon(ctx, browser)).toBe(browser)
})

it('replays navigation when a Timeline opener selects the same task tree again', () => {
  const params = { tree: 'tree-a' }
  const occurrence = createWorkbenchNativeTabOccurrence({
    areaId: 'area-a', instanceId: 'tab-a', sessionId: 'session-a', kind: 'timeline', contentId: 'timeline-a', title: 'Timeline', params,
  })
  try {
    occurrence.update({ params })
    expect(occurrence.read().tab.navigation.revision).toBe(0)
    occurrence.update({ params, navigationId: 'open-tree-again' })
    occurrence.update({ params, navigationId: 'open-tree-again' })
    expect(occurrence.read().tab.navigation).toMatchObject({ address: 'timeline-a', params, revision: 1 })
  } finally { occurrence.dispose() }
})

it('exposes a local file-tree navigation only during attachment and ignores queued work after disposal', async () => {
  const occurrence = createWorkbenchNativeTabOccurrence({
    areaId: 'area-a', instanceId: 'tab-a', sessionId: 'session-a', kind: 'files', contentId: 'initial', title: 'Files',
  })
  const officialRecord = { navigation: { getSnapshot: () => ({ address: 'official' }), subscribe: vi.fn() } }
  const lookup = vi.fn((_sessionId: string, _tab: { id: string }) => officialRecord)
  const domain = { occurrence: lookup }
  const signal = vi.fn()
  let unsubscribe: (() => void) | undefined
  const localTab = { id: 'tab-a' }
  const attach = () => {
    expect(domain.occurrence('session-b', localTab)).toBe(officialRecord)
    expect(domain.occurrence('session-a', { id: 'tab-b' })).toBe(officialRecord)
    const local = domain.occurrence('session-a', localTab)
    expect(local.navigation.getSnapshot().address).toBe('initial')
    unsubscribe = local.navigation.subscribe(signal)
  }
  const native = domain as unknown as Context['sidebarRight']['tabDomain']
  withWorkbenchFilesNavigation(native, 'session-a', occurrence, attach)
  expect(domain.occurrence).toBe(lookup)
  expect(() => withWorkbenchFilesNavigation(native, 'session-a', occurrence, () => { throw new Error('attach failed') }))
    .toThrow('attach failed')
  expect(domain.occurrence).toBe(lookup)

  occurrence.navigate('changed')
  await Promise.resolve()
  expect(signal).toHaveBeenCalledOnce()
  occurrence.navigate('unsubscribed')
  expect(unsubscribe).toBeTypeOf('function')
  unsubscribe?.()
  await Promise.resolve()
  expect(signal).toHaveBeenCalledOnce()

  withWorkbenchFilesNavigation(native, 'session-a', occurrence, () => domain.occurrence('session-a', localTab).navigation.subscribe(signal))
  occurrence.navigate('unmounted')
  occurrence.dispose()
  await Promise.resolve()
  expect(signal).toHaveBeenCalledOnce()
})

afterEach(cleanup)

it('offers the native DSH file navigator separately from the unbound Bay project directory', () => {
  const tabs = registry()
  const id = '@deepseek-ai/dsh-client-ui-sidebar-files'
  tabs.register({ id, kind: 'files', title: () => 'Files' })
  const ctx = { slots: { entriesOfSlot: () => [{ options: { key: id }, module: id }] }, sidebarRightTabs: tabs } as unknown as Context

  const [editor] = readWorkbenchSidebarCatalog(ctx)
  expect(editor).toEqual(expect.objectContaining({ id: 'dsh-sidebar:files', scope: 'session', resourceOnly: false }))
  expect(isBuiltinWorkbenchSidebarProjection(editor!)).toBe(true)
  expect(isBuiltinWorkbenchSidebarProjection({ ...editor!, sidebarProjection: {} })).toBe(false)
})

it('projects arbitrary registered community sidebar pages and resource tabs without per-plugin declarations', () => {
  const tabs = registry()
  const pageId = 'community.reports/sidebar'
  const resourceId = 'community.preview/sidebar'
  tabs.register({ id: pageId, kind: 'reports', title: () => 'Reports' })
  tabs.register({ id: resourceId, kind: 'preview', patterns: ['dsh-resource://community-preview/**'], title: () => 'Preview' })
  const bodies = [
    { options: { key: pageId }, module: 'community-reports-plugin' },
    { options: { key: resourceId }, registrant: 'community-preview-plugin' },
  ]
  const ctx = { slots: { entriesOfSlot: () => bodies }, sidebarRightTabs: tabs } as unknown as Context

  const rows = readWorkbenchSidebarCatalog(ctx)
  const page = rows.find(row => row.pluginId === 'community-reports-plugin')
  const resource = rows.find(row => row.pluginId === 'community-preview-plugin')

  expect(page).toMatchObject({ label: 'Reports', scope: 'session', resourceOnly: false, pluginId: 'community-reports-plugin' })
  expect(page?.id).toMatch(/^dsh-sidebar:reports:/u)
  expect(getWorkbenchSidebarProjection(page)?.definition.id).toBe(pageId)
  expect(resource).toMatchObject({ label: 'Preview', scope: 'session', resourceOnly: true, pluginId: 'community-preview-plugin' })
  expect(getWorkbenchSidebarProjection(resource)?.definition.id).toBe(resourceId)
})

it('reuses singleton pages and the same resource in the target pane but never merges multiple instances', () => {
  const tabs = registry()
  const definitions = [
    { id: 'community.panel', kind: 'panel', title: () => 'Panel' },
    { id: 'community.scratch', kind: 'scratch', title: () => 'Scratch', multiple: true },
    { id: 'community.resource', kind: 'resource', title: () => 'Resource', patterns: ['dsh-resource://community/**'] },
  ]
  definitions.forEach(definition => tabs.register(definition))
  const bodies = definitions.map(({ id }) => ({ options: { key: id }, module: id }))
  const [panel, scratch, resource] = readWorkbenchSidebarCatalog({
    slots: { entriesOfSlot: () => bodies }, sidebarRightTabs: tabs,
  } as unknown as Context)
  const binding = { sessionId: 'session' }
  const resourceAddress = 'dsh-resource://community/report'
  const pane = [panel!, scratch!, resource!].map(editor => createSessionTab(editor.id, editor.id, binding, editor.label,
    sidebarImplementationState(editor, editor === resource ? { nativeContentId: resourceAddress } : {})))
  expect(findWorkbenchSidebarRevealTab(panel!, pane, binding, undefined, false)).toBe(pane[0])
  expect(findWorkbenchSidebarRevealTab(panel!, [], binding, undefined, true)).toBeUndefined()
  expect(findWorkbenchSidebarRevealTab(panel!, pane, { sessionId: 'other' }, undefined, true)).toBeUndefined()
  expect(findWorkbenchSidebarRevealTab(scratch!, pane, binding, undefined, true)).toBeUndefined()
  expect(findWorkbenchSidebarRevealTab(resource!, pane, binding, resourceAddress, undefined)).toBe(pane[2])
  expect(findWorkbenchSidebarRevealTab(resource!, pane, binding, resourceAddress, false)).toBeUndefined()

  const saved = { nativeContentId: 'page-instance', nativeParams: { previous: true }, custom: 'retained' }
  const next = nativeSidebarRevealState(saved, { nativeContentId: 'unused-instance', nativeParams: { selected: 'next' } }, undefined)
  expect(next).toMatchObject({ nativeContentId: 'page-instance', nativeParams: { selected: 'next' }, custom: 'retained' })
  const replay = nativeSidebarRevealState(next, {}, undefined)
  expect(replay).not.toHaveProperty('nativeParams')
  expect(replay).not.toHaveProperty('nativeNavigationId', (next as { nativeNavigationId: string }).nativeNavigationId)
})

it.each([
  { id: inspectorSidebarId, kind: 'session-inspector-log', label: 'Session Inspector', bundleName: '@deepseek-ai/dsh-experimental-inspector-profile' },
  { id: 'community.panel', kind: 'community', label: 'Community panel', bundleName: '@example/community-panel' },
])('follows DSH enablement for $label with verified provenance and no Workbench consent', async ({ id, kind, label, bundleName }) => {
  const tabs = registry()
  tabs.register({ id, kind, title: () => label })
  const ctx = { slots: { entriesOfSlot: () => [{ options: { key: id }, module: id }] }, sidebarRightTabs: tabs } as unknown as Context
  const editors = readWorkbenchSidebarCatalog(ctx)
  const plugin = { entryId: 'runtime-entry', moduleName: id, enabled: true, fiberPhase: 'active' }
  const bundle = { name: bundleName, version: WORKBENCH_DSH_GENERATION, enabled: true, installed: true,
    rows: [{ rowId: kind, entryId: plugin.entryId, moduleName: plugin.moduleName }] }
  const installed = { bundles: [bundle], plugins: [plugin] }
  let inventory: WorkbenchDshExtensionInventoryV1 = { bundles: [], plugins: [plugin] }
  let dshChanged: (() => void) | undefined
  const { source } = mutableSettings()
  const { directory } = createProjectNeutralFrameSettings(source)
  const extensions = createWorkbenchExtensionRegistryV1({
    catalog: { getSnapshot: () => editors, subscribe: () => () => {} },
    settings: source,
    coreVersion: WORKBENCH_CORE_VERSION, dshGeneration: WORKBENCH_DSH_GENERATION, coreEditorIds: [],
    deferInventory: true, readDshInventory: async () => inventory,
    subscribeDshChanges(listener) { dshChanged = listener; return () => {} },
  })
  try {
    await extensions.refresh()
    expect(extensions.getSnapshot().extensions[0]?.availability).toBe('identity-unverified')
    expect(extensions.catalog.getSnapshot()).toEqual([])
    extensions.startInventory()
    inventory = installed
    dshChanged?.()
    await waitFor(() => expect(extensions.catalog.getSnapshot()).toEqual(editors))
    const row = extensions.getSnapshot().extensions[0]!
    expect(row).toMatchObject({ availability: 'ready', allowed: true, followsDsh: true, label, packageName: bundleName })
    expect(source.getSnapshot().value?.extensionConsents?.[row.key]).toBeUndefined()
    const preference = {
      packageName: bundleName, moduleId: row.moduleId, apiVersion: 1,
      editorIds: row.editorIds, contractFingerprint: row.contractFingerprint!,
    }
    expect(await directory.setExtensionAllowed?.(preference, false)).toMatchObject({ status: 'committed' })
    expect(source.getSnapshot().value?.extensionConsents?.[row.key]?.allowed).toBe(false)
    expect(extensions.catalog.getSnapshot()).toEqual([])

    inventory = { ...installed, plugins: [{ ...plugin, enabled: false }] }
    dshChanged?.()
    await waitFor(() => expect(extensions.getSnapshot().extensions[0]?.availability).toBe('dsh-disabled'))
    expect(extensions.catalog.getSnapshot()).toEqual([])

    inventory = installed
    dshChanged?.()
    await waitFor(() => expect(extensions.getSnapshot().extensions[0]?.availability).toBe('not-allowed'))
    expect(extensions.catalog.getSnapshot()).toEqual([])
    expect(await directory.setExtensionAllowed?.(preference, true)).toMatchObject({ status: 'committed' })
    await waitFor(() => expect(extensions.catalog.getSnapshot()).toEqual(editors))

    inventory = { ...installed, plugins: [plugin, { ...plugin, entryId: 'duplicate' }] }
    dshChanged?.()
    await waitFor(() => expect(extensions.getSnapshot().extensions[0]?.availability).toBe('identity-unverified'))
    expect(extensions.catalog.getSnapshot()).toEqual([])
  } finally {
    extensions.dispose()
  }
})

it('locates the Inspector source only by its exact workbench, area, tab, session and binding version', () => {
  const surface = document.createElement('div')
  render(<>{['first', 'second'].map(workbench => <div key={workbench} data-workbench-group="area" data-workbench-group-owner={workbench}>
    <div data-workbench-native-conversation="chat" data-workbench-session-id="shared" data-workbench-conversation-instance="chat-tab" data-workbench-conversation-binding="3">
      <div data-chat-flow>{workbench}</div>
    </div>
  </div>)}</>, { container: surface, baseElement: document.body })
  document.body.append(surface)
  try {
    for (const chat of surface.querySelectorAll('[data-workbench-native-conversation]')) {
      Object.defineProperty(chat, 'getClientRects', { value: () => [{}] })
    }
    const inspectorSource = { areaId: 'area', instanceId: 'chat-tab', bindingGeneration: 3 }
    const findChat = (source: typeof inspectorSource) => workbenchInspectorChatRoot(surface, 'second', 'shared', { inspectorSource: source })
    expect(findChat(inspectorSource)?.textContent).toBe('second')
    expect(findChat({ ...inspectorSource, instanceId: 'another-tab' })).toBeUndefined()
    expect(findChat({ ...inspectorSource, bindingGeneration: 2 })).toBeUndefined()
    expect(workbenchInspectorChatRoot(surface, 'second', 'shared', {})).toBeUndefined()
  } finally {
    surface.remove()
  }
})

it('projects the active DSH definition, keeps the saved implementation, and refuses unknown and revoked entries', () => {
  const tabs = registry()
  const bodies = [{ options: { key: preview.id }, module: preview.id }]
  const ctx = { slots: { entriesOfSlot: () => bodies }, sidebarRightTabs: tabs } as unknown as Context
  const open = vi.fn(() => true)
  const removePreview = tabs.register({ ...preview, priority: 'builtin' })
  const [editor] = readWorkbenchSidebarCatalog(ctx)
  expect(editor?.scope).toBe('root')
  expect(getWorkbenchSidebarProjection(editor)?.definition.id).toBe(preview.id)
  expect(routeWorkbenchConversationResource(open, address, undefined, undefined, undefined, undefined, undefined, [editor!])).toBe('handled')
  expect(open).toHaveBeenCalledWith('web-preview', expect.objectContaining({ sidebarEntryId: preview.id, nativeContentId: address }))
  open.mockClear()
  expect(routeWorkbenchConversationResource(open, address, undefined)).toBe('rejected')
  expect(open).not.toHaveBeenCalled()

  const saved = sidebarImplementationState(editor!, { nativeContentId: address })
  const removeOverride = tabs.register({ ...preview, id: 'community-override', priority: 'extension' })
  const undiscoveredOverride = readWorkbenchSidebarCatalog(ctx)
  expect(undiscoveredOverride).toHaveLength(1)
  expect(undiscoveredOverride[0]).toMatchObject({ label: 'community-override', resourceOnly: true })
  expect(undiscoveredOverride[0]?.id).toMatch(/^dsh-sidebar-discovery:/u)
  expect(matchesSidebarImplementation(undefined, saved)).toBe(false)
  expect(getWorkbenchSidebarProjection(editor)?.accepts(address)).toBe(false)
  removeOverride()
  expect(matchesSidebarImplementation(readWorkbenchSidebarCatalog(ctx)[0], saved)).toBe(true)
  removePreview()
  expect(readWorkbenchSidebarCatalog(ctx)).toEqual([])
})

it('normalizes the pinned community registration without modifying the plugin definition', () => {
  const tabs = registry()
  const restore = installWorkbenchWebPreviewRegistration(tabs)
  const legacyDefinition = {
    ...preview,
    patterns: ['dsh-resource://web/[\\s\\S]+'],
    guide: [{ id: 'open', order: 20, title: 'Web preview', description: 'Open a website' }],
  }
  const remove = tabs.register(legacyDefinition as unknown as SidebarRightTabDefinition)
  expect(tabs.candidates(address)[0]?.id).toBe(preview.id)
  expect(tabs.get(preview.kind)?.guide?.[0]?.title()).toBe('Web preview')
  expect(legacyDefinition.guide[0]?.title).toBe('Web preview')
  remove()
  restore()
})

it('repairs a web preview that registered before Bay without losing its original unload callback', () => {
  const tabs = registry()
  const legacyDefinition = {
    ...preview,
    patterns: ['dsh-resource://web/[\\s\\S]+'],
    guide: [{ id: 'open', order: 20, title: 'Web preview', description: 'Open a website' }],
  }
  const remove = tabs.register(legacyDefinition as unknown as SidebarRightTabDefinition)
  const notify = vi.fn()
  const off = tabs.subscribe(notify)
  const restore = installWorkbenchWebPreviewRegistration(tabs)
  expect(notify).toHaveBeenCalledOnce()
  expect(tabs.candidates(address)[0]).toBe(tabs.get(preview.kind))
  expect(tabs.guide().map(entry => [entry.title(), entry.description?.()])).toEqual([['Web preview', 'Open a website']])
  expect(legacyDefinition.guide[0]?.title).toBe('Web preview')
  remove()
  expect(tabs.guide()).toEqual([])
  expect(tabs.candidates(address)).toEqual([])
  off()
  restore()
})

it('routes synchronous web navigation to its own body without intercepting unrelated resources', async () => {
  const native = vi.fn()
  const sidebar = { openResource: native } as unknown as Context['sidebarRight']
  const restore = installWorkbenchWebPreviewNavigation(sidebar)
  const firstOpen = vi.fn()
  const secondOpen = vi.fn()
  const otherAddress = 'dsh-resource://community/items/42'
  const firstBody = document.createElement('div')
  const secondBody = document.createElement('div')
  const outside = document.createElement('button')
  const firstButton = document.createElement('button')
  const secondButton = document.createElement('button')
  firstBody.append(firstButton)
  secondBody.append(secondButton)
  document.body.append(firstBody, secondBody, outside)
  const offFirst = registerWorkbenchWebPreviewOwner(firstBody, { sidebar, open: firstOpen })
  const offSecond = registerWorkbenchWebPreviewOwner(secondBody, { sidebar, open: secondOpen })
  firstButton.onclick = () => {
    sidebar.openResource(address)
    sidebar.openResource(otherAddress)
  }
  secondButton.onclick = () => {
    sidebar.openResource(address)
    void Promise.resolve().then(() => sidebar.openResource(address))
  }
  outside.onclick = () => sidebar.openResource(address)
  try {
    fireEvent.click(firstButton)
    fireEvent.click(secondButton)
    fireEvent.click(outside)
    await waitFor(() => expect(native).toHaveBeenCalledTimes(3))
    expect(native).toHaveBeenNthCalledWith(1, otherAddress, undefined)
    expect(firstOpen).toHaveBeenCalledExactlyOnceWith(address, { kind: 'web-preview', floating: false })
    expect(secondOpen).toHaveBeenCalledExactlyOnceWith(address, { kind: 'web-preview', floating: false })
  } finally {
    offFirst(); offSecond(); restore()
    firstBody.remove(); secondBody.remove(); outside.remove()
  }
  expect(sidebar.openResource).toBe(native)
})

it('discards an expired /side fork while a concurrent request for the same conversation opens its own branch', async () => {
  const tabs = registry()
  tabs.register(sidechat)
  const completions: Array<() => void> = []
  const fork = vi.fn(({ onCreated }: { onCreated(id: string): void }) => new Promise(resolve => {
    const id = 'child-' + completions.length
    completions.push(() => { onCreated(id); resolve(undefined) })
  }))
  const ctx = { sidebarRightTabs: tabs, sessions: { fork, list: { getSnapshot: () => ({ byId: {} }) } } } as unknown as Context
  const keyboard = { snapshot: { draft: '/side', phase: 'plain' }, consumeToken: vi.fn(() => true) }
  const first = { allowed: true, isCurrent: vi.fn(() => true), open: vi.fn() }
  const second = { allowed: true, isCurrent: () => true, open: vi.fn() }
  expect(submitWorkbenchSidechat(ctx, 'same-session' as never, keyboard, () => first)).toBe(true)
  expect(submitWorkbenchSidechat(ctx, 'same-session' as never, keyboard, () => second)).toBe(true)
  first.isCurrent.mockReturnValue(false)
  completions[1]!()
  completions[0]!()
  await waitFor(() => expect(second.open).toHaveBeenCalledExactlyOnceWith('dsh-resource://sidechat/session/child-1'))
  expect(first.open).not.toHaveBeenCalled()
})

it('generates a namespaced native page and keeps it out of the reverse catalog', () => {
  const tabs = registry()
  const bodies: Array<{ options: { key: string; name: string }; component: (props: unknown) => React.ReactNode }> = []
  const slots = {
    inject: (_name: string, apply: () => () => void) => apply(),
    register: (options: { key: string; name: string }, component: (props: unknown) => React.ReactNode) => {
      const entry = { options, component }
      bodies.push(entry)
      return () => { bodies.splice(bodies.indexOf(entry), 1) }
    },
    entriesOfSlot: () => bodies,
  }
  const ctx = { slots, sidebarRightTabs: tabs } as unknown as Context
  const remove = registerWorkbenchSidebarPage(ctx, {
    editorId: 'workbench.help', scope: 'root', label: 'Bay guide', requiredBinding: 'none',
    state: { schemaVersion: 1, maxBytes: 128, restore: 'if-valid', share: 'reference-only' },
    runtime: { background: 'pause', collapsed: 'pause', reacquire: 'on-visible' },
  }, owner => <button onClick={owner.close}>Bay guide</button>)
  try {
    const definition = tabs.get('dsh-bay.inner-page:workbench.help')
    const Icon = definition!.guide![0]!.icon!
    const Title = bodies.find(({ options }) => options.name === 'sidebar.right.pane.tab.title')!.component
    const { container } = render(<>
      <div data-testid="bay-guide-icon"><WorkbenchEditorIcon name="guide" size={16} /></div>
      <div data-testid="dsh-guide-icon"><Icon size={16} /></div>
      <div data-testid="dsh-guide-title"><Title useTabInfo={() => ({ tab: { title: 'Bay guide' } })} /></div>
    </>)
    const bayIcon = screen.getByTestId('bay-guide-icon').querySelector('svg')
    expect(bayIcon).not.toBeNull()
    expect(screen.getByTestId('dsh-guide-icon').querySelector('svg')?.outerHTML).toBe(bayIcon?.outerHTML)
    expect(screen.getByTestId('dsh-guide-title').querySelector('svg')?.outerHTML).toBe(bayIcon?.outerHTML)
    expect(container.textContent).toContain('Bay guide')
    expect(readWorkbenchSidebarCatalog(ctx)).toEqual([])
    const Body = bodies[0]!.component
    const close = vi.fn()
    render(<Body useTabInfo={() => ({ panel: { id: 'native-panel' }, tab: { id: 'native-tab', visible: true, signal: new AbortController().signal, navigation: {}, actions: { close } } })} />)
    fireEvent.click(screen.getByRole('button', { name: 'Bay guide' }))
    expect(close).toHaveBeenCalledOnce()
  } finally { remove() }
  expect(tabs.entries()).toEqual([])
  expect(bodies).toEqual([])
})

it('renders and withdraws arbitrary Bay editors from the live authorized catalog', async () => {
  const tabs = registry()
  const registrants = new Map<string, { options: { id: string }; component: (props: { close(): void }) => React.ReactNode }>()
  const projectedBodies = new Map<string, React.ComponentType<{ useTabInfo: () => object }>>()
  const entries = (slot: string) => slot === 'workbench.editor.root' ? [...registrants.values()] : []
  const slots = {
    entriesOfSlot: entries,
    entries,
    spec: (slot: string) => slot === 'workbench.editor.root' ? { kind: 'list', scope: 'root' } : undefined,
    subscribe: () => () => {},
    getVersion: () => 0,
    inject: (_slot: string, apply: () => () => void) => apply(),
    register: (options: { name: string; key: string }, component: React.ComponentType<{ useTabInfo: () => object }>) => {
      if (options.name === 'sidebar.right.pane.tab') projectedBodies.set(options.key, component)
      return () => { if (options.name === 'sidebar.right.pane.tab') projectedBodies.delete(options.key) }
    },
  }
  const context = { slots, sidebarRightTabs: tabs } as unknown as Context
  const editor = (id: string, requiredBinding: 'none' | 'workspace' = 'none', sidebar = true): WorkbenchEditorCatalogRow => {
    registrants.set(id, { options: { id }, component: ({ close }) => <button onClick={close}>{id}</button> })
    return {
      id, label: id, scope: 'root', declaration: {
        editorId: id, label: id, scope: 'root', requiredBinding, presentation: { sidebar },
        state: { schemaVersion: 1, maxBytes: 128, restore: 'if-valid', share: 'reference-only' },
        runtime: { background: 'pause', collapsed: 'pause', reacquire: 'on-visible' },
      },
    }
  }
  const standalone = editor('community.notes')
  const scoped = editor('community.project', 'workspace')
  const workbenchOnly = editor('community.workbench', 'none', false)
  const resource = editor('community.report')
  resource.resourceOnly = true
  resource.declaration = { ...resource.declaration!, conversationResources: [{
    editorId: resource.id, resourceType: 'report', resourcePatterns: ['dsh-resource://community-report/**'], defaultPlacement: 'new-tab',
  }] }
  let rows = [scoped, workbenchOnly]
  let changed: (() => void) | undefined
  const dispose = installWorkbenchSidebarPages(context, {
    getSnapshot: () => rows,
    subscribe(listener) { changed = listener; return () => { changed = undefined } },
  })
  expect(tabs.entries()).toEqual([])
  rows = [...rows, standalone, resource]
  changed?.()
  const instance = tabs.get('dsh-bay.inner-page:community.notes')
  expect(instance?.guide?.[0]?.title()).toBe(standalone.label)
  const Body = projectedBodies.get(instance!.id)!
  const close = vi.fn()
  const view = render(<Body useTabInfo={() => ({
    panel: { id: 'native-panel' },
    tab: { id: 'native-notes', visible: true, signal: new AbortController().signal, navigation: {}, actions: { close } },
  })} />)
  fireEvent.click(await view.findByRole('button', { name: standalone.label }))
  expect(close).toHaveBeenCalledOnce()
  expect(tabs.candidates('dsh-resource://community-report/monthly')[0]?.id).toBe('dsh-bay.inner-page:community.report')
  expect(tabs.guide().map(entry => entry.providerId)).toEqual([instance?.id])
  changed?.()
  expect(tabs.get(instance!.kind)).toBe(instance)
  rows = [scoped, resource]
  changed?.()
  expect(tabs.get(instance!.kind)).toBeUndefined()
  expect(projectedBodies.has(instance!.id)).toBe(false)
  view.unmount()
  dispose()
  expect(tabs.entries()).toEqual([])
  expect(changed).toBeUndefined()
})

it('adapts Forge and Timeline callbacks without invoking their global sidebar actions', () => {
  const owner = { openResource: vi.fn(), openTab: vi.fn() }
  const globalAction = vi.fn()
  const forge = adaptWorkbenchExperimentalSidebarEntry({
    component: () => null, options: { id: 'change-requests' }, module: '@deepseek-ai/dsh-experimental-client-ui-forge',
    inject: () => ({ viewChanges: globalAction }),
  }, 'conversation.session.panel.section', owner)
  const timeline = adaptWorkbenchExperimentalSidebarEntry({
    component: () => null, options: { key: 'timeline_tasks' }, module: '@deepseek-ai/dsh-timeline',
    inject: () => ({ openTask: globalAction }),
  }, 'tool.call.toolview', owner)
  const forgeFace = forge.inject!('session-A' as never) as { viewChanges(change: { url: string }): void }
  const timelineFace = timeline.inject!() as { openTask(tree: string, task: string): void }
  forgeFace.viewChanges({ url: 'https://example.test/change/2' })
  timelineFace.openTask('tree-A', 'task-A')
  expect(owner.openResource).toHaveBeenCalledExactlyOnceWith('dsh-resource://forge-changes/session-A/change/https%3A%2F%2Fexample.test%2Fchange%2F2')
  expect(owner.openTab).toHaveBeenCalledExactlyOnceWith('timeline', { params: { tree: 'tree-A', task: 'task-A' } })
  expect(globalAction).not.toHaveBeenCalled()
  expect(WORKBENCH_DSH_GENERATION).toBe('0.2.3-alpha.3')
  expect(WORKBENCH_CORE_VERSION).toBeTruthy()
})
