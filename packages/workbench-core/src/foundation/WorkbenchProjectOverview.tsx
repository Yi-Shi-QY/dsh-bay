import { useEffect, useRef, useState } from 'react'
import { Button, IconAgentPresetOutlineMedium, IconFolderOpenOutlineMedium, Modal } from '@deepseek-ai/dsh-client-ui-primitives'
import { browserSafeUuid } from '../browser-safe-id.ts'
import type { WorkbenchDirectory } from './frame-settings-adapter.ts'
import type { WorkbenchProjectV1, WorkbenchSessionEntryV1 } from '../workbench-directory-contract.ts'
import type { BayAgentControllerV1, BayAgentControllerSnapshotV1, BayAgentWorkItemStatusV1, BayAgentWorkItemV1 } from './workbench-bay-agent-work.ts'
import type { WorkbenchMemoryEntry } from '../workbench-memory-contract.ts'
import { WorkbenchProjectMemoryTimeline } from './WorkbenchProjectMemoryTimeline.tsx'
import { WorkbenchMemoryDialog } from './WorkbenchMemoryDialog.tsx'
import { workbenchAgentPresetLabel } from './agent-preset-label.ts'
import { renderAreaContextMarkdown } from './workbench-context.ts'
import { useWorkbenchLocale, type WorkbenchTranslate } from './workbench-locale.ts'
import type { WorkbenchMessageKey } from './workbench-messages.ts'
import css from './WorkbenchProjectOverview.module.css'
import surface from './WorkbenchProjectSurface.module.css'

const statusKeys: Record<BayAgentWorkItemStatusV1, WorkbenchMessageKey> = {
  proposed: 'task.proposed', queued: 'task.queued', running: 'task.running', waiting: 'task.waiting',
  needs_input: 'task.needs_input', ready: 'task.ready', blocked: 'task.blocked',
  failed: 'task.failed', completed: 'task.completed', stopped: 'task.stopped',
}
const taskLanes: readonly { label: WorkbenchMessageKey; statuses: readonly BayAgentWorkItemStatusV1[] }[] = [
  { label: 'task.todo', statuses: ['proposed', 'queued'] },
  { label: 'task.running', statuses: ['running'] },
  { label: 'task.attention', statuses: ['waiting', 'needs_input', 'blocked', 'failed'] },
  { label: 'task.ready', statuses: ['ready'] },
  { label: 'task.completed', statuses: ['completed', 'stopped'] },
]

function ProjectTaskCard({ item, agent, agentLabel, action, openConversation, t }: {
  item: BayAgentWorkItemV1
  agent: string
  agentLabel: string
  action: { label: string; disabled: boolean; onClick(): void } | undefined
  openConversation: (() => void) | undefined
  t: WorkbenchTranslate
}) {
  const status = t(statusKeys[item.status])
  const actionClass = `${surface.button} ${css.taskAction}`

  return <li className={css.taskCard} data-status={item.status}>
    <details className={css.taskDetails}>
      <summary><span className={css.taskCardTitle} title={item.objective}>{item.objective}</span></summary>
      {item.successCriteria?.length ? <div className={css.taskCriteria}>
        <strong>{t('project.successCriteria')}</strong>
        <ul>{item.successCriteria.map((criterion, index) => <li key={index}>{criterion}</li>)}</ul>
      </div> : null}
    </details>
    <div className={css.taskCardActions}>
      <span className={css.taskStatus} title={status}>{status}</span>
      <span className={css.taskAgent} title={agentLabel}>
        <IconAgentPresetOutlineMedium size={13} aria-hidden="true" />
        <span>{agent}</span>
      </span>
      {action
        ? <Button size="sm" className={`${actionClass} ${css.taskRun}`} disabled={action.disabled} onClick={action.onClick}>{action.label}</Button>
        : openConversation ? <Button size="sm" className={actionClass} onClick={openConversation}>{t('task.viewDetails')}</Button> : null}
    </div>
  </li>
}

