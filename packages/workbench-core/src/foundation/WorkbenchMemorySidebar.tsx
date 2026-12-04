import { useWorkbenchLocale } from './workbench-locale.ts'
import { browserSafeUuid } from '../browser-safe-id.ts'
import { useEffect, useState } from 'react'
import { Button, Input, IconCloseOutlineMedium } from '@deepseek-ai/dsh-client-ui-primitives'
import type { WorkbenchDirectory } from './frame-settings-adapter.ts'
import type { WorkbenchMemoryEntry, WorkbenchMemoryWrite } from '../workbench-memory-contract.ts'
import { WorkbenchProjectMemoryTimeline } from './WorkbenchProjectMemoryTimeline.tsx'
import css from './WorkbenchMemorySidebar.module.css'

type DiffLine = { type: 'same' | 'add' | 'remove'; content: string; lineNum?: number }

function computeDiff(oldText: string, newText: string): DiffLine[] {
  const oldLines = oldText.split('\n')
  const newLines = newText.split('\n')
  const result: DiffLine[] = []

  // 简单的逐行对比（生产环境应使用 Myers diff 算法）
  const maxLen = Math.max(oldLines.length, newLines.length)
  for (let i = 0; i < maxLen; i++) {
    if (i >= oldLines.length) {
      result.push({ type: 'add', content: newLines[i]!, lineNum: i + 1 })
    } else if (i >= newLines.length) {
      result.push({ type: 'remove', content: oldLines[i]!, lineNum: i + 1 })
    } else if (oldLines[i] === newLines[i]) {
      result.push({ type: 'same', content: oldLines[i]!, lineNum: i + 1 })
    } else {
      result.push({ type: 'remove', content: oldLines[i]!, lineNum: i + 1 })
      result.push({ type: 'add', content: newLines[i]! })
    }
  }

  return result
}

