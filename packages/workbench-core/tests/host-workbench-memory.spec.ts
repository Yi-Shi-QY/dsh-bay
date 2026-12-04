import { afterEach, expect, it, vi } from 'vitest'
import { mkdtemp, rm, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { HostWorkbenchMemory } from '../src/host-workbench-memory.ts'
import type { WorkbenchMemoryEntry, WorkbenchMemoryWrite } from '../src/workbench-memory-contract.ts'

const roots: string[] = []
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }) })
async function setup() {
  const root = await mkdtemp(join(tmpdir(), 'bay-memory-')); roots.push(root)
  return { root, service: new HostWorkbenchMemory(() => root) }
}
const input: WorkbenchMemoryWrite = { id: 'decision-a', requestId: 'request-a', expectedRevision: 0, title: 'Project scope', summary: 'Confirmed scope',
  body: 'Original decision', source: { kind: 'user', reference: 'decision-42', description: 'Confirmed by user' }, verification: 'verified', environmentDependent: true }
it('keeps sourced immutable history, idempotent writes, conflicts and tombstones across reopen', async () => {
  const f = await setup()
  expect(f.service.write('wb', input, 'human').status).toBe('committed')
  expect(f.service.write('wb', input, 'human').status).toBe('committed')
  expect(f.service.write('wb', { ...input, requestId: 'other' }, 'human')).toEqual({ status: 'conflict', actualRevision: 1 })
  f.service.write('wb', { ...input, expectedRevision: 1, requestId: 'second', body: 'Updated', removed: true }, 'human')
  const reopened = new HostWorkbenchMemory(() => f.root)
  expect(reopened.list('wb')).toEqual([])
  expect(reopened.read('wb', input.id, 1).body).toBe('Original decision')
  expect(reopened.read('wb', input.id).entry.removed).toBe(true)
  expect(await readFile(join(f.root, '.dshbay', 'memory', 'entries', input.id, '2.md'), 'utf8')).toBe('Updated')
})
it('limits worker claims and prompt size, and revalidates machine-dependent memories after import', async () => {
  const f = await setup()
  expect(() => f.service.write('wb', input, 'worker')).toThrow('待核验')
  f.service.write('wb', input, 'human')
  f.service.markEnvironmentForRevalidation('wb')
  expect(f.service.read('wb', input.id).entry.verification).toBe('needs-revalidation')
  expect(f.service.read('wb', input.id, 1).entry.verification).toBe('verified')
  expect(f.service.projection('wb', undefined, 100)).toEqual({ entries: [], totalChars: 2, truncated: true })
  const projection = f.service.projection('wb')
  expect(projection.totalChars).toBe(JSON.stringify(projection.entries).length)
  expect(projection.entries).toEqual([{ id: input.id, title: input.title, summary: input.summary, verification: 'needs-revalidation' }])
})

it('counts pending reviews across pages and scopes results to the exact project', async () => {
  const { service } = await setup()
  const entries = Array.from({ length: 55 }, (_, index): WorkbenchMemoryEntry => ({
    ...input, id: 'entry-' + index, projectId: 'project-a', author: 'worker', verification: 'candidate',
    revision: 1, updatedAt: index, removed: false, sha256: '0'.repeat(64),
  }))
  const other = { ...entries[0]!, id: 'other', projectId: 'project-b' }
  const removed = { ...entries[0]!, id: 'removed', removed: true }
  const verified = { ...entries[0]!, id: 'verified', verification: 'verified' as const }
  vi.spyOn(service, 'index').mockReturnValue({
    version: 1, revision: 58, requests: {},
    entries: Object.fromEntries([...entries, other, removed, verified].map(entry => [entry.id, entry])),
  })
  const options = { projectId: 'project-a', query: 'Confirmed scope', review: true, offset: 0 }
  const first = service.browse('wb', options)
  expect(first.entries).toHaveLength(50)
  expect(first).toMatchObject({ pendingCount: 55, nextOffset: 50 })
  const next = service.browse('wb', { ...options, offset: first.nextOffset! })
  expect(next.entries.map(entry => entry.id)).toEqual(['entry-4', 'entry-3', 'entry-2', 'entry-1', 'entry-0'])
  expect(next.nextOffset).toBeUndefined()
  expect(service.browse('wb', { ...options, query: 'missing' })).toEqual({ entries: [], pendingCount: 55 })
})