/** Project data is independent of this Area; opening the overview never starts a conversation. */
export function WorkbenchProjectOverview({ project, directory, workbenchId, areaId, tasks, controller, onOpenSession, onAddPage, onNewConversation, onEditBackground, writable = true }: {
  project: WorkbenchProjectV1; directory: WorkbenchDirectory; workbenchId: string
  areaId?: string
  tasks?: BayAgentControllerSnapshotV1 | undefined; controller?: BayAgentControllerV1 | undefined
  onOpenSession(session: WorkbenchSessionEntryV1): void; onAddPage(): void
  onNewConversation?: (() => void) | undefined
  onEditBackground?: (() => void) | undefined; writable?: boolean
}) {
  const { t, language } = useWorkbenchLocale()
  const overview = useRef<HTMLElement>(null)
  const [memory, setMemory] = useState<{ entryId?: string }>()
  const [memoryEntries, setMemoryEntries] = useState<WorkbenchMemoryEntry[]>([])
  const [memoryCount, setMemoryCount] = useState<number>()
  const [memoryVersion, setMemoryVersion] = useState(0)
  const [memoryError, setMemoryError] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState<string>()
  const [addingTask, setAddingTask] = useState(false)
  const [taskDraft, setTaskDraft] = useState({ description: '', start: false })
  const [creatingTask, setCreatingTask] = useState(false)
  const [createError, setCreateError] = useState('')
  const [createNotice, setCreateNotice] = useState('')
  const taskRequestId = useRef<string>(undefined)
  const canAddTask = Boolean(writable && areaId && project.workspaceId && controller?.createProjectTask)
  const sessions = directory.getProjectSessions?.(workbenchId, project.projectId) ?? []
  const items = tasks?.workItems.filter(item => item.projectId === project.projectId) ?? []
  const sessionsById = new Map(sessions.filter(session => session.sessionId).map(session => [session.sessionId, session]))
  const assignmentsById = new Map(tasks?.assignments.map(assignment => [assignment.assignmentId, assignment]))
  const agentNames = new Map(tasks?.agentModes?.map(mode => [mode.id, mode.name]))
  const backgroundFacts = [
    { key: 'project.constraints' as const, values: project.context?.human.constraints ?? [] },
    { key: 'project.inputs' as const, values: project.context?.human.inputs ?? [] },
    { key: 'project.successCriteria' as const, values: project.context?.human.successCriteria ?? [] },
  ].filter(fact => fact.values.length > 0)
  const objective = project.context?.human.objective ?? ''
  const hasBackground = Boolean(project.context?.human.objective || project.context?.agent.summary || backgroundFacts.length)
  const memoryCountLabel = memoryCount === undefined ? t(memoryError ? 'project.unavailable' : 'project.reading') : t('project.memoryCount', { count: memoryCount >= 100 ? '100+' : memoryCount })
  useEffect(() => {
    if (!directory.memoryRequest) return
    let live = true
    setMemoryError(false)
    void directory.memoryRequest<WorkbenchMemoryEntry[]>({ action: 'memory-list', workbenchId, projectId: project.projectId })
      .then(rows => {
        if (live) {
          const projectEntries = rows.filter(row => row.projectId === project.projectId)
          setMemoryEntries(projectEntries)
          setMemoryCount(projectEntries.length)
        }
      })
      .catch(() => { if (live) setMemoryError(true) })
    return () => { live = false }
  }, [directory, workbenchId, project.projectId, memoryVersion])
  const runTask = async (id: string, start: boolean) => {
    if (!controller) return
    setBusy(id)
    setError('')
    try {
      if (start) await controller.startWorkItem(id)
      else await controller.recoverWorkItem(id)
    } catch (reason) { setError(String(reason)) }
    finally { setBusy(undefined) }
  }
  const updateTaskDraft = (next: typeof taskDraft) => {
    setTaskDraft(next)
    taskRequestId.current = undefined
    setCreateError('')
  }
  const createTask = async () => {
    const description = taskDraft.description.trim()
    if (!canAddTask || !controller?.createProjectTask || !areaId || !description || creatingTask) return
    const requestId = taskRequestId.current ??= browserSafeUuid()
    setCreatingTask(true)
    setCreateError('')
    setCreateNotice('')
    try {
      const result = await controller.createProjectTask(workbenchId, { areaId, projectId: project.projectId, description, requestId, start: taskDraft.start })
      setAddingTask(false)
      updateTaskDraft({ description: '', start: false })
      if (result.startError) setCreateNotice(t('task.createdStartFailed', { reason: result.startError }))
      else setCreateNotice(t(result.item.status === 'queued' ? 'task.createdQueued' : result.item.status === 'proposed' ? 'task.createdTodo' : 'task.createdStarted'))
    } catch (reason) { setCreateError(reason instanceof Error ? reason.message : String(reason)) }
    finally { setCreatingTask(false) }
  }
  const showSection = (section: 'background' | 'conversations' | 'tasks') => {
    overview.current?.querySelector(`[data-section="${section}"]`)?.scrollIntoView({ block: 'start' })
  }
  return <section ref={overview} className={`${surface.surface} ${css.overview}`} aria-label={t('project.overview')}>
    <header className={css.header}>
      <div className={css.headerCopy}>
        <h2>{project.name}</h2>
        <p className={css.path}><IconFolderOpenOutlineMedium size={13} />{project.relativePath}</p>
      </div>
      <Button size="sm" className={surface.button} disabled={!writable} onClick={onAddPage}>{t('project.openPage')}</Button>
    </header>
    <div className={css.summary} aria-label={t('project.summary')}>
      <button type="button" className={css.summaryCard} onClick={() => showSection('conversations')}>
        <span>{t('project.conversations')}</span>
        <strong>{sessions.length}</strong>
      </button>
      <button type="button" className={css.summaryCard} onClick={() => showSection('tasks')}>
        <span>{t('project.tasks')}</span>
        <strong>{items.length}</strong>
      </button>
      <button type="button" className={css.summaryCard} onClick={() => showSection('background')}>
        <span>{t('project.background')}</span>
        <strong>{t(hasBackground ? 'project.configured' : 'project.notConfigured')}</strong>
      </button>
      <button type="button" className={css.summaryCard} disabled={!directory.memoryRequest} onClick={() => setMemory({})}>
        <span>{t('project.memory')}</span>
        <strong>{memoryCountLabel}</strong>
      </button>
    </div>

    <div className={css.sectionGrid}>
      <section className={css.section} data-section="background">
        <div className={css.sectionHeader}>
          <h3>{t('project.background')}</h3>
          <Button size="sm" className={surface.button} disabled={!writable || !onEditBackground} onClick={onEditBackground}>{t('action.edit')}</Button>
        </div>
        <p className={objective ? css.background : css.emptyState}>{objective || t(backgroundFacts.length ? 'project.noObjective' : 'project.noBackground')}</p>
        {backgroundFacts.length ? <dl className={css.contextFacts}>{backgroundFacts.map(fact => <div key={fact.key}><dt>{t(fact.key)}</dt><dd>{fact.values.join(' · ')}</dd></div>)}</dl> : null}
        {project.context?.agent.summary ? <div className={css.agentNote}><span>{t('project.agentSummary')}</span><p>{project.context.agent.summary}</p></div> : null}
        {project.contextCandidates?.length ? <details className={css.legacyContext}><summary>{t('project.legacyContext', { count: project.contextCandidates.length })}</summary>{project.contextCandidates.map(row => <article key={row.areaId}><small>{t('project.sourceArea', { id: row.areaId })}</small><pre>{renderAreaContextMarkdown(row.context)}</pre></article>)}</details> : null}
      </section>

      <section className={css.section} data-section="memory">
        <div className={css.sectionHeader}>
          <h3>{t('project.memory')}</h3>
          <Button size="sm" className={surface.button} disabled={!directory.memoryRequest} onClick={() => setMemory({})}>{t(writable ? 'action.manage' : 'memory.openRecord')}</Button>
        </div>
        {memoryEntries.length > 0 ? <WorkbenchProjectMemoryTimeline entries={memoryEntries} maxVisible={5} onViewAll={() => setMemory({})} onOpenEntry={entryId => setMemory({ entryId })} />
          : <p className={css.emptyState}>{memoryCount === undefined ? t(memoryError ? 'project.memoryFailed' : 'project.memoryReading') : t('project.noMemories')}</p>}
      </section>
    </div>

    <section className={css.section} data-section="conversations">
      <div className={css.sectionHeader}>
        <h3>{t('project.conversations')} <span className={css.count}>{sessions.length}</span></h3>
        <Button size="sm" variant="primary" className={`${surface.button} ${surface.primary}`} disabled={!writable || !onNewConversation} onClick={onNewConversation}>{t('editor.workbench.conversation.start')}</Button>
      </div>
      {sessions.length ? <ul className={css.conversationList}>{sessions.map(session => {
        const title = session.title || t('editor.workbench.conversation')
        return <li key={session.sessionKey}>
          <button type="button" className={css.conversationRow} disabled={!writable || !session.sessionId}
            onClick={() => onOpenSession(session)} title={title}>
            <span className={css.conversationTitle}>{title}</span>
            <span className={css.conversationMeta}>{[session.agentPreset, session.role === 'worker' ? t('project.worker') : undefined].filter(Boolean).join(' · ')}</span>
            <span className={css.conversationAction} aria-hidden="true">{t('action.open')}</span>
          </button>
        </li>
      })}</ul> : <p className={css.emptyState}>{t('project.noConversations')}</p>}
    </section>
    <section className={css.section} data-section="tasks">
      <div className={css.sectionHeader}>
        <h3>{t('project.tasks')} <span className={css.count}>{items.length}</span></h3>
        {tasks && canAddTask ? <Button size="sm" variant="primary" className={`${surface.button} ${surface.primary}`}
          onClick={() => setAddingTask(true)}>{t('task.addTodo')}</Button> : null}
      </div>
      {tasks ? <div className={css.taskBoard} role="region" aria-label={t('project.tasks')}>
        {taskLanes.map(lane => {
          const laneItems = items.filter(item => lane.statuses.includes(item.status))
          return <section key={lane.label} className={css.taskLane} aria-label={t(lane.label)}>
            <div className={css.taskLaneHeader}>
              <h4>{t(lane.label)} <span className={css.count}>{laneItems.length}</span></h4>
            </div>
            {laneItems.length ? <ul className={css.taskCards} aria-label={t(lane.label)} tabIndex={0}>
              {laneItems.map(item => {
                const assignment = item.currentAssignmentId ? assignmentsById.get(item.currentAssignmentId) : undefined
                const workerSessionId = assignment?.workItemId === item.workItemId
                  ? assignment.workerSessionId ?? assignment.sessionId
                  : undefined
                const workerSession = workerSessionId ? sessionsById.get(workerSessionId) : undefined
                const preset = workerSession?.agentPreset || item.agentPreset
                  || (workerSessionId && assignment?.runtimeName === 'dsh-session-controller' ? 'standard' : undefined)
                const agent = preset ? agentNames.get(preset) || (language && language !== 'zh' ? preset : workbenchAgentPresetLabel(preset)) : undefined
                const planned = !workerSessionId && (item.status === 'proposed' || item.status === 'queued')
                const agentLabel = agent
                  ? t(workerSessionId ? 'task.assignedAgent' : planned ? 'task.plannedAgent' : 'task.configuredAgent', { agent })
                  : t(planned ? 'task.unassignedAgent' : 'task.unknownAgent')
                const start = item.status === 'proposed'
                const pending = busy === item.workItemId
                const action = writable && controller && !['running', 'queued', 'completed', 'ready'].includes(item.status)
                  ? {
                      label: t(start ? (pending ? 'task.starting' : 'task.start') : (pending ? 'project.resumingTask' : 'project.resumeTask')),
                      disabled: busy !== undefined,
                      onClick: () => { void runTask(item.workItemId, start) },
                    }
                  : undefined
                return <ProjectTaskCard key={item.workItemId} item={item} agent={agent ?? agentLabel} agentLabel={agentLabel} action={action}
                  openConversation={writable && workerSession ? () => onOpenSession(workerSession) : undefined} t={t} />
              })}
            </ul> : <p className={css.taskLaneEmpty}>{t('project.noTasksInColumn')}</p>}
          </section>
        })}
      </div> : <p className={css.emptyState}>{t('project.tasksOffline')}</p>}
      {createNotice ? <p className={css.taskNotice} role="status">{createNotice}</p> : null}
    </section>
    {addingTask ? <Modal open title={t('task.addTodo')} closeLabel={t('action.close')} description={project.name}
      className={`${surface.surface} ${css.taskDialog}`} onClose={() => { if (!creatingTask) setAddingTask(false) }}>
      <form className={css.taskForm} onSubmit={event => { event.preventDefault(); void createTask() }}>
        <label className={css.taskDescription}>{t('task.describeGoal')}
          <textarea rows={3} maxLength={500} required data-modal-autofocus disabled={creatingTask}
            placeholder={t('task.describeGoalExample')} value={taskDraft.description}
            onChange={event => updateTaskDraft({ ...taskDraft, description: event.target.value })} />
        </label>
        <label className={css.taskStartOption}>
          <input type="checkbox" checked={taskDraft.start} disabled={creatingTask}
            onChange={event => updateTaskDraft({ ...taskDraft, start: event.target.checked })} />
          {t('task.startOnCreate')}
        </label>
        {createError ? <p className={css.taskCreateError} role="alert">{createError}</p> : null}
        <div className={css.taskDialogActions}>
          <Button type="button" size="sm" className={surface.button} disabled={creatingTask} onClick={() => setAddingTask(false)}>{t('action.cancel')}</Button>
          <Button type="submit" size="sm" variant="primary" className={`${surface.button} ${surface.primary}`}
            disabled={creatingTask || !taskDraft.description.trim() || !canAddTask}>
            {t(creatingTask ? 'task.preparingTodo' : taskDraft.start ? 'task.createAndStart' : 'task.createTodo')}
          </Button>
        </div>
      </form>
    </Modal> : null}
    {error ? <p className={css.error} role="alert">{error}</p> : null}
    {memory && directory.memoryRequest ? <WorkbenchMemoryDialog key={project.projectId} directory={directory} workbenchId={workbenchId}
      projectId={project.projectId} projectName={project.name} {...(memory.entryId ? { initialEntryId: memory.entryId } : {})}
      writable={writable} onClose={() => setMemory(undefined)}
      onMemoryChange={() => setMemoryVersion(version => version + 1)} /> : null}
  </section>
}
