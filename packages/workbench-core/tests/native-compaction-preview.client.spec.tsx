// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SessionProviderComponent } from '@deepseek-ai/dsh-client-ui-slots'
import type { SidebarRightTabInfo } from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import { createWorkbenchNativeAreaSlotRenderer } from '../src/client/native-area-slot-renderer.tsx'

const summaryKey = '@deepseek-ai/dsh-client-ui-sidebar-documentpreview/compaction'
const nodeSlot = 'conversation.chat.node'
const tabSlot = 'sidebar.right.pane.tab'
const childAddress = { parentSessionId: 'parent', childSessionId: 'child', mode: 'continuable' }

function source<T>(value: T) {
  return { getSnapshot: () => value, subscribe: () => () => {} }
}

function history(text: string, seq = 17) {
  return { ok: true, value: { records: [{ event: { type: 'compaction/summary', seq, data: { summary: [{ type: 'text', text }] } } }] } }
}

function setup(summaryAvailable = true) {
  const nativeOpen = vi.fn()
  const routeResource = vi.fn()
  const events = vi.fn<(request: { address: { kind: string }; throughSeq: number; maxMessages: number }, signal: AbortSignal) => Promise<unknown>>()
  const result = vi.fn()
  const row = (key: string) => ({
    options: { key },
    inject: () => ({ openCompaction: nativeOpen }),
    component: ({ openCompaction }: { openCompaction: (seq: number, signal: AbortSignal) => Promise<string | null> }) =>
      <button onClick={() => { void openCompaction(17, new AbortController().signal).then(result) }}>{key}</button>,
  })
  const entries = {
    [nodeSlot]: [row('manual-compaction'), row('compaction')],
    [tabSlot]: summaryAvailable ? [{
      options: { key: summaryKey },
      component: ({ useTabInfo }: { useTabInfo: () => SidebarRightTabInfo }) => {
        const { tab } = useTabInfo()
        return <article>{(tab.navigation.params as { summaryMarkdown: string }).summaryMarkdown}</article>
      },
    }] : [],
    'test.child': [{
      options: { id: 'nested-conversation' },
      children: { [nodeSlot]: { kind: 'keyed', scope: 'session' } },
      component: ({ SessionProvider, renderSlot }: { SessionProvider: SessionProviderComponent; renderSlot: (key: string, props: object, options: { entryKey: string }) => React.ReactNode }) =>
        <SessionProvider session={{ sessionId: 'child' } as never}>{renderSlot(nodeSlot, {}, { entryKey: 'compaction' })}</SessionProvider>,
    }],
  }
  const entriesOf = (name: keyof typeof entries) => entries[name] ?? []
  const context = {
    slots: {
      spec: (name: string) => name === 'test.child' ? { kind: 'single', scope: 'session' }
        : name === nodeSlot || name === tabSlot ? { kind: 'keyed', scope: 'session' } : undefined,
      entries: entriesOf, entriesOfSlot: entriesOf, subscribe: () => () => {}, getVersion: () => 0,
      _host: {
        root: source({ hooks: {}, keyedHooks: {}, props: {} }),
        scope: () => ({ bindingSource: (reference: { sessionId: string }) => source({ key: reference.sessionId, hooks: {}, keyedHooks: {}, props: {} }) }),
      },
    },
    sessions: { subagentAddress: (id: string) => id === 'child' ? childAddress : undefined },
    remote: { session: { events } },
  } as never
  const renderer = createWorkbenchNativeAreaSlotRenderer(context, 'parent', {}, {
    sessionReference: { sessionId: 'parent' } as never,
    scopeKey: 'test-area', enableCompactionPreview: true, onOpenResource: routeResource,
  })
  const view = (visible = true) => <>
    {renderer.render(nodeSlot, {}, { entryKey: 'manual-compaction' })}
    {renderer.render('test.child', {})}
    {renderer.renderCompactionPreview(visible)}
  </>
  return { renderer, view, nativeOpen, events, result, routeResource }
}

describe('Area-local compaction previews', () => {
  afterEach(cleanup)

  it('routes native manual and automatic rows to their own history, even at the same sequence', async () => {
    const { renderer, view, events, nativeOpen, routeResource } = setup()
    events.mockImplementation(async ({ address }) => history(address.kind === 'session' ? 'Parent summary' : 'Child summary'))
    render(view())
    fireEvent.click(screen.getByRole('button', { name: 'manual-compaction' }))
    expect(await screen.findByText('Parent summary')).toBeTruthy()
    expect(events).toHaveBeenNthCalledWith(1, { address: { kind: 'session', sessionId: 'parent' }, throughSeq: 17, maxMessages: 1 }, expect.any(AbortSignal))
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '关闭' }))
    fireEvent.click(screen.getByRole('button', { name: 'compaction' }))
    expect(await screen.findByText('Child summary')).toBeTruthy()
    expect(screen.queryByText('Parent summary')).toBeNull()
    expect(events).toHaveBeenNthCalledWith(2, { address: { kind: 'subagent', ...childAddress }, throughSeq: 17, maxMessages: 1 }, expect.any(AbortSignal))
    expect(nativeOpen).not.toHaveBeenCalled()
    expect(routeResource).not.toHaveBeenCalled()
    act(() => renderer.dispose())
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it.each(['missing', 'denied', 'rejected', 'no-body'] as const)('reports %s on the native row, without a preview', async (failure) => {
    const { renderer, view, events, result, nativeOpen } = setup(failure !== 'no-body')
    if (failure === 'missing') events.mockResolvedValue(history('Wrong sequence', 16))
    else if (failure === 'rejected') events.mockRejectedValue(new Error('offline'))
    else events.mockResolvedValue({ ok: false })
    render(view())
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'manual-compaction' })) })
    expect(result).toHaveBeenCalledWith(failure === 'missing' ? '找不到此压缩摘要。' : '无法读取或预览此压缩摘要。')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(nativeOpen).not.toHaveBeenCalled()
    if (failure === 'no-body') expect(events).not.toHaveBeenCalled()
    renderer.dispose()
  })

  it.each(['close', 'hide', 'dispose'] as const)('discards a delayed result on %s', async (action) => {
    const { renderer, view, events } = setup()
    const response = Promise.withResolvers<unknown>()
    events.mockReturnValue(response.promise)
    const mounted = render(view())
    fireEvent.click(screen.getByRole('button', { name: 'compaction' }))
    const dialog = screen.getByRole('dialog')
    if (action === 'close') fireEvent.click(within(dialog).getByRole('button', { name: '关闭' }))
    else if (action === 'hide') mounted.rerender(view(false))
    else act(() => renderer.dispose())
    expect(events.mock.calls[0]?.[1].aborted).toBe(true)
    await act(async () => { response.resolve(history('Late summary')) })
    if (action === 'hide') mounted.rerender(view())
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.queryByText('Late summary')).toBeNull()
    renderer.dispose()
  })
})
