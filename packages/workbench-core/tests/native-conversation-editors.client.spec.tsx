// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createElement, StrictMode, useState, type ComponentType } from 'react'
import { createWorkbenchOfficialAreaEditors } from '../src/client/official-area-editors.tsx'
import { WorkbenchLocaleContext } from '../src/foundation/workbench-locale.ts'
import { createTestWorkbenchLocale } from './workbench-locale-fixture.ts'

function nativeConversationContext(options: {
  readonly onOfficialWorkspaceOpen: () => void
  readonly injectArgs: unknown[][]
  readonly onHeaderAction?: () => void
  readonly adoptDraft?: (sessionId: string) => void
}) {
  const headerEntry = {
    options: { id: 'native-conversation-header' },
    component: () => createElement('header', { 'data-testid': 'native-conversation-header' },
      createElement('button', { type: 'button', onClick: options.onHeaderAction, 'aria-label': 'DSH header action' }, 'Native action')),
  }
  const factory = {
      name: 'conversation.content',
      scope: 'session-maybe',
      slots: { widthControls: { scope: 'root' } },
      component: (props: { readonly onWorkspaceSelected: (workspaceId: string, adopt: (sessionId: string) => void) => Promise<void>; readonly useFactorySlot?: (name: string, fallback: ComponentType<Record<string, unknown>>) => ComponentType<Record<string, unknown>>; readonly sessionId?: string; readonly phase?: string }) => {
      const [revision, setRevision] = useState(0)
      const NativeView = props.useFactorySlot?.('widthControls', () => null) ?? (() => null)
      return <div data-native-session-id={props.sessionId}
        data-native-phase={props.phase} data-native-render-revision={revision}>
        <p data-testid="native-transcript" data-native-session-id={props.sessionId}>{props.sessionId}</p>
        <NativeView />
        <button type="button" onClick={() => { setRevision(value => value + 1); void props.onWorkspaceSelected('workspace-native', options.adoptDraft ?? (() => {})).catch(() => {}) }}>
          选择工作区
        </button>
        <button type="button" aria-label="原生 Agent 模式" />
        <textarea aria-label="原生 Composer" data-native-session-id={props.sessionId} />
      </div>
    },
    inject: (...args: never[]) => {
      options.injectArgs.push(args)
      return { selectWorkspace: options.onOfficialWorkspaceOpen }
    },
  }
  const source = <T,>(value: T) => ({ getSnapshot: () => value, subscribe: () => () => {} })
  const conversationSnapshot = source({ views: {}, activeTargets: new Set<string>() })
  const slots = {
    spec: (name: string) => name === 'conversation.content'
      ? { kind: 'single', scope: 'session-maybe' }
      : name === 'conversation.header' ? { kind: 'single', scope: 'root' } : undefined,
    entries: (name: string) => name === 'conversation.header' ? [headerEntry] : [],
    entriesOfSlot: (name: string) => name === 'conversation.header' ? [headerEntry] : [],
    subscribe: () => () => {},
    getVersion: () => 0,
    factory: (name: string) => name === 'conversation.content' ? factory : undefined,
    factoryVersion: () => 1,
    subscribeFactory: () => () => {},
    isFactoryLive: () => true,
  }
  return {
    resources: { source: () => source(undefined) },
    uiConversation: { binding: () => ({ snapshot: conversationSnapshot }) },
    slots,
    locale: undefined,
  } as never
}

