// @vitest-environment jsdom
import React from 'react'
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { WorkbenchEditorOwnerProps } from '../src/client/editor-slots.ts'
import { WorkbenchFrame } from '../src/foundation/WorkbenchFrame.tsx'
import { defaultLayout } from '../src/foundation/model.ts'
import { migrateDocumentV2ToV3 } from '../src/foundation/document-v3.ts'
import { WorkbenchLocaleContext } from '../src/foundation/workbench-locale.ts'
import { createTestWorkbenchLocale } from './workbench-locale-fixture.ts'

afterEach(cleanup)

describe('Prepared native Start through the Frame', () => {
  it('opens a fresh project conversation from the overview and keeps the existing tab', async () => {
    const layout = defaultLayout()
    if (layout.root.kind !== 'group') throw new Error('Expected Area')
    const areaId = layout.root.id
    const binding = { projectId: 'project-a', relativePath: 'app', generation: 1, workspaceId: 'workspace-a' }
    layout.root.project = binding
    layout.root.tabs = [{ id: 'existing', editorId: 'workbench.browser', editorScope: 'root', lastKnownTitle: '浏览器', state: {} }]
    layout.root.activeTabId = 'existing'
    const document = migrateDocumentV2ToV3(layout)
    const settings = { status: 'ready', revision: 1, writable: true, mode: 'host',
      value: { version: 2, layouts: { ungrouped: layout }, invalidLayouts: {}, sessionMarkers: {} } }
    const directory = { activeWorkbenchId: 'bench', openWorkbenchIds: ['bench'],
      rows: [{ workbenchId: 'bench', name: '工作台' }], invalidRows: [], templates: [] }
    const sessions = { ids: ['created'], byId: { created: { id: 'created', displayTitle: '新会话', blank: true, running: false, retainedBy: {} } }, phase: 'ready' }
    const workspaces = { items: [{ workspaceId: 'workspace-a', path: '/app', title: 'App', sessionIds: ['created'] }],
      archivedSessionIds: [], phase: 'ready' }
    const editors = [
      { id: 'workbench.conversation.start', label: '新建对话', scope: 'root' },
      { id: 'workbench.browser', label: '浏览器', scope: 'root' },
    ]
    const selectSession = vi.fn()
    const createWorkspaceSession = vi.fn(async () => ({ target: { workspaceId: 'workspace-a', sessionId: 'created' }, reusedBlank: false }))
    let owner: WorkbenchEditorOwnerProps | undefined
    const view = render(<WorkbenchFrame {...{
      projectNeutral: true, renderSidebar: () => null,
      renderSlot: (_: string, next: WorkbenchEditorOwnerProps, options: { only?: string }) => {
        if (options.only === 'workbench.conversation.start') owner = next
        return <div data-testid={options.only} />
      },
      useSessions: (select: (state: unknown) => unknown) => select(sessions),
      useWorkspaces: (select: (state: unknown) => unknown) => select(workspaces),
      bindLayout: () => () => {}, bindNavigation: () => () => {}, selectSession, createWorkspaceSession,
      settings: { getSnapshot: () => settings, subscribe: () => () => {}, patch: vi.fn(async () => ({ status: 'committed', revision: 2 })) },
      workbenchDirectory: { getSnapshot: () => directory, getDocument: () => document, subscribe: () => () => {},
        getAreaProjects: () => ({ [areaId]: binding }),
        getProjects: () => ({ [binding.projectId]: { ...binding, name: 'App' } }) },
      editorCatalog: { getSnapshot: () => editors, subscribe: () => () => {} },
      sidebarCompatibility: { getSnapshot: () => undefined, subscribe: () => () => {} },
    } as never} />)

    fireEvent.click(view.getByRole('button', { name: '显示项目概览' }))
    fireEvent.click(view.getByRole('button', { name: '新建对话', exact: true }))
    expect(await view.findByTestId('workbench.conversation.start')).toBeTruthy()
    expect(view.container.querySelector('[data-workbench-area-tab="existing"]')).toBeTruthy()
    expect(owner).toMatchObject({ workbenchId: 'bench', areaId, projectId: 'project-a', workspaceId: 'workspace-a' })
    await act(async () => { await owner!.placeConversation!({ workspaceId: owner!.workspaceId!, presentation: 'start' }) })
    expect(createWorkspaceSession).toHaveBeenCalledExactlyOnceWith('workspace-a', expect.objectContaining({ workbenchId: 'bench', areaId }))
    expect(owner?.sessionId).toBe('created')
    expect(selectSession).not.toHaveBeenCalled()
  })

  it('opens and reuses the task Worker conversation in the project area', async () => {
    const layout = defaultLayout()
    if (layout.root.kind !== 'group') throw new Error('Expected Area')
    const areaId = layout.root.id
    const project = { projectId: 'project-a', relativePath: 'app', generation: 1, workspaceId: 'workspace-a', name: 'App' }
    layout.root.project = project
    layout.root.tabs = [{ id: 'existing', editorId: 'workbench.browser', editorScope: 'root', lastKnownTitle: '浏览器', state: {} }]
    layout.root.activeTabId = 'existing'
    const document = migrateDocumentV2ToV3(layout)
    const settings = { status: 'ready', revision: 1, writable: true, mode: 'host',
      value: { version: 2, layouts: { ungrouped: layout }, invalidLayouts: {}, sessionMarkers: {} } }
    const directory = { activeWorkbenchId: 'bench', openWorkbenchIds: ['bench'],
      rows: [{ workbenchId: 'bench', name: '工作台' }], invalidRows: [], templates: [] }
    const worker = { sessionKey: 'worker-key', sessionId: 'worker', projectId: project.projectId, role: 'worker', title: 'Worker' }
    const sessions = { ids: [worker.sessionId], byId: { worker: { id: worker.sessionId, displayTitle: worker.title, blank: false, running: false, retainedBy: {} } },
      current: 'official-current', phase: 'ready' }
    const workspaces = { items: [{ workspaceId: project.workspaceId, path: '/app', title: 'App', sessionIds: [worker.sessionId] }],
      archivedSessionIds: [], phase: 'ready' }
    const snapshot = { workbenchId: 'bench', attention: [],
      workItems: [{ workItemId: 'task', projectId: project.projectId, objective: 'Ship the app', status: 'completed', currentAssignmentId: 'assignment' }],
      assignments: [{ assignmentId: 'assignment', workItemId: 'task', workerSessionId: worker.sessionId }] }
    const editors = [{ id: 'workbench.conversation', label: '对话', scope: 'session' }, { id: 'workbench.browser', label: '浏览器', scope: 'root' }]
    const selectSession = vi.fn()
    const view = render(<WorkbenchFrame {...{
      projectNeutral: true, renderSidebar: () => null,
      renderSlot: (_: string, owner: WorkbenchEditorOwnerProps, options: { only?: string }) =>
        <div data-testid={options.only} data-session={owner.sessionId} data-area={owner.areaId} />,
      useSessions: (select: (state: unknown) => unknown) => select(sessions),
      useWorkspaces: (select: (state: unknown) => unknown) => select(workspaces),
      bindLayout: () => () => {}, bindNavigation: () => () => {}, selectSession,
      settings: { getSnapshot: () => settings, subscribe: () => () => {}, patch: vi.fn(async () => ({ status: 'committed', revision: 2 })) },
      workbenchDirectory: { getSnapshot: () => directory, getDocument: () => document, subscribe: () => () => {},
        getAreaProjects: () => ({ [areaId]: project }), getProjects: () => ({ [project.projectId]: project }), getProjectSessions: () => [worker] },
      editorCatalog: { getSnapshot: () => editors, subscribe: () => () => {} },
      sidebarCompatibility: { getSnapshot: () => undefined, subscribe: () => () => {} },
      bayAgent: { getSnapshot: () => snapshot, subscribe: () => () => {}, setWorkbenchId: () => {} },
    } as never} />)

    for (let visit = 0; visit < 2; visit++) {
      fireEvent.click(view.getByRole('button', { name: '显示项目概览' }))
      fireEvent.click(view.getByRole('button', { name: '查看详情' }))
      const conversation = await view.findByTestId('workbench.conversation')
      expect(conversation.getAttribute('data-session')).toBe(worker.sessionId)
      expect(conversation.getAttribute('data-area')).toBe(areaId)
      expect(view.container.querySelectorAll(`[data-workbench-group="${areaId}"] [data-workbench-area-tab]`)).toHaveLength(2)
    }
    expect(selectSession).not.toHaveBeenCalled()
  })

  it.each(['accept', 'replace'] as const)('keeps one exact tab through preparation and %s', async action => {
    const layout = defaultLayout()
    if (layout.root.kind !== 'group') throw new Error('Expected Area')
    layout.root.project = { relativePath: 'app', generation: 1, workspaceId: 'w' }
    layout.root.tabs = [{
      id: 'native-start', editorId: 'workbench.conversation.start', editorScope: 'root',
      lastKnownTitle: '新建对话', state: {},
    }]
    layout.root.activeTabId = 'native-start'
    const settings = {
      status: 'ready', revision: 1, writable: true, mode: 'host',
      value: { version: 2, layouts: { ungrouped: layout }, invalidLayouts: {}, sessionMarkers: {} },
    }
    const sessions = {
      ids: ['created'], byId: { created: { id: 'created', displayTitle: '新会话', blank: true, running: false, cwd: '/w', retainedBy: {} } },
      current: 'official-current', phase: 'ready',
    }
    const workspaces = {
      items: [{ workspaceId: 'w', path: '/w', title: 'Workspace', sessionIds: ['created'] }],
      archivedSessionIds: [], phase: 'ready',
    }
    const entries = [
      { id: 'workbench.conversation.start', label: '新建对话', scope: 'root' },
      { id: 'workbench.conversation', label: '对话', scope: 'session' },
      { id: 'workbench.browser', label: '浏览器', scope: 'root' },
    ]
    let owner!: WorkbenchEditorOwnerProps
    const selectSession = vi.fn()
    const createWorkspaceSession = vi.fn(async () => ({
      target: { workspaceId: 'w', sessionId: 'created' }, reusedBlank: false,
    }))
    const patch = vi.fn(async () => ({ status: 'committed', revision: 2 }))
    const locale = createTestWorkbenchLocale()
    const view = render(<WorkbenchLocaleContext.Provider value={locale}><WorkbenchFrame {...{
      projectNeutral: true, renderSidebar: () => null,
      renderSlot: (_: string, next: WorkbenchEditorOwnerProps, options: { only?: string }) => {
        owner = next
        return <div data-testid={options.only} />
      },
      useSessions: (select: (state: unknown) => unknown) => select(sessions),
      useWorkspaces: (select: (state: unknown) => unknown) => select(workspaces),
      bindLayout: () => () => {}, bindNavigation: () => () => {}, selectSession, createWorkspaceSession,
      settings: { getSnapshot: () => settings, subscribe: () => () => {}, patch },
      editorCatalog: { getSnapshot: () => entries, subscribe: () => () => {} },
      sidebarCompatibility: { getSnapshot: () => undefined, subscribe: () => () => {} },
    } as never} /></WorkbenchLocaleContext.Provider>)
    expect(owner.workspaceId).toBe('w')
    expect(owner.sessionId).toBeUndefined()
    await act(async () => { await owner.placeConversation!({ workspaceId: 'w', presentation: 'start' }) })
    expect(owner).toMatchObject({
      instanceId: 'native-start', sessionId: 'created', workspaceId: 'w', bindingGeneration: 1,
    })
    expect(view.getByTestId('workbench.conversation.start')).toBeTruthy()
    expect(view.getAllByRole('tab')).toHaveLength(1)
    expect(createWorkspaceSession).toHaveBeenCalledOnce()
    expect(selectSession).not.toHaveBeenCalled()
    const start = view.getByRole('tab', { name: /当前内页：新建对话/ })
    act(() => locale.setLocale('en'))
    expect(view.getByRole('tab', { name: 'Current page: New conversation. Open page actions' })).toBe(start)
    act(() => locale.setLocale('zh'))
    expect(view.getByRole('tab', { name: /当前内页：新建对话/ })).toBe(start)
    expect(owner.sessionId).toBe('created')
    expect(createWorkspaceSession).toHaveBeenCalledOnce()
    const prepared = owner
    if (action === 'replace') {
      const activeTab = view.container.querySelector('[data-workbench-active-tab="true"]')
      expect(activeTab).toBeTruthy()
      fireEvent.click(activeTab!)
      fireEvent.click(await view.findByRole('menuitem', { name: '切换为 浏览器' }))
    }
    act(() => {
      expect(prepared.completePreparedConversation!({
        moduleInstanceId: prepared.instanceId, bindingGeneration: prepared.bindingGeneration!,
        target: { workspaceId: 'w', sessionId: 'created' },
      })).toBe(action === 'accept')
    })
    await waitFor(() => expect(view.getByTestId(action === 'accept' ? 'workbench.conversation' : 'workbench.browser')).toBeTruthy())
    expect(view.getAllByRole('tab')).toHaveLength(1)
    expect(owner.instanceId).toBe('native-start')
    expect(selectSession).not.toHaveBeenCalled()
  })
})