export function WorkbenchMemorySidebar({ open, onClose, directory, workbenchId, projectId }: {
  open: boolean
  onClose: () => void
  directory: WorkbenchDirectory
  workbenchId: string
  projectId?: string
}) {
  const { t } = useWorkbenchLocale()
  const [entries, setEntries] = useState<WorkbenchMemoryEntry[]>([])
  const [selected, setSelected] = useState<{ entry: WorkbenchMemoryEntry; body: string }>()
  const [viewingHistory, setViewingHistory] = useState(false)
  const [historyEntries, setHistoryEntries] = useState<Array<{ entry: WorkbenchMemoryEntry; body: string }>>([])
  const [diffView, setDiffView] = useState<{ from: number; to: number } | null>(null)
  const [title, setTitle] = useState('')
  const [summary, setSummary] = useState('')
  const [body, setBody] = useState('')
  const [query, setQuery] = useState('')
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState(false)

  const forView = (rows: WorkbenchMemoryEntry[]) => projectId ? rows.filter(row => row.projectId === projectId) : rows

  const refresh = async () => {
    if (!directory.memoryRequest) return
    try {
      const rows = await directory.memoryRequest<WorkbenchMemoryEntry[]>({ action: 'memory-list', workbenchId, query, projectId })
      setEntries(forView(rows))
    } catch (reason) {
      setError(String(reason))
    }
  }

  useEffect(() => {
    if (!open || !directory.memoryRequest) return
    let live = true
    void directory.memoryRequest<WorkbenchMemoryEntry[]>({ action: 'memory-list', workbenchId, query, projectId })
      .then(rows => { if (live) setEntries(forView(rows)) })
      .catch(reason => { if (live) setError(String(reason)) })
    return () => { live = false }
  }, [open, directory, workbenchId, query, projectId])

  const load = async (id: string, revision?: number) => {
    if (!directory.memoryRequest) return
    setBusy(true)
    setError(undefined)
    try {
      const result = await directory.memoryRequest<{ entry: WorkbenchMemoryEntry; body: string }>({ action: 'memory-read', workbenchId, id, revision })
      setSelected(result)
      setTitle(result.entry.title)
      setSummary(result.entry.summary)
      setBody(result.body)
    } catch (reason) {
      setError(String(reason))
    } finally {
      setBusy(false)
    }
  }

  const save = async (removed = false) => {
    if (!directory.memoryRequest) return
    setBusy(true)
    setError(undefined)
    try {
      const entry: WorkbenchMemoryWrite = {
        id: selected?.entry.id ?? browserSafeUuid(),
        expectedRevision: selected?.entry.revision ?? 0,
        requestId: browserSafeUuid(),
        title,
        summary,
        body,
        source: { kind: 'user', reference: 'workbench-memory-editor', description: '用户编辑确认' },
        verification: 'verified',
        environmentDependent: selected?.entry.environmentDependent ?? false,
        removed,
        ...((selected?.entry.projectId ?? projectId) ? { projectId: (selected?.entry.projectId ?? projectId)! } : {}),
        ...(selected?.entry.areaId ? { areaId: selected.entry.areaId } : {})
      }
      const result = await directory.memoryRequest<{ status: string; entry: WorkbenchMemoryEntry; body: string }>({ action: 'memory-write', workbenchId, entry })
      if (result.status !== 'committed') throw new Error(t('memory.stale'))
      setSelected(removed ? undefined : result)
      if (removed) {
        setTitle('')
        setSummary('')
        setBody('')
      }
      await refresh()
    } catch (reason) {
      setError(String(reason))
    } finally {
      setBusy(false)
    }
  }

  const handleNew = () => {
    setSelected(undefined)
    setTitle('')
    setSummary('')
    setBody('')
    setViewingHistory(false)
    setHistoryEntries([])
    setDiffView(null)
  }

  const viewHistory = async (memoryId: string) => {
    if (!directory.memoryRequest) return
    setBusy(true)
    setError(undefined)
    try {
      const current = await directory.memoryRequest<{ entry: WorkbenchMemoryEntry; body: string }>({ action: 'memory-read', workbenchId, id: memoryId })
      const history: Array<{ entry: WorkbenchMemoryEntry; body: string }> = [current]

      // 加载所有历史版本
      for (let rev = current.entry.revision - 1; rev >= 1; rev--) {
        try {
          const older = await directory.memoryRequest<{ entry: WorkbenchMemoryEntry; body: string }>({ action: 'memory-read', workbenchId, id: memoryId, revision: rev })
          history.push(older)
        } catch {
          break
        }
      }

      setHistoryEntries(history)
      setViewingHistory(true)
      setSelected(undefined)
    } catch (reason) {
      setError(String(reason))
    } finally {
      setBusy(false)
    }
  }

  const restoreVersion = async (memoryId: string, revision: number) => {
    if (!directory.memoryRequest) return
    setBusy(true)
    setError(undefined)
    try {
      const version = await directory.memoryRequest<{ entry: WorkbenchMemoryEntry; body: string }>({ action: 'memory-read', workbenchId, id: memoryId, revision })
      setSelected(version)
      setTitle(version.entry.title)
      setSummary(version.entry.summary)
      setBody(version.body)
      setViewingHistory(false)
      setHistoryEntries([])
    } catch (reason) {
      setError(String(reason))
    } finally {
      setBusy(false)
    }
  }

  useEffect(() => {
    if (!open) {
      setSelected(undefined)
      setTitle('')
      setSummary('')
      setBody('')
      setQuery('')
      setError(undefined)
      setViewingHistory(false)
      setHistoryEntries([])
      setDiffView(null)
    }
  }, [open])

  if (!open) return null

  return <>
    <div className={css.overlay} onClick={onClose} />
    <aside className={css.sidebar} onClick={e => e.stopPropagation()}>
      <header className={css.header}>
        <div>
          <h2>{projectId ? t('memory.project') : t('memory.workbench')}</h2>
          <p className={css.headerHint}>{projectId ? t('memory.projectLocation') : t('memory.overview')}</p>
        </div>
        <button type="button" className={css.closeBtn} onClick={onClose} aria-label={t('action.close')}>
          <IconCloseOutlineMedium size={18} />
        </button>
      </header>

      <div className={css.search}>
        <Input
          placeholder={t('workspace.searchTitlesOrSummaries')}
          value={query}
          onChange={event => setQuery(event.target.value)}
        />
      </div>

      <div className={css.timelineContainer}>
        <WorkbenchProjectMemoryTimeline
          entries={entries}
          maxVisible={999}
          onViewAll={() => {}}
        />
      </div>

      {!selected && <div className={css.actions}>
        <Button disabled={busy} onClick={handleNew}>{t('workspace.addMemory')}</Button>
      </div>}

      {selected && <div className={css.editor}>
        <div className={css.editorHeader}>
          <h3>{t('memory.editing')}</h3>
          <p className={css.editorMeta}>
            {t('workspace.revision')} {selected.entry.revision} · {t('workspace.source')}{selected.entry.source.description}（{selected.entry.source.reference}）
            {selected.entry.revision > 1 && <button type="button" className={css.historyLink} disabled={busy} onClick={() => { void load(selected.entry.id, selected.entry.revision - 1) }}>
              {t('memory.viewPreviousVersion' as never)}
            </button>}
          </p>
        </div>
        <label className={css.field}>
          <span>{t('workspace.title')}</span>
          <Input value={title} maxLength={160} disabled={busy} onChange={event => setTitle(event.target.value)} />
        </label>
        <label className={css.field}>
          <span>{t('workspace.shortSummary')}</span>
          <textarea className={css.textarea} value={summary} maxLength={1200} disabled={busy} onChange={event => setSummary(event.target.value)} rows={3} />
        </label>
        <label className={css.field}>
          <span>{t('workspace.content')}</span>
          <textarea className={css.textarea} value={body} maxLength={100000} disabled={busy} onChange={event => setBody(event.target.value)} rows={8} />
        </label>
        {error && <p className={css.error} role="alert">{error}</p>}
        <div className={css.editorActions}>
          <Button disabled={busy} onClick={() => { void save(true) }}>{t('workspace.removeMemory')}</Button>
          <div className={css.editorActionGroup}>
            <Button disabled={busy} onClick={() => setSelected(undefined)}>{t('action.cancel')}</Button>
            <Button variant="primary" disabled={busy || !title.trim()} onClick={() => { void save() }}>
              {busy ? t('project.saving') : t('memory.confirmSave')}
            </Button>
          </div>
        </div>
      </div>}
    </aside>
  </>
}
