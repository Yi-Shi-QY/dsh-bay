// @vitest-environment jsdom
import { cleanup, fireEvent, render, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { WorkbenchProjectOverview } from '../src/foundation/WorkbenchProjectOverview.tsx'
import { WorkbenchMemoryDialog } from '../src/foundation/WorkbenchMemoryDialog.tsx'
import type { WorkbenchDirectory } from '../src/foundation/frame-settings-adapter.ts'
import type { WorkbenchProjectV1, WorkbenchSessionEntryV1 } from '../src/workbench-directory-contract.ts'
import type { WorkbenchMemoryEntry, WorkbenchMemoryWrite } from '../src/workbench-memory-contract.ts'

afterEach(cleanup)

it('keeps project background, memory, sessions and resumable tasks available in the overview', async () => {
  const entry: WorkbenchMemoryEntry = {
    id: 'm1', revision: 1, title: 'Decision', summary: 'Keep the public API stable', projectId: 'project-1',
    verification: 'verified', environmentDependent: false,
    source: { kind: 'user', reference: 'project-review', description: 'Project review' },
    updatedAt: Date.now(), author: 'human', removed: false, sha256: '0'.repeat(64),
  }
  const memoryRequest = vi.fn(async ({ action, page }: Record<string, unknown>) =>
    action === 'memory-read' ? { entry, body: 'Design rationale' } : page ? { entries: [entry], pendingCount: 0 } : [entry])
  const session: WorkbenchSessionEntryV1 = { sessionKey: 's1', sessionId: 'session-1', role: 'user', projectId: 'project-1', relativePath: 'projects/app', title: 'Implementation', agentPreset: 'standard', createdAt: 1 }
  const worker: WorkbenchSessionEntryV1 = { ...session, sessionKey: 's2', sessionId: 'worker-1', role: 'worker', title: 'Worker conversation', agentPreset: 'outreach' }
  const directory = {
    memoryRequest,
    getProjectSessions: () => [session, worker],
  } as unknown as WorkbenchDirectory
  const project = {
    projectId: 'project-1', workspaceId: 'workspace-1', relativePath: 'projects/app', name: 'App', generation: 1,
    context: { human: { objective: 'Ship the app', constraints: ['Keep API stable'], inputs: ['Design system'], successCriteria: ['All tests pass'] }, agent: { summary: 'API work is complete' } },
  } as unknown as WorkbenchProjectV1
  const onEditBackground = vi.fn(), onAddPage = vi.fn(), onOpenSession = vi.fn(), onNewConversation = vi.fn()
  const recoverWorkItem = vi.fn(async () => {})
  const view = render(<WorkbenchProjectOverview project={project} directory={directory} workbenchId="workbench-1"
    tasks={{
      workItems: [
        { workItemId: 'task-1', projectId: 'project-1', objective: 'Finish UI', status: 'waiting', agentPreset: 'standard', currentAssignmentId: 'assignment-current' },
        { workItemId: 'task-2', projectId: 'project-1', objective: 'Review scope', status: 'queued', agentPreset: 'creator', successCriteria: ['Confirm the delivery boundaries'] },
        { workItemId: 'task-3', projectId: 'project-1', objective: 'Plan next step', status: 'proposed' },
        { workItemId: 'task-4', projectId: 'project-1', objective: 'Legacy task', status: 'completed' },
        { workItemId: 'task-5', projectId: 'project-1', objective: 'Shipped changes', status: 'completed', currentAssignmentId: 'assignment-finished' },
      ],
      assignments: [
        { assignmentId: 'assignment-old', workItemId: 'task-1', workerSessionId: 'session-1' },
        { assignmentId: 'assignment-current', workItemId: 'task-1', workerSessionId: 'worker-1' },
        { assignmentId: 'assignment-finished', workItemId: 'task-5', sessionId: 'worker-1' },
      ],
      agentModes: [{ id: 'outreach', name: 'OpenReach Agent' }],
    } as never}
    controller={{ recoverWorkItem } as never} onOpenSession={onOpenSession} onAddPage={onAddPage} onNewConversation={onNewConversation} onEditBackground={onEditBackground} />)

  expect(view.getByText('Ship the app')).toBeTruthy()
  expect(view.getByText('Keep API stable')).toBeTruthy()
  expect(view.getByText('Design system')).toBeTruthy()
  expect(view.getByText('All tests pass')).toBeTruthy()
  expect(view.getByText('API work is complete')).toBeTruthy()
  fireEvent.click(view.getByRole('button', { name: '编辑' }))
  expect(onEditBackground).toHaveBeenCalledOnce()

  await waitFor(() => expect(view.getByText('1 条')).toBeTruthy())
  expect(memoryRequest).toHaveBeenCalledWith({ action: 'memory-list', workbenchId: 'workbench-1', projectId: 'project-1' })
  expect(view.getByText('Decision')).toBeTruthy()
  expect(view.getByText('Project review')).toBeTruthy()
  fireEvent.click(view.getByRole('button', { name: /管理/ }))
  const memoryDialog = await view.findByRole('dialog', { name: '项目记忆' })
  expect(await within(memoryDialog).findByRole('button', { name: /Decision/ })).toBeTruthy()
  fireEvent.keyDown(memoryDialog, { key: 'Escape' })
  await waitFor(() => expect(view.queryByRole('dialog')).toBeNull())
  fireEvent.click(view.getByRole('button', { name: 'Decision', exact: true }))
  const shortcutDialog = await view.findByRole('dialog', { name: '项目记忆' })
  expect(await within(shortcutDialog).findByText('Design rationale')).toBeTruthy()
  fireEvent.keyDown(shortcutDialog, { key: 'Escape' })
  await waitFor(() => expect(view.queryByRole('dialog')).toBeNull())

  fireEvent.click(view.getByRole('button', { name: /Implementation/ }))
  expect(onOpenSession).toHaveBeenCalledExactlyOnceWith(session)
  fireEvent.click(view.getByRole('button', { name: '新建对话' }))
  expect(onNewConversation).toHaveBeenCalledOnce()
  expect(onAddPage).not.toHaveBeenCalled()
  fireEvent.click(view.getByRole('button', { name: '打开内页' }))
  expect(onAddPage).toHaveBeenCalledOnce()
  const board = within(view.getByRole('region', { name: '项目任务' }))
  expect(board.getAllByRole('region').map(lane => lane.getAttribute('aria-label'))).toEqual(['待办', '执行中', '需要处理', '待验收', '已完成'])
  expect(within(board.getByRole('region', { name: '待验收' })).getByText('暂无')).toBeTruthy()
  const attentionLane = within(board.getByRole('region', { name: '需要处理' }))
  expect(attentionLane.getByText('Finish UI')).toBeTruthy()
  expect(attentionLane.getByTitle('Agent · OpenReach Agent').textContent).toBe('OpenReach Agent')
  const todoLane = within(board.getByRole('region', { name: '待办' }))
  expect(todoLane.getByTitle('计划使用 · 创造模式').textContent).toBe('创造模式')
  expect(todoLane.getByText('未分配 Agent')).toBeTruthy()
  const completedLane = within(board.getByRole('region', { name: '已完成' }))
  expect(completedLane.getByText('未记录 Agent')).toBeTruthy()
  expect(todoLane.queryByRole('button', { name: '查看详情' })).toBeNull()
  const details = todoLane.getByText('Review scope').closest('details')!
  fireEvent.click(todoLane.getByText('Review scope'))
  expect(details.open).toBe(true)
  const viewDetails = completedLane.getByRole('button', { name: '查看详情' })
  fireEvent.click(viewDetails)
  expect(onOpenSession).toHaveBeenCalledTimes(2)
  expect(onOpenSession).toHaveBeenLastCalledWith(worker)
  expect(viewDetails.closest('li')?.querySelector('details')?.open).toBe(false)
  fireEvent.click(attentionLane.getByRole('button', { name: '继续任务' }))
  await waitFor(() => expect(recoverWorkItem).toHaveBeenCalledExactlyOnceWith('task-1'))
})

it('creates project to-dos by default, preserves the request for retry, and offers immediate execution', async () => {
  const project = { projectId: 'project-1', workspaceId: 'workspace-1', relativePath: 'app', name: 'App', generation: 1 } as WorkbenchProjectV1
  const createProjectTask = vi.fn()
    .mockRejectedValueOnce(new Error('Bay Agent unavailable'))
    .mockResolvedValueOnce({ item: { status: 'proposed' } })
    .mockResolvedValueOnce({ item: { status: 'queued' } })
  const startWorkItem = vi.fn(async () => {})
  const view = render(<WorkbenchProjectOverview project={project} directory={{} as WorkbenchDirectory}
    workbenchId="wb" areaId="area-1" onAddPage={vi.fn()} onOpenSession={vi.fn()}
    tasks={{ workItems: [{ workItemId: 'existing-task', projectId: 'project-1', objective: 'Existing task', status: 'proposed' }],
      assignments: [] } as never} controller={{ createProjectTask, startWorkItem } as never} />)
  const lane = within(view.getByRole('region', { name: '待办' }))
  const tasksHeading = view.getByRole('heading', { name: /^项目任务/ })
  const addTodo = within(tasksHeading.parentElement!).getByRole('button', { name: '添加待办' })
  expect(lane.queryByRole('button', { name: '添加待办' })).toBeNull()
  fireEvent.click(lane.getByRole('button', { name: '开始', exact: true }))
  expect(startWorkItem).toHaveBeenCalledWith('existing-task')
  fireEvent.click(addTodo)
  const dialog = within(view.getByRole('dialog', { name: '添加待办' }))
  const input = dialog.getByRole<HTMLTextAreaElement>('textbox')
  const start = dialog.getByRole<HTMLInputElement>('checkbox')
  expect(start.checked).toBe(false)
  fireEvent.change(input, { target: { value: 'Compare quotes' } })
  fireEvent.click(dialog.getByRole('button', { name: '创建待办' }))
  expect((await dialog.findByRole('alert')).textContent).toBe('Bay Agent unavailable')
  expect(input.value).toBe('Compare quotes')
  expect(createProjectTask).toHaveBeenCalledWith('wb', expect.objectContaining({
    areaId: 'area-1', projectId: 'project-1', description: 'Compare quotes', start: false,
  }))
  fireEvent.click(dialog.getByRole('button', { name: '创建待办' }))
  expect(await view.findByText('待办已创建。')).toBeTruthy()
  expect(createProjectTask.mock.calls[1]).toEqual(createProjectTask.mock.calls[0])
  fireEvent.click(addTodo)
  const nextDialog = within(view.getByRole('dialog', { name: '添加待办' }))
  fireEvent.change(nextDialog.getByRole('textbox'), { target: { value: 'Review the delivery plan' } })
  fireEvent.click(nextDialog.getByRole('checkbox'))
  fireEvent.click(nextDialog.getByRole('button', { name: '创建并开始' }))
  expect(await view.findByText('任务已创建并加入执行队列。')).toBeTruthy()
  expect(createProjectTask.mock.calls[2]?.[1]).toMatchObject({ description: 'Review the delivery plan', start: true })
})

it('preserves the browse search and resumes reviewing the newest revision after a conflict', async () => {
  const source = { kind: 'task', reference: 'task-1', description: 'Worker research' } as const
  const makeEntry = (id: string, title: string, verification: WorkbenchMemoryEntry['verification']): WorkbenchMemoryEntry => ({
    id, title, verification, revision: 1, summary: '', projectId: 'project-1', source, author: 'worker',
    environmentDependent: true, removed: false, updatedAt: 1, sha256: '0'.repeat(64),
  })
  const rows = [
    { entry: makeEntry('a', 'Existing decision', 'verified'), body: 'Current decision' },
    { entry: makeEntry('b', 'Worker finding', 'candidate'), body: 'Original finding' },
    { entry: makeEntry('c', 'Next finding', 'needs-revalidation'), body: 'More evidence' },
  ]
  const writes: WorkbenchMemoryWrite[] = []
  const memoryRequest = vi.fn(async (request: Record<string, unknown>) => {
    if (request.action === 'memory-read') return structuredClone(rows.find(row => row.entry.id === request.id))
    if (request.action === 'memory-write') {
      const write = request.entry as WorkbenchMemoryWrite
      writes.push(write)
      const row = rows.find(item => item.entry.id === write.id)!
      if (writes.length === 1) {
        row.entry = { ...row.entry, revision: 2 }
        row.body = 'New finding while the owner was reading'
        return { status: 'conflict', actualRevision: 2 }
      }
      row.entry = { ...row.entry, revision: row.entry.revision + 1, verification: 'verified' }
      return structuredClone({ status: 'committed', ...row })
    }
    const pendingCount = rows.filter(row => row.entry.verification !== 'verified').length
    return { pendingCount, entries: rows.map(row => row.entry).filter(row =>
      (!request.review || row.verification !== 'verified') && row.title.includes(String(request.query))) }
  })
  const view = render(<WorkbenchMemoryDialog directory={{ memoryRequest } as unknown as WorkbenchDirectory}
    workbenchId="wb" projectId="project-1" onClose={vi.fn()} />)
  const search = view.getByLabelText('搜索记忆') as HTMLInputElement
  fireEvent.change(search, { target: { value: 'Existing' } })
  expect(await view.findByText('Current decision')).toBeTruthy()
  expect(view.queryByLabelText('正文')).toBeNull()

  fireEvent.click(await view.findByRole('button', { name: /待审核.*2/ }))
  expect(await view.findByText('Original finding')).toBeTruthy()
  expect(search.value).toBe('')
  fireEvent.click(view.getByRole('button', { name: '稍后审核' }))
  expect(await view.findByText('More evidence')).toBeTruthy()
  fireEvent.click(view.getByRole('button', { name: /Worker finding/ }))
  expect(await view.findByText('Original finding')).toBeTruthy()
  fireEvent.click(await view.findByRole('button', { name: '核验并查看下一条' }))
  expect(await view.findByText('New finding while the owner was reading')).toBeTruthy()
  expect(view.getByRole('status').textContent).toContain('请阅读当前版本')
  expect(writes).toEqual([expect.objectContaining({ id: 'b', expectedRevision: 1, body: 'Original finding', source })])

  fireEvent.click(await view.findByRole('button', { name: '核验并查看下一条' }))
  expect(await view.findByText('More evidence')).toBeTruthy()
  expect(await view.findByRole('button', { name: /待审核.*1/ })).toBeTruthy()
  expect(writes[1]).toMatchObject({ id: 'b', expectedRevision: 2, source, verification: 'verified', environmentDependent: true, body: 'New finding while the owner was reading' })
  fireEvent.click(view.getByRole('button', { name: '全部' }))
  expect(search.value).toBe('Existing')
  expect(await view.findByText('Current decision')).toBeTruthy()
})
