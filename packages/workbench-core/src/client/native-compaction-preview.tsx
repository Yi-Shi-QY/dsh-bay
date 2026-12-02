import { useEffect, useSyncExternalStore, type ReactNode } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import type { SessionAddress } from '@deepseek-ai/dsh-api-session-controller/types'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { Modal } from '@deepseek-ai/dsh-client-ui-primitives'
import { getWorkbenchClientSessions } from './session-service.ts'
import { createWorkbenchNativeTabOccurrence, type WorkbenchNativeTabOccurrence } from './native-tab-occurrence.ts'
import { workbenchNativeSidebarForKind } from './native-sidebar-registry.ts'
import { useWorkbenchLocale } from '../foundation/workbench-locale.ts'
import { WorkbenchPageLoading } from '../foundation/WorkbenchPageLoading.tsx'

const kind = 'compaction-summary'
export const workbenchCompactionEntryKey = workbenchNativeSidebarForKind(kind)!.entryKey

type Snapshot = { readonly occurrence?: WorkbenchNativeTabOccurrence } | undefined
type OpenResult = 'missing' | 'unavailable' | null

function summaryMarkdown(event: { readonly type: string; readonly data: unknown } | undefined): string | undefined {
  if (event?.type !== 'compaction/summary' || typeof event.data !== 'object' || event.data === null
    || !('summary' in event.data) || !Array.isArray(event.data.summary)) return undefined
  const text: string[] = []
  for (const block of event.data.summary as readonly unknown[]) {
    if (typeof block !== 'object' || block === null || !('type' in block)) return undefined
    if (block.type !== 'text') continue
    if (!('text' in block) || typeof block.text !== 'string') return undefined
    text.push(block.text)
  }
  const markdown = text.join('')
  return markdown.trim() ? markdown : undefined
}

export function createWorkbenchCompactionPreview(ctx: Context, ownerSession: string | undefined, scopeKey: string) {
  let snapshot: Snapshot
  let request: AbortController | undefined
  const listeners = new Set<() => void>()
  const publish = (next: Snapshot) => {
    if (next === snapshot) return
    snapshot = next
    for (const listener of listeners) listener()
  }
  const close = () => {
    request?.abort()
    request = undefined
    snapshot?.occurrence?.dispose()
    publish(undefined)
  }
  return {
    close,
    getSnapshot: () => snapshot,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    async open(sourceSession: SessionId, seq: number, rowSignal: AbortSignal): Promise<OpenResult> {
      if (rowSignal.aborted) return null
      if (!Number.isSafeInteger(seq) || seq < 0 || !ownerSession) return 'unavailable'
      const child = getWorkbenchClientSessions(ctx)?.subagentAddress?.(sourceSession)
      if (sourceSession !== ownerSession && child?.parentSessionId !== ownerSession) return 'unavailable'
      const address: SessionAddress = child === undefined ? { kind: 'session', sessionId: sourceSession } : { kind: 'subagent', ...child }
      close()
      const controller = new AbortController()
      request = controller
      publish({})
      const signal = AbortSignal.any([controller.signal, rowSignal])
      try {
        const result = await ctx.remote.session.events({ address, throughSeq: seq, maxMessages: 1 }, signal)
        if (signal.aborted) return null
        if (!result.ok) return 'unavailable'
        const markdown = summaryMarkdown(result.value.records.find(record => record.event.seq === seq)?.event)
        if (markdown === undefined) return 'missing'
        const occurrence = createWorkbenchNativeTabOccurrence({
          sessionId: sourceSession, areaId: scopeKey, instanceId: scopeKey + ':compaction', kind,
          contentId: 'workbench://compaction/' + seq, title: 'Context compaction summary',
          params: { summaryMarkdown: markdown }, onClose: close,
        })
        request = undefined
        publish({ occurrence })
        return null
      } catch {
        return signal.aborted ? null : 'unavailable'
      } finally {
        if (request === controller) close()
      }
    },
  }
}

export function WorkbenchCompactionPreview({ store, renderBody, visible }: {
  store: ReturnType<typeof createWorkbenchCompactionPreview>
  renderBody: (occurrence: WorkbenchNativeTabOccurrence, fallback: ReactNode) => ReactNode
  visible: boolean
}): ReactNode {
  const { t } = useWorkbenchLocale()
  const preview = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
  useEffect(() => {
    if (!visible) store.close()
    return store.close
  }, [store, visible])
  if (!visible || preview === undefined) return null
  const title = t('editor.workbench.compaction-summary')
  return <Modal open onClose={store.close} title={title} closeLabel={t('action.close')}>
    {preview.occurrence === undefined
      ? <WorkbenchPageLoading label={title} />
      : renderBody(preview.occurrence, <p role="status">{t('compaction.preview.unavailable')}</p>)}
  </Modal>
}
