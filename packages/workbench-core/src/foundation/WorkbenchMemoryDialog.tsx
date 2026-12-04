import { useDeferredValue, useEffect, useState } from 'react'
import { Button, IconCloseOutlineMedium, Input, Modal } from '@deepseek-ai/dsh-client-ui-primitives'
import { browserSafeUuid } from '../browser-safe-id.ts'
import type { MemoryVerification, WorkbenchMemoryEntry, WorkbenchMemoryPage, WorkbenchMemoryWrite, WorkbenchMemoryWriteResult } from '../workbench-memory-contract.ts'
import type { WorkbenchDirectory } from './frame-settings-adapter.ts'
import { useWorkbenchLocale, workbenchIntlLocale } from './workbench-locale.ts'
import css from './WorkbenchMemoryDialog.module.css'
import surface from './WorkbenchProjectSurface.module.css'

type MemoryView = 'all' | 'review'
type MemoryFields = Pick<WorkbenchMemoryWrite, 'title' | 'summary' | 'body'>
type ReadMemory = { entry: WorkbenchMemoryEntry; body: string }
const emptyFields: MemoryFields = { title: '', summary: '', body: '' }
const statusLabels = {
  verified: 'memory.verified', candidate: 'memory.pendingVerification', 'needs-revalidation': 'memory.needsVerification',
} as const satisfies Record<MemoryVerification, string>

