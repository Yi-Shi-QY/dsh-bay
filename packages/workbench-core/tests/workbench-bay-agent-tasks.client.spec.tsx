// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { WorkbenchBayAgentTasks } from '../src/foundation/WorkbenchBayAgentTasks.tsx'
import type { BayAgentControllerSnapshotV1, BayAgentControllerV1 } from '../src/foundation/workbench-bay-agent-work.ts'

afterEach(cleanup)

const emptySnapshot: BayAgentControllerSnapshotV1 = {
  workbenchId: 'wb',
  areas: [{ areaId: 'area-a', label: 'Area A' }],
  workItems: [],
  assignments: [],
  attention: [],
  orchestration: {
    workbenchId: 'wb',
    currentEventSeq: 0,
    activeWorkItems: [],
    activeAssignments: [],
    openAttention: [],
    recentReports: [],
    recentBlockers: [],
    recentDecisions: [],
    recentEvents: [],
  },
}

const controller = (): BayAgentControllerV1 => ({
  runtime: {} as never,
  setWorkbenchId: vi.fn(),
  getSnapshot: () => emptySnapshot,
  subscribe: () => () => {},
  createWorkItem: vi.fn(),
  startWorkItem: vi.fn(),
  retryWorkItem: vi.fn(),
  recoverWorkItem: vi.fn(),
  stopWorkItem: vi.fn(),
  resolveAttention: vi.fn(),
  dismissAttention: vi.fn(),
  listAttention: () => [],
})

function renderTasks(snapshot = emptySnapshot, instance = controller(), openWorker = vi.fn()) {
  render(<WorkbenchBayAgentTasks controller={instance} snapshot={snapshot} workspaces={[]} openWorker={openWorker} />)
  return instance
}

it('renders the work item sidebar when there are no tasks', () => {
  renderTasks()
  expect(screen.getByText('Bay Agent 工作项')).toBeTruthy()
  expect(screen.getByText('还没有工作项')).toBeTruthy()
})

it('opens the assigned Worker conversation and stops the active task', async () => {
  const openWorker = vi.fn()
  const instance = renderTasks({
    ...emptySnapshot,
    workItems: [{ workItemId: 'task-a', workbenchId: 'wb', areaId: 'area-a', objective: 'Collect evidence',
      inputs: [], successCriteria: [], status: 'running', currentAssignmentId: 'assignment-a', createdAt: 1, updatedAt: 1 }],
    assignments: [{ assignmentId: 'assignment-a', workItemId: 'task-a', areaId: 'area-a', runtimeName: 'test',
      workerSessionId: 'worker-a', state: 'running', reportSummary: 'Read the source', createdAt: 1 }],
  }, controller(), openWorker)
  expect(screen.getByText('Collect evidence')).toBeTruthy()
  expect(screen.getByText(/Read the source/)).toBeTruthy()
  fireEvent.click(screen.getByTitle('打开对话'))
  expect(openWorker).toHaveBeenCalledWith('worker-a')
  fireEvent.click(screen.getByTitle('停止'))
  await waitFor(() => expect(instance.stopWorkItem).toHaveBeenCalledWith('task-a'))
})

it('shows a native permission request with an entry to its Worker conversation', () => {
  const openWorker = vi.fn()
  renderTasks({
    ...emptySnapshot,
    assignments: [{ assignmentId: 'assignment-a', workItemId: 'task-a', areaId: 'area-a', runtimeName: 'test',
      workerSessionId: 'worker-a', state: 'running', nativeInputPending: true, createdAt: 1 }],
    attention: [{ attentionId: 'approval', assignmentId: 'assignment-a', workItemId: 'task-a', areaId: 'area-a',
      kind: 'needs_input', question: 'Approve the operation', status: 'open', createdAt: 1 }],
  }, controller(), openWorker)
  expect(screen.getByText('Approve the operation')).toBeTruthy()
  expect(screen.queryByRole('textbox')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '打开 Worker 对话' }))
  expect(openWorker).toHaveBeenCalledWith('worker-a')
})

it('labels tasks awaiting operator confirmation', () => {
  renderTasks({
    ...emptySnapshot,
    workItems: [{ workItemId: 'task-a', workbenchId: 'wb', areaId: 'area-a', objective: 'Review the output',
      inputs: [], successCriteria: [], status: 'needs_input', createdAt: 1, updatedAt: 1 }],
  })
  expect(screen.getByText('待确认')).toBeTruthy()
})

it('keeps multiple attention requests visible and routes a reply to the chosen request', async () => {
  const instance = renderTasks({
    ...emptySnapshot,
    attention: [
      { attentionId: 'first', workItemId: 'task-a', areaId: 'area-a', kind: 'needs_input', question: 'Which draft should I use?', status: 'open', createdAt: 1 },
      { attentionId: 'second', workItemId: 'task-b', areaId: 'area-a', kind: 'needs_input', question: 'What format should I use?', status: 'open', createdAt: 2 },
    ],
  })
  const request = screen.getByText('Which draft should I use?').parentElement!
  expect(screen.getByText('What format should I use?')).toBeTruthy()
  fireEvent.change(within(request).getByRole('textbox'), { target: { value: 'Use the latest draft.' } })
  fireEvent.click(within(request).getByRole('button', { name: '答复并恢复' }))
  await waitFor(() => expect(instance.resolveAttention).toHaveBeenCalledWith('first', 'Use the latest draft.'))
})
