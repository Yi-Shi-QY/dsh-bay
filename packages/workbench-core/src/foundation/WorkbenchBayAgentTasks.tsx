import { useWorkbenchLocale } from './workbench-locale.ts'
import { useState } from 'react'
import type { BayAgentControllerSnapshotV1, BayAgentControllerV1 } from './workbench-bay-agent-work.ts'
import css from './WorkbenchBayAgentTasks.module.css'

const STATUS_ICON: Record<string, string> = {
  queued: '⏸', running: '⟳', waiting: '⏳', needs_input: '❓',
  ready: '✓', blocked: '⛔', failed: '✕', completed: '✓', stopped: '—', proposed: '·',
}

/** Left-hand agent sidebar: vertical task list + attention queue.
 *  Always rendered inside the Bay Agent tab (conversation is on the right). */
export function WorkbenchBayAgentTasks({ controller, snapshot, workspaces, openWorker }: {
  controller: BayAgentControllerV1
  snapshot: BayAgentControllerSnapshotV1
  workspaces: readonly { workspaceId: string; title?: string; path?: string }[]
  openWorker: (sessionId: string) => void
}) {
  const { t } = useWorkbenchLocale()
  const [answers, setAnswers] = useState<Record<string, string>>({})
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const run = async (op: () => Promise<unknown>) => {
    if (pending) return; setPending(true); setError('')
    try { await op() } catch (e) { setError(String(e)) } finally { setPending(false) }
  }
  const attention = snapshot.attention.filter(r => r.status === 'open')
  const items = snapshot.workItems
  const empty = attention.length === 0 && items.length === 0 && !snapshot.error

  return <div className={css.sidebar}>
    <header className={css.sidebarHeader}>
      <strong>{t('workspace.bayAgentWorkItems')}</strong>
      <span className={css.sidebarCount}>{items.filter(r => ['queued', 'running', 'waiting'].includes(r.status)).length}</span>
    </header>
    {error || snapshot.error ? <p role="alert" className={css.error}>{error || snapshot.error}</p> : null}
    {empty ? <p className={css.sidebarEmpty}>{t('workspace.noWorkItemsYet')}</p> : null}
    {attention.length > 0 ? <section className={css.attentionSection} aria-label={t('workspace.itemsNeedingAttention')}>
      {attention.map(row => {
        const asgn = snapshot.assignments.find(a => a.assignmentId === row.assignmentId)
        return <div key={row.attentionId} className={css.attentionItem}>
          <p className={css.attentionQ}>{row.question}</p>
          {asgn?.workerSessionId ? <button className={css.ghostBtn} onClick={() => openWorker(asgn.workerSessionId!)}>{t('workspace.openWorkerConversation')}</button> : null}
          {asgn?.nativeInputPending
            ? <small className={css.hint}>{t('workspace.respondToPermissionRequestsAndQuestionsIn')}</small>
            : <form className={css.replyForm} onSubmit={e => { e.preventDefault(); void run(() => controller.resolveAttention(row.attentionId, answers[row.attentionId])) }}>
                <input className={css.input} value={answers[row.attentionId] ?? ''} aria-label={t('workspace.replyOrInstructionsToResume')} placeholder={t('workspace.replyOrInstructionsToResume')} onChange={e => setAnswers({ ...answers, [row.attentionId]: e.target.value })} />
                <button className={css.btn} disabled={pending || !answers[row.attentionId]?.trim()}>{t('workspace.replyAndResume')}</button>
              </form>}
          <button className={css.ghostBtn} disabled={pending} onClick={() => void run(() => controller.dismissAttention(row.attentionId))}>{t('workspace.dismissReminder')}</button>
        </div>
      })}
    </section> : null}
    <div className={css.taskList}>
      {items.map(item => {
        const asgn = snapshot.assignments.find(a => a.assignmentId === item.currentAssignmentId)
        const icon = STATUS_ICON[item.status] ?? '·'
        const isActive = ['queued', 'running', 'waiting', 'needs_input', 'blocked', 'failed'].includes(item.status)
        return <div key={item.workItemId} className={css.taskRow} data-status={item.status}>
          <span className={css.taskIcon} aria-hidden="true">{icon}</span>
          <div className={css.taskBody}>
            <span className={css.taskObjective}>{item.objective}</span>
            <small className={css.taskMeta}>{t(`task.status.${item.status}`)}{asgn?.reportSummary ? ' · ' + asgn.reportSummary.slice(0, 120) : ''}</small>
          </div>
          <div className={css.taskBtns}>
            {item.status === 'ready' && controller.acceptWorkItem ? <button className={css.btn} disabled={pending} onClick={() => void run(() => controller.acceptWorkItem!(item.workItemId))} title={t('workspace.acceptAsComplete')}>✓</button> : null}
            {asgn?.workerSessionId ? <button className={css.ghostBtn} onClick={() => openWorker(asgn.workerSessionId!)} title={t('workspace.openConversation')}>⇱</button> : null}
            {isActive && asgn && asgn.state !== 'ended' ? <button className={css.ghostBtn} disabled={pending} onClick={() => void run(() => controller.stopWorkItem(item.workItemId))} title={t('workspace.stop')}>■</button> : null}
          </div>
        </div>
      })}
    </div>
  </div>
}