export function WorkbenchMemoryDialog({ directory, workbenchId, projectId, projectName, initialEntryId, onClose, writable = true, onMemoryChange }: {
  directory: WorkbenchDirectory; workbenchId: string; projectId?: string; projectName?: string; initialEntryId?: string
  onClose(): void; writable?: boolean; onMemoryChange?(): void
}) {
  const { t, language } = useWorkbenchLocale()
  const [view, setView] = useState<MemoryView>('all')
  const [queries, setQueries] = useState({ all: '', review: '' })
  const query = useDeferredValue(queries[view].trim())
  const [selection, setSelection] = useState<{ all?: string | undefined; review?: string | undefined }>({ all: initialEntryId })
  const [showDetail, setShowDetail] = useState(Boolean(initialEntryId))
  const [page, setPage] = useState<WorkbenchMemoryPage>()
  const [pendingCount, setPendingCount] = useState<number>()
  const [pageLoading, setPageLoading] = useState(true)
  const [pageError, setPageError] = useState<string>()
  const [listVersion, setListVersion] = useState(0)
  const [record, setRecord] = useState<ReadMemory>()
  const [revision, setRevision] = useState<number>()
  const [readVersion, setReadVersion] = useState(0)
  const [readError, setReadError] = useState<string>()
  const [draft, setDraft] = useState<{ base?: ReadMemory; fields: MemoryFields }>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const [notice, setNotice] = useState<string>()
  const entries = page?.entries ?? []
  const selectedId = selection[view] ?? entries[0]?.id
  const selected = record?.entry.id === selectedId && (revision === undefined || record?.entry.revision === revision) ? record : undefined
  const title = t(projectId ? 'memory.project' : 'memory.workbench')

  useEffect(() => {
    let live = true
    setPageLoading(true)
    setPageError(undefined)
    void directory.memoryRequest!<WorkbenchMemoryPage>({ action: 'memory-list', workbenchId, projectId, query, page: true, review: view === 'review' })
      .then(result => {
        if (!live) return
        setPage(result)
        setPendingCount(result.pendingCount)
      })
      .catch(reason => { if (live) setPageError(String(reason)) })
      .finally(() => { if (live) setPageLoading(false) })
    return () => { live = false }
  }, [directory, workbenchId, projectId, view, query, listVersion])

  useEffect(() => {
    setReadError(undefined)
    if (!selectedId) return
    let live = true
    setRecord(undefined)
    void directory.memoryRequest!<ReadMemory>({ action: 'memory-read', workbenchId, id: selectedId, revision })
      .then(result => {
        if (!live) return
        if (result.entry.removed || (projectId && result.entry.projectId !== projectId)) {
          setReadError(t('memory.entryUnavailable'))
        } else {
          setRecord(result)
        }
      })
      .catch(reason => { if (live) setReadError(String(reason)) })
    return () => { live = false }
  }, [directory, workbenchId, projectId, selectedId, revision, readVersion, t])

  const select = (id: string | undefined) => {
    if (id !== selectedId || revision !== undefined) setRecord(undefined)
    setSelection(previous => ({ ...previous, [view]: id }))
    setShowDetail(true)
    setRevision(undefined)
    setError(undefined)
    setNotice(undefined)
  }
  const switchView = (next: MemoryView) => {
    if (next === view) return
    setView(next)
    setPage(undefined)
    setPageLoading(true)
    setRevision(undefined)
    setReadError(undefined)
    setShowDetail(next === 'review' || Boolean(selection.all))
    setError(undefined)
    setNotice(undefined)
  }
  const loadMore = async () => {
    if (page?.nextOffset === undefined) return
    setBusy(true)
    setPageError(undefined)
    try {
      const result = await directory.memoryRequest!<WorkbenchMemoryPage>({
        action: 'memory-list', workbenchId, projectId, query, page: true, review: view === 'review', offset: page.nextOffset,
      })
      const byId = new Map([...page.entries, ...result.entries].map(entry => [entry.id, entry]))
      setPage({ ...result, entries: [...byId.values()] })
      setPendingCount(result.pendingCount)
    } catch (reason) {
      setPageError(String(reason))
    } finally {
      setBusy(false)
    }
  }
  const nextInReview = (id: string) => entries[entries.findIndex(entry => entry.id === id) + 1]?.id
    ?? entries.find(entry => entry.id !== id)?.id

  const write = async (action: 'save' | 'review' | 'remove') => {
    if (!writable || busy || revision !== undefined) return
    const base = action === 'save' ? draft?.base : selected
    if (action !== 'save' && !base) return
    const previous = base?.entry
    const fields = action === 'save' ? draft?.fields : base && { title: base.entry.title, summary: base.entry.summary, body: base.body }
    if (!fields?.title.trim()) return
    const scope = previous ? previous.projectId : projectId
    const entry: WorkbenchMemoryWrite = {
      ...fields, id: previous?.id ?? browserSafeUuid(), expectedRevision: previous?.revision ?? 0, requestId: browserSafeUuid(),
      source: previous?.source ?? { kind: 'user', reference: 'workbench-memory-editor', description: t('memory.humanSource') },
      verification: action === 'review' ? 'verified' : previous?.verification ?? 'verified',
      environmentDependent: previous?.environmentDependent ?? false, removed: action === 'remove',
      ...(scope ? { projectId: scope } : {}),
      ...(previous?.areaId ? { areaId: previous.areaId } : {}),
    }
    setBusy(true)
    setError(undefined)
    setNotice(undefined)
    try {
      const result = await directory.memoryRequest!<WorkbenchMemoryWriteResult>({ action: 'memory-write', workbenchId, requestId: entry.requestId, entry })
      if (result.status === 'conflict') {
        setListVersion(version => version + 1)
        if (action === 'review') {
          setSelection(current => ({ ...current, [view]: entry.id }))
          setRecord(undefined)
          setReadVersion(version => version + 1)
          setNotice(t('memory.reviewChanged'))
        } else {
          setError(t('memory.stale'))
        }
        return
      }
      const advance = view === 'review' && action === 'review'
      if (advance || action === 'remove') {
        // Remove the committed item immediately so a delayed refresh cannot reactivate an old revision.
        setPage(current => current && { pendingCount: current.pendingCount, entries: current.entries.filter(row => row.id !== entry.id) })
        select(advance ? nextInReview(entry.id) : undefined)
      } else {
        select(result.entry.id)
        setRecord({ entry: result.entry, body: result.body })
      }
      if (action === 'review') setNotice(t('memory.reviewSaved'))
      setDraft(undefined)
      setListVersion(version => version + 1)
      onMemoryChange?.()
    } catch (reason) {
      setError(String(reason))
    } finally {
      setBusy(false)
    }
  }

  const locked = busy || draft !== undefined
  const detailVisible = Boolean(draft || (showDetail && selectedId))
  const nextReviewId = selectedId && nextInReview(selectedId)
  const reviewLabel = view === 'review' && (nextReviewId || page?.nextOffset !== undefined) ? 'memory.reviewNext' : 'memory.reviewConfirm'
  const canReview = writable && selected && selected.entry.verification !== 'verified' && revision === undefined
  const updateDraft = (key: keyof MemoryFields, value: string) => setDraft(current => current && { ...current, fields: { ...current.fields, [key]: value } })

  return <Modal open headless className={`${surface.surface} ${css.modal}`} title={title} onClose={() => { if (!busy) onClose() }}>
    <div className={css.shell} data-detail={detailVisible || undefined}>
      <header className={css.header}>
        <div className={css.identity}><h2>{title}</h2>{projectName ? <span title={projectName}>{projectName}</span> : null}</div>
        <button type="button" className={css.close} aria-label={t('action.close')} disabled={busy} onClick={onClose}><IconCloseOutlineMedium size={18} /></button>
      </header>
      <div className={css.toolbar}>
        <Input className={css.search!} data-modal-autofocus aria-label={t('workspace.searchMemory')} placeholder={t('workspace.searchTitlesOrSummaries')}
          value={queries[view]} disabled={locked} onChange={event => {
            const text = event.target.value
            setQueries(previous => ({ ...previous, [view]: text }))
            if (text.trim() === query) return
            setPage(undefined)
            setPageLoading(true)
            select(undefined)
            setShowDetail(false)
          }} />
        <div className={css.views} role="group" aria-label={title}>
          <button type="button" aria-pressed={view === 'all'} disabled={locked} onClick={() => switchView('all')}>{t('memory.allRecords')}</button>
          <button type="button" aria-pressed={view === 'review'} disabled={locked} onClick={() => switchView('review')}>
            {t('memory.reviewQueue')}{pendingCount === undefined ? null : <span className={css.count}>{pendingCount}</span>}
          </button>
        </div>
        {writable ? <Button size="sm" variant="primary" className={`${surface.button} ${surface.primary}`} disabled={locked} onClick={() => {
          if (view !== 'all') switchView('all')
          setDraft({ fields: emptyFields })
        }}>{t('workspace.addMemory')}</Button> : null}
      </div>
      <div className={css.columns}>
        <section className={css.list} aria-label={t('workspace.memoryList')} aria-busy={pageLoading || undefined}>
          {pageError ? <p role="alert" className={css.message}>{pageError}</p> : null}
          {entries.length ? <ul>
            {entries.map(entry => <li key={entry.id}>
              <button type="button" aria-pressed={selectedId === entry.id} disabled={locked} onClick={() => select(entry.id)}>
                <strong>{entry.title}</strong>
                <span className={css.rowMeta}>
                  <span data-verification={entry.verification}>{t(statusLabels[entry.verification])}</span>
                  <time dateTime={new Date(entry.updatedAt).toISOString()}>{new Date(entry.updatedAt).toLocaleDateString(workbenchIntlLocale(language), { month: 'short', day: 'numeric' })}</time>
                </span>
              </button>
            </li>)}
          </ul> : !pageError ? <p className={css.message}>
            {t(pageLoading ? 'project.reading' : view === 'review' && pendingCount === 0 ? 'memory.reviewDone' : query ? 'memory.noMatches' : 'project.noMemories')}
          </p> : null}
          {page?.nextOffset !== undefined ? <Button size="sm" className={css.more} disabled={locked || pageLoading} onClick={() => void loadMore()}>{t('memory.loadMore')}</Button> : null}
        </section>
        <section className={css.detail} aria-label={t('memory.recordDetails')}>
          {!draft ? <Button size="sm" className={css.back} disabled={busy} onClick={() => setShowDetail(false)}>{t('memory.backToList')}</Button> : null}
          {draft ? <form className={css.form} onSubmit={event => { event.preventDefault(); void write('save') }}>
            <h3>{t(draft.base ? 'memory.editing' : 'workspace.addMemory')}</h3>
            <label>{t('workspace.title')}<Input value={draft.fields.title} maxLength={160} disabled={busy} onChange={event => updateDraft('title', event.target.value)} /></label>
            <label>{t('workspace.shortSummary')}<textarea value={draft.fields.summary} maxLength={1200} disabled={busy} rows={3} onChange={event => updateDraft('summary', event.target.value)} /></label>
            <label>{t('workspace.content')}<textarea value={draft.fields.body} maxLength={100_000} disabled={busy} rows={8} onChange={event => updateDraft('body', event.target.value)} /></label>
            <div className={css.actions}>
              <Button type="button" size="sm" className={surface.button} disabled={busy} onClick={() => { setDraft(undefined); setError(undefined); setReadVersion(version => version + 1) }}>{t('action.cancel')}</Button>
              <Button type="submit" size="sm" variant="primary" className={`${surface.button} ${surface.primary}`} disabled={busy || !draft.fields.title.trim()}>{t('memory.confirmSave')}</Button>
            </div>
          </form> : selected ? <>
            <header className={css.recordHeading}>
              <h3>{selected.entry.title}</h3>
              <div className={css.rowMeta}>
                <span data-verification={selected.entry.verification}>{t(statusLabels[selected.entry.verification])}</span>
                <details className={css.source}>
                  <summary>{t('memory.sourceLabel')} {selected.entry.source.description || selected.entry.source.reference}</summary>
                  {selected.entry.source.description ? <p>{selected.entry.source.reference}</p> : null}
                </details>
                <span>{t('workspace.revision')} {selected.entry.revision}</span>
                {revision !== undefined ? <span>{t('memory.historicalVersion')}</span> : null}
              </div>
            </header>
            {selected.entry.summary ? <p className={css.summary}>{selected.entry.summary}</p> : null}
            {selected.body ? <p className={css.body}>{selected.body}</p> : null}
            <div className={css.actions}>
              {writable && revision === undefined ? <Button size="sm" className={surface.button} disabled={busy} onClick={() => {
                setError(undefined)
                setNotice(undefined)
                setDraft({ base: selected, fields: { title: selected.entry.title, summary: selected.entry.summary, body: selected.body } })
              }}>{t('action.edit')}</Button> : null}
              {selected.entry.revision > 1 ? <Button size="sm" className={surface.button} disabled={busy} onClick={() => {
                setRecord(undefined)
                setRevision(selected.entry.revision - 1)
              }}>{t(revision === undefined ? 'memory.history' : 'workspace.previousRevision')}</Button> : null}
              {revision !== undefined ? <Button size="sm" className={surface.button} disabled={busy} onClick={() => { setRecord(undefined); setRevision(undefined) }}>{t('workspace.currentRevision')}</Button> : null}
              {canReview ? <>
                {view === 'review' && nextReviewId ? <Button size="sm" className={surface.button} disabled={busy} onClick={() => select(nextReviewId)}>{t('memory.reviewLater')}</Button> : null}
                <Button size="sm" variant="primary" className={`${surface.button} ${surface.primary}`} disabled={busy} onClick={() => void write('review')}>{t(reviewLabel)}</Button>
              </> : null}
              {writable && revision === undefined ? <details className={css.remove}>
                <summary>{t('workspace.removeMemory')}</summary>
                <Button size="sm" disabled={busy} onClick={() => void write('remove')}>{t('memory.confirmRemove')}</Button>
              </details> : null}
            </div>
          </> : <p className={css.message} role={readError ? 'alert' : undefined}>
            {readError ?? t(selectedId ? 'project.reading' : 'memory.selectRecord')}
          </p>}
        </section>
      </div>
      {error ? <p role="alert" className={css.feedback}>{error}</p> : null}
      {notice ? <p role="status" className={css.feedback}>{notice}</p> : null}
    </div>
  </Modal>
}
