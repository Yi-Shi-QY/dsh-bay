import { useWorkbenchLocale } from './workbench-locale.ts'
import { useState } from 'react'
import type { BayAgentControllerSnapshotV1, BayAgentControllerV1 } from './workbench-bay-agent-work.ts'
import css from './WorkbenchBayAgentTasks.module.css'

const STATUS_ICON: Record<string, string> = {
  queued: '⏸', running: '⟳', waiting: '⏳', needs_input: '❓',
  ready: '✓', blocked: '⛔', failed: '✕', completed: '✓', stopped: '—', proposed: '·',
}

export function WorkbenchBayAgentTasks({ controller, snapshot, workspaces, openWorker }: {
  controller: BayAgentControllerV1
  snapshot: BayAgentControllerSnapshotV1
  workspaces: readonly { workspaceId: string; title?: string; path?: string }[]
  openWorker: (sessionId: string) => void
}) {
  const { t } = useWorkbenchLocale()
  const [expanded, setExpanded] = useState(false)
  const [answers, setAnswers] = useState<Record<string, string>>({})
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const run = async (op: () => Promise<unknown>) => {
    if (pending) return; setPending(true); setError('')
    try { await op() } catch (e) { setError(String(e)) } finally { setPending(false) }
  }
  const attention = snapshot.attention.filter(r => r.status === 'open')
  const activeCount = snapshot.workItems.filter(r => ['queued', 'running', 'waiting'].includes(r.status)).length
  const readyCount = snapshot.workItems.filter(r => r.status === 'ready').length
  const hasActivity = attention.length > 0 || activeCount > 0 || readyCount > 0 || snapshot.workItems.length > 0

  if (!hasActivity && !snapshot.error) return null

  return <div className={css.tasks} data-expanded={expanded}>
    {error || snapshot.error ? <p role="alert" className={css.error} style={{ margin: '4px 12px 0' }}>{error || snapshot.error}</p> : null}
    {/* Compact status bar */}
    <div className={css.bar} role="button" tabIndex={0} aria-expanded={expanded}
      onClick={() => setExpanded(v => !v)} onKeyDown={e => e.key === 'Enter' && setExpanded(v => !v)}>
      <span className={css.barContent}>
        {attention.length > 0
          ? <strong className={css.attentionChip}>❓ {t('workspace.taskAttentionCount', { count: attention.length })}</strong>
          : null}
        {activeCount > 0 ? <span className={css.chip}>{t('workspace.activeTaskCount', { count: activeCount })}</span> : null}
        {readyCount > 0 ? <span className={css.readyChip}>{t('workspace.readyTaskCount', { count: readyCount })}</span> : null}
        {!activeCount && !readyCount && !attention.length && snapshot.workItems.length > 0
          ? <span className={css.chip}>{snapshot.workItems.length} 项任务</span> : null}
      </span>
      <span className={css.chevron} aria-hidden="true">{expanded ? '▾' : '▴'}</span>
    </div>
    {/* Expanded panel */}
    {expanded ? <div className={css.panel}>
      {attention.map(row => {
        const asgn = snapshot.assignments.find(a => a.assignmentId === row.assignmentId)
        return <div key={row.attentionId} className={css.attentionItem}>
          <p className={css.attentionQ}>{row.question}</p>
          <div className={css.attentionActions}>
            {asgn?.workerSessionId ? <button className={css.btn} onClick={() => openWorker(asgn.workerSessionId!)}>{t('workspace.openWorkerConversation')}</button> : null}
            {asgn?.nativeInputPending
              ? <small>{t('workspace.respondToPermissionRequestsAndQuestionsIn')}</small>
              : <form style={{ display: 'flex', gap: 6, flex: 1 }} onSubmit={e => { e.preventDefault(); void run(() => controller.resolveAttention(row.attentionId, answers[row.attentionId])) }}>
                  <input className={css.input} style={{ flex: 1 }} value={answers[row.attentionId] ?? ''} aria-label={t('workspace.replyOrInstructionsToResume')} placeholder={t('workspace.replyOrInstructionsToResume')} onChange={e => setAnswers({ ...answers, [row.attentionId]: e.target.value })} />
                  <button className={css.btn} disabled={pending || !answers[row.attentionId]?.trim()}>{t('workspace.replyAndResume')}</button>
                </form>}
            <button className={css.ghostBtn} disabled={pending} onClick={() => void run(() => controller.dismissAttention(row.attentionId))}>{t('workspace.dismissReminder')}</button>
          </div>
        </div>
      })}
      {snapshot.workItems.length > 0 ? <div className={css.itemList}>
        {snapshot.workItems.map(item => {
          const asgn = snapshot.assignments.find(a => a.assignmentId === item.currentAssignmentId)
          const icon = STATUS_ICON[item.status] ?? '·'
          const isActive = ['queued', 'running', 'waiting', 'needs_input', 'blocked', 'failed'].includes(item.status)
          return <div key={item.workItemId} className={css.taskRow} data-status={item.status}>
            <span className={css.taskIcon} aria-hidden="true">{icon}</span>
            <div className={css.taskBody}>
              <span className={css.taskObjective}>{item.objective}</span>
              {asgn?.reportSummary ? <span className={css.taskSummary}>{asgn.reportSummary}</span> : null}
            </div>
            <div className={css.taskBtns}>
              {asgn?.workerSessionId ? <button className={css.ghostBtn} onClick={() => openWorker(asgn.workerSessionId!)}>{t('workspace.openConversation')}</button> : null}
              {item.status === 'ready' && controller.acceptWorkItem ? <button className={css.btn} disabled={pending} onClick={() => void run(() => controller.acceptWorkItem!(item.workItemId))}>{t('workspace.acceptAsComplete')}</button> : null}
              {isActive && asgn && asgn.state !== 'ended' ? <button className={css.ghostBtn} disabled={pending} onClick={() => void run(() => controller.stopWorkItem(item.workItemId))}>{t('workspace.stop')}</button> : null}
            </div>
          </div>
        })}
      </div> : null}
    </div> : null}
  </div>
}