describe('Core native Conversation editors', () => {
  afterEach(() => cleanup())

  it('checks drafts through the injected root service, not the unprivileged retained Session context', async () => {
    const scopedContext = new Proxy({}, { get(_target, key) { if (key === 'conversation') throw new Error('cannot get property without inject'); return undefined } })
    const input = { draft: '', attachmentIds: [] as string[] }
    const forSession = vi.fn(() => ({ state: { getSnapshot: () => input, subscribe: () => () => {} } }))
    const ctx = nativeConversationContext({ onOfficialWorkspaceOpen: vi.fn(), injectArgs: [] }) as unknown as Record<string, unknown>
    ctx.conversation = { input: { for: forSession } }
    const sessionSnapshot = { blank: false, running: false, promptAttempted: false, awaitingFirstTurn: false, openState: 'open' }
    ctx.sessions = { retain: () => ({
      sessionId: 'guarded-session', ready: Promise.resolve(), release: vi.fn(),
      binding: { ctx: scopedContext, session: {
        getSnapshot: () => sessionSnapshot,
        subscribe: () => () => {},
      } },
    }) }
    let guard: (() => boolean | Promise<boolean>) | undefined
    const Conversation = createWorkbenchOfficialAreaEditors(ctx as never).conversation as unknown as ComponentType<Record<string, unknown>>
    const confirm = vi.spyOn(globalThis, 'confirm').mockReturnValue(false)
    try {
      render(createElement(Conversation, {
        instanceId: 'guarded', areaId: 'guarded-area', areaClaim: 'guarded-claim', sessionId: 'guarded-session',
        state: {}, setState: vi.fn(), close: vi.fn(), focus: vi.fn(),
        registerCloseGuard: (next: typeof guard) => { guard = next; return () => { guard = undefined } },
      }))
      await waitFor(() => expect(guard).toBeTypeOf('function'))
      expect(await guard!()).toBe(true)
      expect(forSession).toHaveBeenCalledWith(scopedContext)
      expect(confirm).not.toHaveBeenCalled()
      input.draft = 'unsent draft'
      expect(await guard!()).toBe(false)
      confirm.mockReturnValue(true)
      expect(await guard!()).toBe(true)
      input.draft = ''; input.attachmentIds = ['attachment']
      confirm.mockReturnValue(false)
      expect(await guard!()).toBe(false)
    } finally { confirm.mockRestore() }
  })

  it('renders the DSH Conversation Factory without a Workbench-owned Composer', () => {
    const editors = createWorkbenchOfficialAreaEditors(nativeConversationContext({
      onOfficialWorkspaceOpen: vi.fn(), injectArgs: [],
    }))
    render(createElement(editors.start as unknown as ComponentType<Record<string, unknown>>, {
      instanceId: 'start-test', areaId: 'area-test', state: {}, setState: vi.fn(), close: vi.fn(), focus: vi.fn(),
      placeConversation: vi.fn(() => Promise.resolve({ workspaceId: 'workspace-test', sessionId: 'session-test' })),
    }))
    expect(screen.getByRole('button', { name: '选择工作区' })).toBeTruthy()
    expect(screen.getByRole('button', { name: /Agent/ })).toBeTruthy()
    expect(screen.getByRole('textbox', { name: /Composer/ })).toBeTruthy()
    expect(screen.getByText('选择工作区').parentElement?.getAttribute('data-native-phase')).toBe('hero')
    expect(screen.getByText('选择工作区').parentElement?.getAttribute('data-native-session-id')).toBeNull()
    expect(screen.queryByTestId('workbench-start-composer')).toBeNull()
    expect(screen.queryByLabelText('新建对话消息')).toBeNull()
  })

  it('renders and activates the native Conversation header inside the bound Area', async () => {
    const onHeaderAction = vi.fn()
    const sessionSnapshot = { blank: false, running: false, promptAttempted: false, awaitingFirstTurn: false, openState: 'open' }
    const session = {
      getSnapshot: () => sessionSnapshot,
      subscribe: () => () => {},
    }
    const reference = {
      sessionId: 'session-with-header',
      binding: { session },
      ready: Promise.resolve(),
      release: vi.fn(),
    }
    const ctx = nativeConversationContext({
      onOfficialWorkspaceOpen: vi.fn(), injectArgs: [], onHeaderAction,
    }) as unknown as { sessions: { retain: ReturnType<typeof vi.fn> } }
    ctx.sessions = { retain: vi.fn(() => reference) }
    const editors = createWorkbenchOfficialAreaEditors(ctx as never)
    const Conversation = editors.conversation as unknown as ComponentType<Record<string, unknown>>
    render(createElement(Conversation, {
      instanceId: 'conversation-header-test', areaId: 'area-header-test', areaClaim: 'claim-header-test',
      sessionId: 'session-with-header', state: {}, setState: vi.fn(), close: vi.fn(), focus: vi.fn(),
    }))

    const action = await screen.findByRole('button', { name: 'DSH header action' })
    expect(action.closest('[data-testid="native-conversation-header"]')).not.toBeNull()
    fireEvent.click(action)
    expect(onHeaderAction).toHaveBeenCalledOnce()
  })

  it('keeps parallel Workbench Conversations bound when the official DSH main Session changes', async () => {
    const createReference = (sessionId: string) => {
      const sessionSnapshot = { blank: false, running: false, promptAttempted: false, awaitingFirstTurn: false, openState: 'open' }
      const session = {
        getSnapshot: () => sessionSnapshot,
        subscribe: () => () => {},
      }
      const binding = { key: sessionId, ctx: {}, hooks: {}, keyedHooks: {}, props: { sessionId }, session }
      return { sessionId, binding, ready: Promise.resolve(), release: vi.fn() }
    }
    const references = new Map(['area-session-a', 'area-session-b', 'official-session-c'].map(sessionId => [sessionId, createReference(sessionId)]))
    const sourceForBinding = <T,>(value: T) => ({ getSnapshot: () => value, subscribe: () => () => {} })
    const bindingSources = new WeakMap<object, ReturnType<typeof sourceForBinding>>()
    for (const reference of references.values()) {
      bindingSources.set(reference, sourceForBinding({ ...reference.binding, ctx: reference.binding.ctx }))
    }
    let officialMainSessionId = 'area-session-a'
    const mainSessionSource = {
      getSnapshot: () => {
        const reference = references.get(officialMainSessionId)!
        return bindingSources.get(reference)!.getSnapshot()
      },
      subscribe: () => () => {},
    }
    const ctx = nativeConversationContext({ onOfficialWorkspaceOpen: vi.fn(), injectArgs: [] }) as unknown as {
      sessions: { retain: ReturnType<typeof vi.fn> }
      slots: { _host?: { root: { getSnapshot: () => unknown }; scope: (name: string) => unknown } }
    }
    ctx.sessions = { retain: vi.fn((sessionId: string) => references.get(sessionId)) }
    ctx.slots._host = {
      root: { getSnapshot: () => ({ key: undefined, hooks: {}, keyedHooks: {}, props: {} }) },
      scope: name => name === 'session' ? {
        bindingSource: (reference?: object) => reference === undefined
          ? mainSessionSource
          : bindingSources.get(reference) ?? mainSessionSource,
      } : undefined,
    }
    const editors = createWorkbenchOfficialAreaEditors(ctx as never)
    const Conversation = editors.conversation as unknown as ComponentType<Record<string, unknown>>
    const renderAreas = () => <>
      <output data-testid="official-main-session">{officialMainSessionId}</output>
      <Conversation instanceId="area-a" areaId="area-a" areaClaim="claim-a" sessionId="area-session-a" state={{}} setState={vi.fn()} close={vi.fn()} focus={vi.fn()} />
      <Conversation instanceId="area-b" areaId="area-b" areaClaim="claim-b" sessionId="area-session-b" state={{}} setState={vi.fn()} close={vi.fn()} focus={vi.fn()} />
    </>
    const view = render(renderAreas())

    await waitFor(() => expect(screen.getAllByTestId('native-transcript')).toHaveLength(2))
    const assertAreaBindings = () => {
      const areas = [...view.container.querySelectorAll('[data-workbench-native-conversation="chat"]')]
      expect(areas.map(area => area.getAttribute('data-workbench-session-id'))).toEqual(['area-session-a', 'area-session-b'])
      expect(areas.map(area => area.querySelector('[data-testid="native-transcript"]')?.getAttribute('data-native-session-id'))).toEqual(['area-session-a', 'area-session-b'])
      expect(areas.map(area => area.querySelector('textarea')?.getAttribute('data-native-session-id'))).toEqual(['area-session-a', 'area-session-b'])
    }
    assertAreaBindings()

    officialMainSessionId = 'official-session-c'
    view.rerender(renderAreas())

    expect(screen.getByTestId('official-main-session').textContent).toBe('official-session-c')
    expect((mainSessionSource.getSnapshot() as { props: { sessionId: string } }).props.sessionId).toBe('official-session-c')
    assertAreaBindings()
    expect(ctx.sessions.retain).toHaveBeenCalledTimes(2)
    expect(ctx.sessions.retain).toHaveBeenNthCalledWith(1, 'area-session-a', expect.objectContaining({
      source: 'workbenchArea', facets: { conversation: true },
    }))
    expect(ctx.sessions.retain).toHaveBeenNthCalledWith(2, 'area-session-b', expect.objectContaining({
      source: 'workbenchArea', facets: { conversation: true },
    }))
  })

  it('uses the shared transition while history settles without remounting the native Composer', async () => {
    let snapshot = { blank: true, running: false, promptAttempted: false, awaitingFirstTurn: false, openState: 'loading' }
    const listeners = new Set<() => void>()
    const reference = {
      sessionId: 'loading-history', ready: Promise.resolve(), release: vi.fn(),
      binding: { session: { getSnapshot: () => snapshot, subscribe: (listener: () => void) => { listeners.add(listener); return () => listeners.delete(listener) } } },
    }
    const ctx = nativeConversationContext({ onOfficialWorkspaceOpen: vi.fn(), injectArgs: [] }) as unknown as { sessions: { retain: ReturnType<typeof vi.fn> } }
    ctx.sessions = { retain: vi.fn(() => reference) }
    const Conversation = createWorkbenchOfficialAreaEditors(ctx as never).conversation as unknown as ComponentType<Record<string, unknown>>
    const view = render(createElement(Conversation, { instanceId: 'loading-history-tab', areaId: 'loading-history-area', areaClaim: 'loading-history-claim', sessionId: 'loading-history', state: {}, setState: vi.fn(), close: vi.fn(), focus: vi.fn() }))
    expect(screen.getByRole('status', { name: '正在加载对话…' })).toBeTruthy()
    await waitFor(() => expect(view.container.querySelector('[data-native-phase="settling"]')).not.toBeNull())
    const composer = view.container.querySelector('textarea')!
    expect(screen.queryByRole('textbox', { name: '原生 Composer' })).toBeNull()
    act(() => { snapshot = { ...snapshot, blank: false, openState: 'open' }; listeners.forEach(listener => listener()) })
    expect(screen.queryByRole('status', { name: '正在加载对话…' })).toBeNull()
    expect(screen.getByRole('textbox', { name: '原生 Composer' })).toBe(composer)
    fireEvent.change(composer, { target: { value: '继续原有对话' } })
    expect(composer.value).toBe('继续原有对话')
    expect(ctx.sessions.retain).toHaveBeenCalledOnce()
    expect(reference.release).not.toHaveBeenCalled()
  })

  it('routes each Start picker to its own Area placement without opening the official Session', async () => {
    const onOfficialWorkspaceOpen = vi.fn()
    const injectArgs: unknown[][] = []
    const editors = createWorkbenchOfficialAreaEditors(nativeConversationContext({ onOfficialWorkspaceOpen, injectArgs }))
    const placeA = vi.fn(() => Promise.resolve({ workspaceId: 'workspace-area-a', sessionId: 'session-a' }))
    const placeB = vi.fn(() => Promise.resolve({ workspaceId: 'workspace-area-b', sessionId: 'session-b' }))
    const owner = (areaId: string, placeConversation: typeof placeA) => ({
      instanceId: `start-${areaId}`,
      areaId,
      state: {},
      setState: vi.fn(),
      close: vi.fn(),
      focus: vi.fn(),
      placeConversation,
    })

    const Start = editors.start as unknown as ComponentType<Record<string, unknown>>
    render(<>
      {createElement(Start, owner('area-a', placeA))}
      {createElement(Start, owner('area-b', placeB))}
    </>)

    const buttons = screen.getAllByRole('button', { name: '选择工作区' })
    expect(buttons).toHaveLength(2)
    expect(injectArgs).toEqual([[undefined], [undefined]])

    fireEvent.click(buttons[0]!)
    await waitFor(() => expect(placeA).toHaveBeenCalledWith({ workspaceId: 'workspace-native', presentation: 'start' }))
    expect(placeB).not.toHaveBeenCalled()
    expect(onOfficialWorkspaceOpen).not.toHaveBeenCalled()

    fireEvent.click(buttons[1]!)
    await waitFor(() => expect(placeB).toHaveBeenCalledWith({ workspaceId: 'workspace-native', presentation: 'start' }))
    expect(onOfficialWorkspaceOpen).not.toHaveBeenCalled()
  })

  it('automatically inherits the Area project once, including under StrictMode', async () => {
    const editors = createWorkbenchOfficialAreaEditors(nativeConversationContext({
      onOfficialWorkspaceOpen: vi.fn(), injectArgs: [],
    }))
    const placeConversation = vi.fn(() => Promise.resolve({ workspaceId: 'workspace-area', sessionId: 'session-area' }))
    const Start = editors.start as unknown as ComponentType<Record<string, unknown>>

    render(<StrictMode><Start
      instanceId="start-area-project"
      areaId="area-project"
      presentation="area"
      workspaceId="workspace-area"
      state={{}}
      setState={vi.fn()}
      close={vi.fn()}
      focus={vi.fn()}
      placeConversation={placeConversation}
    /></StrictMode>)

    await waitFor(() => expect(placeConversation).toHaveBeenCalledWith({
      workspaceId: 'workspace-area', presentation: 'start',
    }))
    expect(placeConversation).toHaveBeenCalledOnce()
  })

  it('keeps automatic project inheritance retryable after a placement failure', async () => {
    const editors = createWorkbenchOfficialAreaEditors(nativeConversationContext({
      onOfficialWorkspaceOpen: vi.fn(), injectArgs: [],
    }))
    const placeConversation = vi.fn(async () => { throw new Error('host unavailable') })
    const Start = editors.start as unknown as ComponentType<Record<string, unknown>>
    const locale = createTestWorkbenchLocale()

    render(<WorkbenchLocaleContext.Provider value={locale}><Start
      instanceId="start-area-project-failure"
      areaId="area-project-failure"
      presentation="area"
      workspaceId="workspace-area"
      state={{}}
      setState={vi.fn()}
      close={vi.fn()}
      focus={vi.fn()}
      placeConversation={placeConversation}
    /></WorkbenchLocaleContext.Provider>)

    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('\u65e0\u6cd5\u51c6\u5907\u6b64\u5de5\u4f5c\u533a\u5bf9\u8bdd'))
    act(() => locale.setLocale('en'))
    expect(screen.getByRole('alert').textContent).toContain('Could not prepare a conversation in this workspace.')
    expect(screen.getByRole('button', { name: 'Start a conversation in this project' })).toBeTruthy()
    act(() => locale.setLocale('zh'))
    expect(placeConversation).toHaveBeenCalledOnce()
    fireEvent.click(screen.getByRole('button', { name: /区域项目.*新建对话/ }))
    await waitFor(() => expect(placeConversation).toHaveBeenCalledTimes(2))
  })

  it('does not automatically place a floating Start surface into its project', async () => {
    const editors = createWorkbenchOfficialAreaEditors(nativeConversationContext({
      onOfficialWorkspaceOpen: vi.fn(), injectArgs: [],
    }))
    const placeConversation = vi.fn(() => Promise.resolve({ workspaceId: 'workspace-floating', sessionId: 'session-floating' }))
    const Start = editors.start as unknown as ComponentType<Record<string, unknown>>

    render(<Start
      instanceId="start-floating-project"
      areaId="area-floating-project"
      presentation="floating"
      workspaceId="workspace-floating"
      state={{}}
      setState={vi.fn()}
      close={vi.fn()}
      focus={vi.fn()}
      placeConversation={placeConversation}
    />)

    await act(async () => { await Promise.resolve() })
    expect(placeConversation).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: /区域项目.*新建对话/ }))
    await waitFor(() => expect(placeConversation).toHaveBeenCalledWith({
      workspaceId: 'workspace-floating', presentation: 'start',
    }))
  })

  it('coalesces repeated native Workspace picks into one Area binding request', async () => {
    const onOfficialWorkspaceOpen = vi.fn()
    const injectArgs: unknown[][] = []
    const editors = createWorkbenchOfficialAreaEditors(nativeConversationContext({ onOfficialWorkspaceOpen, injectArgs }))
    let resolvePlacement: ((value: { workspaceId: string; sessionId: string }) => void) | undefined
    const placeConversation = vi.fn(() => new Promise<{ workspaceId: string; sessionId: string }>(resolve => { resolvePlacement = resolve }))
    const Start = editors.start as unknown as ComponentType<Record<string, unknown>>
    render(createElement(Start, {
      instanceId: 'start-busy', areaId: 'area-busy', state: {}, setState: vi.fn(), close: vi.fn(), focus: vi.fn(), placeConversation,
    }))

    const button = screen.getByRole('button', { name: '选择工作区' })
    fireEvent.click(button)
    fireEvent.click(button)
    expect(placeConversation).toHaveBeenCalledTimes(1)
    resolvePlacement?.({ workspaceId: 'workspace-native', sessionId: 'session-busy' })
    await waitFor(() => expect(placeConversation).toHaveBeenCalledTimes(1))
  })

  it('keeps the Start surface recoverable when Workbench placement fails', async () => {
    const editors = createWorkbenchOfficialAreaEditors(nativeConversationContext({
      onOfficialWorkspaceOpen: vi.fn(), injectArgs: [],
    }))
    const placeConversation = vi.fn(async () => { throw new Error('host unavailable') })
    const Start = editors.start as unknown as ComponentType<Record<string, unknown>>
    render(createElement(Start, {
      instanceId: 'start-failed', areaId: 'area-failed', state: {}, setState: vi.fn(), close: vi.fn(), focus: vi.fn(), placeConversation,
    }))

    fireEvent.click(screen.getByRole('button', { name: '选择工作区' }))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('\u65e0\u6cd5\u51c6\u5907\u6b64\u5de5\u4f5c\u533a\u5bf9\u8bdd'))
    expect(screen.queryByTestId('workbench-start-composer')).toBeNull()
    expect(screen.getByRole('button', { name: '选择工作区' })).toBeTruthy()
  })

  it.each(['accepted', 'rejected', 'closed'] as const)('promotes only an accepted prompt from a live Start (%s)', async outcome => {
    let snapshot = { blank: true, running: false, promptAttempted: false, awaitingFirstTurn: false }
    const listeners = new Set<() => void>()
    const session = {
      getSnapshot: () => snapshot,
      subscribe: (listener: () => void) => { listeners.add(listener); return () => listeners.delete(listener) },
    }
    const reference = {
      sessionId: 'session-prepared',
      binding: { session },
      ready: Promise.resolve(),
      release: vi.fn(),
    }
    const ctx = nativeConversationContext({ onOfficialWorkspaceOpen: vi.fn(), injectArgs: [] }) as unknown as {
      sessions: { retain: ReturnType<typeof vi.fn> }
    }
    ctx.sessions = { retain: vi.fn(() => reference) }
    const completePreparedConversation = vi.fn(() => true)
    const editors = createWorkbenchOfficialAreaEditors(ctx as never)
    const Start = editors.start as unknown as ComponentType<Record<string, unknown>>
    const view = render(createElement(Start, {
      instanceId: 'prepared-start', areaId: 'area-prepared', areaClaim: 'claim-1',
      sessionId: 'session-prepared', workspaceId: 'workspace-prepared', bindingGeneration: 4,
      state: {}, setState: vi.fn(), close: vi.fn(), focus: vi.fn(),
      placeConversation: vi.fn(), completePreparedConversation,
    }))

    await waitFor(() => expect(document.querySelector('[data-workbench-prepared-session="session-prepared"]')).not.toBeNull())
    expect(screen.getByRole('button', { name: /Agent/ })).toBeTruthy()
    expect(screen.getByRole('textbox', { name: /Composer/ })).toBeTruthy()
    expect(completePreparedConversation).not.toHaveBeenCalled()

    // Starting a send or awaiting turn/start alone is not native acceptance.
    act(() => {
      snapshot = { ...snapshot, promptAttempted: true, awaitingFirstTurn: true }
      for (const listener of listeners) listener()
    })
    expect(completePreparedConversation).not.toHaveBeenCalled()
    if (outcome === 'closed') view.unmount()
    act(() => {
      snapshot = { ...snapshot, blank: outcome === 'rejected' }
      for (const listener of listeners) listener()
    })
    if (outcome !== 'accepted') {
      expect(completePreparedConversation).not.toHaveBeenCalled()
      if (outcome === 'closed') {
        expect(reference.release).toHaveBeenCalledOnce()
        expect(listeners.size).toBe(0)
      }
      return
    }
    await waitFor(() => expect(completePreparedConversation).toHaveBeenCalledWith({
      moduleInstanceId: 'prepared-start',
      bindingGeneration: 4,
      target: { sessionId: 'session-prepared', workspaceId: 'workspace-prepared' },
    }))
    expect(completePreparedConversation).toHaveBeenCalledOnce()
    act(() => {
      snapshot = { ...snapshot, running: true }
      for (const listener of listeners) listener()
    })
    expect(completePreparedConversation).toHaveBeenCalledOnce()
  })

  it('keeps the native Factory live across React StrictMode effect replay', async () => {
    const editors = createWorkbenchOfficialAreaEditors(nativeConversationContext({
      onOfficialWorkspaceOpen: vi.fn(), injectArgs: [],
    }))
    const placeConversation = vi.fn(() => Promise.resolve({ workspaceId: 'workspace-strict', sessionId: 'session-strict' }))
    const Start = editors.start as unknown as ComponentType<Record<string, unknown>>
    const errors: unknown[] = []
    const originalError = console.error
    console.error = (...args: unknown[]) => { errors.push(args) }
    try {
      render(<StrictMode><Start instanceId="strict-start" areaId="strict-area" state={{}} setState={vi.fn()} close={vi.fn()} focus={vi.fn()} placeConversation={placeConversation} /></StrictMode>)
      fireEvent.click(screen.getByRole('button', { name: '选择工作区' }))
      await waitFor(() => expect(placeConversation).toHaveBeenCalledTimes(1))
      expect(errors.flat().some(value => String(value).includes('disposed Factory'))).toBe(false)
    } finally {
      console.error = originalError
    }
  })

  it('preserves placement error feedback after StrictMode effect replay', async () => {
    const editors = createWorkbenchOfficialAreaEditors(nativeConversationContext({
      onOfficialWorkspaceOpen: vi.fn(), injectArgs: [],
    }))
    const placeConversation = vi.fn(async () => { throw new Error('host unavailable') })
    const Start = editors.start as unknown as ComponentType<Record<string, unknown>>
    render(<StrictMode><Start instanceId="strict-failure" areaId="strict-area" state={{}} setState={vi.fn()} close={vi.fn()} focus={vi.fn()} placeConversation={placeConversation} /></StrictMode>)
    fireEvent.click(screen.getByRole('button', { name: '选择工作区' }))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('\u65e0\u6cd5\u51c6\u5907\u6b64\u5de5\u4f5c\u533a\u5bf9\u8bdd'))
    fireEvent.click(screen.getByRole('button', { name: '选择工作区' }))
    await waitFor(() => expect(placeConversation).toHaveBeenCalledTimes(2))
  })

  it('keeps a bound Conversation Factory live across StrictMode effect replay', async () => {
    const sessionSnapshot = { blank: false, running: false, promptAttempted: false, awaitingFirstTurn: false, openState: 'open' }
    const session = {
      getSnapshot: () => sessionSnapshot,
      subscribe: () => () => {},
    }
    const reference = {
      sessionId: 'session-bound',
      binding: { session },
      ready: Promise.resolve(),
      release: vi.fn(),
    }
    const ctx = nativeConversationContext({ onOfficialWorkspaceOpen: vi.fn(), injectArgs: [] }) as unknown as {
      sessions: { retain: ReturnType<typeof vi.fn> }
    }
    const retain = vi.fn(() => reference)
    ctx.sessions = { retain }
    const editors = createWorkbenchOfficialAreaEditors(ctx as never)
    const Conversation = editors.conversation as unknown as ComponentType<Record<string, unknown>>
    const errors: unknown[] = []
    const originalError = console.error
    console.error = (...args: unknown[]) => { errors.push(args) }
    try {
      const view = render(<StrictMode><Conversation
        instanceId="bound-strict"
        areaId="bound-area"
        areaClaim="claim-bound"
        sessionId="session-bound"
        state={{}}
        setState={vi.fn()}
        close={vi.fn()}
        focus={vi.fn()}
      /></StrictMode>)
      expect(retain).toHaveBeenCalled()
      await waitFor(() => expect(screen.getByRole('textbox', { name: /Composer/ })).toBeTruthy())
      expect(errors.flat().some(value => String(value).includes('disposed Factory'))).toBe(false)

      // A second Workbench mount must receive a fresh Factory binding. The
      // scoped renderer cache is global by definition, so reusing the
      // original DSH definition here would keep the first, disposed host.
      view.unmount()
      await act(async () => { await Promise.resolve() })
      render(<StrictMode><Conversation
        instanceId="bound-strict-again"
        areaId="bound-area"
        areaClaim="claim-bound"
        sessionId="session-bound"
        state={{}}
        setState={vi.fn()}
        close={vi.fn()}
        focus={vi.fn()}
      /></StrictMode>)
      await waitFor(() => expect(screen.getByRole('textbox', { name: /Composer/ })).toBeTruthy())
      expect(document.querySelector('[data-factory-error]')).toBeNull()
      expect(errors.flat().some(value => String(value).includes('disposed Factory'))).toBe(false)
    } finally {
      console.error = originalError
    }
  })

  it('keeps a bound Conversation renderer stable when host callbacks change identity', async () => {
    const sessionSnapshot = { blank: false, running: false, promptAttempted: false, awaitingFirstTurn: false, openState: 'open' }
    const session = {
      getSnapshot: () => sessionSnapshot,
      subscribe: () => () => {},
    }
    const reference = {
      sessionId: 'session-callback-churn',
      binding: { session },
      ready: Promise.resolve(),
      release: vi.fn(),
    }
    const ctx = nativeConversationContext({ onOfficialWorkspaceOpen: vi.fn(), injectArgs: [] }) as unknown as {
      sessions: { retain: ReturnType<typeof vi.fn> }
    }
    ctx.sessions = { retain: vi.fn(() => reference) }
    const editors = createWorkbenchOfficialAreaEditors(ctx as never)
    const Conversation = editors.conversation as unknown as ComponentType<Record<string, unknown>>
    const errors: unknown[] = []
    const originalError = console.error
    console.error = (...args: unknown[]) => { errors.push(args) }
    try {
      const view = render(<Conversation
        instanceId="callback-churn"
        areaId="callback-area"
        areaClaim="callback-claim"
        sessionId="session-callback-churn"
        state={{}}
        setState={vi.fn()}
        close={vi.fn()}
        focus={vi.fn()}
        openNativeTab={vi.fn()}
      />)
      await waitFor(() => expect(screen.getByRole('textbox', { name: /Composer/ })).toBeTruthy())
      view.rerender(<Conversation
        instanceId="callback-churn"
        areaId="callback-area"
        areaClaim="callback-claim"
        sessionId="session-callback-churn"
        state={{}}
        setState={vi.fn()}
        close={vi.fn()}
        focus={vi.fn()}
        openNativeTab={vi.fn()}
      />)
      await act(async () => { await Promise.resolve() })
      expect(errors.flat().some(value => String(value).includes('disposed Factory'))).toBe(false)
    } finally {
      console.error = originalError
    }
  })
})
