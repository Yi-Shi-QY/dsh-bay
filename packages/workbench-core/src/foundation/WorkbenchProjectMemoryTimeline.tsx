import { useState } from 'react'
import type { WorkbenchMemoryEntry } from '../workbench-memory-contract.ts'
import { useWorkbenchLocale, workbenchIntlLocale } from './workbench-locale.ts'
import css from './WorkbenchProjectMemoryTimeline.module.css'
import surface from './WorkbenchProjectSurface.module.css'

type TimelineGroup = {
  label: string
  entries: WorkbenchMemoryEntry[]
  expanded: boolean
}

function groupByTimeRange(entries: WorkbenchMemoryEntry[]): TimelineGroup[] {
  const now = Date.now()
  const oneWeek = 7 * 24 * 60 * 60 * 1000
  const twoWeeks = 14 * 24 * 60 * 60 * 1000

  const thisWeek: WorkbenchMemoryEntry[] = []
  const lastWeek: WorkbenchMemoryEntry[] = []
  const older: WorkbenchMemoryEntry[] = []

  for (const entry of entries) {
    const age = now - entry.updatedAt
    if (age < oneWeek) thisWeek.push(entry)
    else if (age < twoWeeks) lastWeek.push(entry)
    else older.push(entry)
  }

  const groups: TimelineGroup[] = []
  if (thisWeek.length) groups.push({ label: 'memory.thisWeek', entries: thisWeek, expanded: true })
  if (lastWeek.length) groups.push({ label: 'memory.lastWeek', entries: lastWeek, expanded: false })
  if (older.length) groups.push({ label: 'memory.older', entries: older, expanded: false })

  return groups
}

function VerificationIcon({ status }: { status: 'verified' | 'candidate' | 'needs-revalidation' }) {
  if (status === 'verified') {
    return <svg className={css.iconVerified} width="10" height="10" viewBox="0 0 10 10">
      <circle cx="5" cy="5" r="5" fill="currentColor"/>
      <path d="M 2 5 L 4 7 L 8 3" stroke="white" strokeWidth="1.5" fill="none" strokeLinecap="round" strokeLinejoin="round"/>
    </svg>
  }
  if (status === 'candidate') {
    return <svg className={css.iconCandidate} width="10" height="10" viewBox="0 0 10 10">
      <circle cx="5" cy="5" r="4" stroke="currentColor" strokeWidth="1.5" fill="none"/>
    </svg>
  }
  return <svg className={css.iconRevalidate} width="10" height="10" viewBox="0 0 10 10">
    <path d="M 5 1 A 4 4 0 1 1 1 5" stroke="currentColor" strokeWidth="1.5" fill="none" strokeLinecap="round"/>
    <path d="M 5 1 L 5 3 M 5 1 L 7 1" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"/>
  </svg>
}

function TimelineItem({ entry, expanded, onToggle, isLast, onOpen }: {
  entry: WorkbenchMemoryEntry
  expanded: boolean
  onToggle: () => void
  isLast: boolean
  onOpen?: (() => void) | undefined
}) {
  const { t, language } = useWorkbenchLocale()
  const statusLabel = entry.verification === 'verified' ? t('memory.verified')
    : entry.verification === 'candidate' ? t('memory.pendingVerification')
    : t('memory.needsVerification')

  const date = new Date(entry.updatedAt)
  const locale = workbenchIntlLocale(language)

  return <div className={css.timelineItem} data-last={isLast}>
      <div className={css.timelineDot} data-status={entry.verification}>
        <VerificationIcon status={entry.verification} />
      </div>
      <div className={css.timelineContent} data-expanded={expanded}>
        <div className={css.memoryCard} onClick={onToggle}>
          <h4 className={css.memoryTitle} title={entry.title}>{onOpen
            ? <button type="button" className={css.memoryTitleButton} onClick={event => { event.stopPropagation(); onOpen() }}>{entry.title}</button>
            : entry.title}</h4>
          <p className={css.memoryMeta}>
            <span className={css.memorySource} title={entry.source.description}>{entry.source.description}</span>
            <span className={css.separator}>·</span>
            <span className={css.memoryStatus} data-verification={entry.verification}>{statusLabel}</span>
            <span className={css.separator} aria-hidden="true">·</span>
            <time className={css.timestamp} dateTime={date.toISOString()} title={date.toLocaleString(locale)}>
              {date.toLocaleDateString(locale, { month: 'short', day: 'numeric' })}
            </time>
          </p>
          {entry.summary && <p className={css.memorySummary}>{entry.summary}</p>}
          <button type="button" className={css.expandBtn} onClick={e => { e.stopPropagation(); onToggle() }}>
            {expanded ? t('action.collapse') : t('memory.expandDetails' as never)}
          </button>
        </div>
      </div>
    </div>
}

export function WorkbenchProjectMemoryTimeline({ entries, maxVisible = 5, onViewAll, onOpenEntry }: {
  entries: WorkbenchMemoryEntry[]
  maxVisible?: number
  onViewAll: () => void
  onOpenEntry?: (id: string) => void
}) {
  const { t } = useWorkbenchLocale()
  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set())
  const [groupExpanded, setGroupExpanded] = useState<Record<string, boolean>>({})

  if (!entries.length) {
    return <p className={css.emptyState}>{t('project.noMemories')}</p>
  }

  const sortedEntries = [...entries].sort((a, b) => b.updatedAt - a.updatedAt)
  const visibleEntries = sortedEntries.slice(0, maxVisible)
  const hasMore = sortedEntries.length > maxVisible

  const groups = groupByTimeRange(visibleEntries)

  const toggleExpand = (id: string) => {
    const next = new Set(expandedIds)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    setExpandedIds(next)
  }

  const toggleGroup = (label: string) => {
    setGroupExpanded(prev => ({ ...prev, [label]: !prev[label] }))
  }

  return <div className={css.timeline}>
    {groups.map(group => {
      const isExpanded = groupExpanded[group.label] ?? group.expanded
      const displayEntries = isExpanded ? group.entries : group.entries.slice(0, 2)
      const hasHidden = group.entries.length > displayEntries.length

      return <div key={group.label} className={css.timelineGroup}>
        {groups.length > 1 && <div className={css.groupHeader} onClick={() => toggleGroup(group.label)}>
          <span>{t(group.label as 'memory.thisWeek')}</span>
          {hasHidden && <button type="button" className={css.groupToggle}>
            {isExpanded ? t('action.collapse') : t('memory.expand' as never, { count: group.entries.length - displayEntries.length })}
          </button>}
        </div>}
        {displayEntries.map((entry, index) => <TimelineItem
          key={entry.id}
          entry={entry}
          expanded={expandedIds.has(entry.id)}
          onToggle={() => toggleExpand(entry.id)}
          onOpen={onOpenEntry ? () => onOpenEntry(entry.id) : undefined}
          isLast={index === displayEntries.length - 1 && !hasHidden && !hasMore}
        />)}
      </div>
    })}
    {hasMore && <button type="button" className={`${surface.button} ${css.viewAllBtn}`} onClick={onViewAll}>
      {t('memory.viewAll' as never, { count: entries.length })}
    </button>}
  </div>
}
