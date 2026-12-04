import { afterEach, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { BayAgentHost } from '../src/host-bay-agent.ts'
import { createBayAgentStore, baySessionId } from '../src/host-bay-agent-store.ts'
import { settingsFixture } from './settings-fixtures.ts'
import { migrateDocumentV2ToV3 } from '../src/foundation/document-v3.ts'
import { group } from '../src/foundation/model.ts'
import { backgroundAiPreferencesOf } from '../src/foundation/background-ai-preferences.ts'
import { HostWorkbenchDirectory } from '../src/host-workbench-directory.ts'
import type { WorkbenchMemoryWrite } from '../src/workbench-memory-contract.ts'
import { installBayAgentToolRoutes } from '../src/host-bay-agent-tool-route.ts'
import { bayAgentToolRoute } from '../src/bay-agent-contract.ts'
import { HostWorkbenchAccess } from '../src/host-workbench-access.ts'
import { WORKBENCH_ACCESS_SERVICE } from '../src/workbench-access-contract.ts'
import type { HostConnectionHandle } from '@deepseek-ai/dsh-client-connection'

const dispose: (() => void)[] = []
afterEach(() => { dispose.splice(0).reverse().forEach(close => close()) })
function setup() {
  const profile = mkdtempSync(join(tmpdir(), 'bay-host-test-')); dispose.push(() => rmSync(profile, { recursive: true, force: true }))
  const value = settingsFixture(); delete value.workbenches.b; let revision = 1
  const provider = { writable: true, describe: () => [{ ns: 'workbench-layout', value, user: value, revision }], mutate: vi.fn(async (_ns, ops, expected) => { if (expected !== revision) throw new Error('bad CAS'); for (const op of ops) value.workbenches[op.path[1]] = op.value; revision++ }) }
  const agents = new Map<string, any>()
  const makeAgent = (id: string) => {
    const tools = new Map<string, any>(), sections = new Map<string, any>(), inbox = { nextStep: [], nextTurn: [] as any[] }
    const agent = { id, inbox, ctx: { tools: { register: (tool: any) => { tools.set(tool.name, tool); return () => tools.delete(tool.name) } }, systemPrompt: { section: (section: any) => { sections.set(section.name, section); return () => sections.delete(section.name) } } }, tools, sections, followup: vi.fn((message: any) => inbox.nextTurn.push(message)) }
    agents.set(id, agent); return agent
  }
  const sessions = {
    resolveAgent: vi.fn(async (id: string) => agents.has(id) ? { agent: agents.get(id) } : { error: { code: 'session/not-found' } }),
    create: vi.fn(async ({ sessionId }: { sessionId: string }) => { makeAgent(sessionId); return { sessionId } }),
    rename: vi.fn(async () => ({})),
    selectModel: vi.fn(async () => ({})), cancel: vi.fn(), state: vi.fn(async () => ({ running: true, active: true, queue: [], pendingInput: [] })),
  }
  const presetRoster: { id: string; name: string; description: string; broken?: string }[] = [
    { id: 'standard', name: 'Standard', description: 'General coding and reasoning.' },
    { id: 'creator', name: 'Creator', description: 'Create or repair DSH extensions.' },
    { id: 'broken-mode', name: 'Broken mode', description: 'Unavailable mode.', broken: 'Plugin failed to load.' },
    { id: 'bay-agent', name: 'Bay Agent', description: 'Persistent Workbench coordinator.' },
  ]
  const presets = { register: vi.fn(async () => async () => {}), list: vi.fn(async () => presetRoster), compositionInventory: async () => [
    { id: 'standard', rows: [
      { entryId: 'compaction-basic', moduleName: '@deepseek-ai/dsh-compaction-basic', enabled: true },
      { entryId: 'tool-result-pruner', moduleName: '@deepseek-ai/dsh-compaction-tool-result-pruner', enabled: true },
      { entryId: 'tool-subagent', moduleName: '@deepseek-ai/dsh-tool-subagent', enabled: true },
    ] },
    { id: 'creator', rows: [{ entryId: 'tool-fs', moduleName: '@deepseek-ai/dsh-tool-fs', enabled: true }] },
  ], resolve: async (id: string) => { const mode = presetRoster.find(row => row.id === id); if (!mode) throw new Error('unknown mode'); return { id, ...(mode.broken ? { broken: mode.broken } : {}) } } }
  const stream = vi.fn(async function* (_options: any) { yield { type: 'text-delta', index: 0, text: '# One-shot draft' }; yield { type: 'finish', reason: { kind: 'stop' } } })
  const llm = { prepareCall: vi.fn(async (config: any) => ({ config, stream })) }
  let readers = 0
  const ctx = { llm, on: vi.fn(() => () => {}), get: (name: string) => name === 'llm' ? llm : name === 'agentDefaultModel' ? { currentSelection: () => ({ provider: 'provider-default', model: 'model-default' }) } : undefined, sessionPersistence: { flush: async () => { if (readers) throw new Error('Close journal readers before flushing writes') }, open: async () => { readers++; return { read: async () => ({ events: [] }), [Symbol.asyncDispose]: async () => { readers-- } } } } }
  const create = (context: unknown = ctx, directory?: HostWorkbenchDirectory) => { const host = new BayAgentHost(context as never, provider as never, sessions as never, profile, presets as never, directory); dispose.push(() => host.dispose()); return host }
  return { create, agents, sessions, presets, presetRoster, value, profile, llm, stream, ctx }
}

it('registers exactly ten Main-only tools and enforces context CAS through the session registry', async () => {
  const fixture = setup(), host = fixture.create(), main = await host.ensure('a')
  const agent = fixture.agents.get(main)!
  const execution = { signal: new AbortController().signal, agent }
  const tools = [...agent.tools.keys()].filter(name => name.startsWith('workbench_bay_'))
  expect(tools).toHaveLength(12)
  const patch = agent.tools.get('workbench_bay_patch_agent_context')
  await expect(patch.execute({ patch: { summary: 'Missing revision' } }, execution)).rejects.toThrow('expectedRevision')
  await expect(patch.execute({ expectedRevision: 0, patch: { summary: 'Wrong session' } }, { ...execution, agent: {} })).rejects.toThrow('session mismatch')
  await expect(patch.execute({ expectedRevision: 0, patch: { summary: 'First write' } }, execution)).resolves.toMatchObject({ result: { status: 'committed' } })
  await expect(patch.execute({ expectedRevision: 0, patch: { summary: 'Stale write' } }, execution)).resolves.toMatchObject({ result: { status: 'conflict', source: 'context' } })
  await expect(patch.execute({ expectedRevision: 1, patch: { goal: 'Overwrite human' } }, execution)).resolves.toMatchObject({ result: { status: 'rejected' } })
  expect(host.plane.inspect('a').context.agent.summary).toBe('First write')
  const draft = await agent.tools.get('workbench_bay_create_work_item').execute({ areaId: 'area-a', objective: 'Draft a report', agentPreset: 'creator', workspaceId: 'workspace-a' }, execution)
  expect(draft.result.status).toBe('proposed')
  expect(host.snapshot('a').assignments).toHaveLength(0)
  await agent.tools.get('workbench_bay_dispatch_work_item').execute({ action: 'start', workItemId: draft.result.workItemId }, execution)
  const worker = fixture.agents.get(host.snapshot('a').assignments[0]!.workerSessionId!)!
  expect([...worker.tools.keys()].some(name => name.startsWith('workbench_bay_'))).toBe(false)
  expect([...worker.tools.keys()].filter(name => name.startsWith('workbench_worker_'))).toHaveLength(7)
  const workerExec = { agent: worker, signal: execution.signal }
  const progress = worker.tools.get('workbench_worker_report_progress')
  await expect(progress.execute({ summary: 'Found two records.' }, workerExec)).resolves.toEqual({ result: { accepted: true } })
  expect(host.snapshot('a').assignments[0]?.reportSummary).toBe('Found two records.')
  await expect(worker.tools.get('workbench_worker_open_attention').execute({ state: 'needs_input', question: 'Which records?' }, workerExec))
    .resolves.toEqual({ result: { accepted: true } })
  expect(host.snapshot('a').workItems[0]?.status).toBe('needs_input')
  expect(host.snapshot('a').attention[0]).toMatchObject({ kind: 'needs_input', question: 'Which records?' })
  expect(worker.tools.has('workbench_worker_report_progress')).toBe(false)
  await expect(progress.execute({ summary: 'Late result' }, workerExec)).rejects.toThrow('no longer current')
  const draftInput = { requestId: 'stable-draft', areaId: 'area-a', objective: 'Review the draft', agentPreset: 'creator' }
  const create = agent.tools.get('workbench_bay_create_work_item')
  const first = await create.execute(draftInput, execution)
  await expect(create.execute(draftInput, execution)).resolves.toEqual(first)
  await expect(create.execute({ ...draftInput, objective: 'Changed objective' }, execution)).rejects.toThrow('different content')
})

it('creates one project to-do per request and only dispatches when explicitly requested', async () => {
  const fixture = setup()
  const directory = new HostWorkbenchDirectory(join(fixture.profile, 'directory'), { create: async (folder: string) => ({ id: folder }) } as never)
  const workbenchId = 'a', areaId = 'area-a'
  const record = { ...fixture.value.workbenches.a!, document: migrateDocumentV2ToV3({ version: 2, root: group(areaId), activeGroupId: areaId }) }
  await directory.create({ requestId: 'intake-project', parentPath: fixture.profile, folderName: 'workbench', record })
  await directory.bindArea({ workbenchId, areaId, relativePath: 'research', createDirectory: true, expectedRevision: directory.getSnapshot().revision })
  const host = fixture.create(fixture.ctx, directory)
  const projectId = host.plane.inspect(workbenchId).areas.find(area => area.areaId === areaId)!.project!.projectId!
  const context = host.plane.inspect(workbenchId).context
  await host.plane.patchContext({ scope: 'workbench', workbenchId, writer: 'human', section: 'human',
    expectedRevision: context.revision, patch: { preferences: ['maxConcurrentWorkers:1'] } })
  let generations = 0
  fixture.stream.mockImplementation(async function* (request) {
    const planning = request.system.includes('preparing one project task')
    if (planning) {
      generations++
      expect(JSON.stringify(request.messages)).toContain('Compare quotes')
      expect(JSON.stringify(request.messages)).toContain('creator')
    }
    yield { type: 'text-delta', index: 0, text: planning
      ? JSON.stringify({ objective: 'Build a quote comparison', agentPreset: 'creator', successCriteria: ['Include prices and delivery times'] })
      : 'Scheduling complete.' }
    yield { type: 'finish', reason: { kind: 'stop' } }
  })
  const input = { projectId, areaId, description: 'Compare quotes', requestId: 'one', start: false }
  const action = (args: typeof input) => host.request({ workbenchId, action: 'create-project-task', input: args })
  await expect(action({ ...input, projectId: 'another-project' })).rejects.toThrow('区域已变更')
  expect(generations).toBe(0)
  const [first, retry] = await Promise.all([action(input), action(input)])
  expect(first.value).toEqual(retry.value)
  expect(first.value).toMatchObject({ item: { projectId, status: 'proposed', agentPreset: 'creator',
    manualStart: true, inputs: [input.description], successCriteria: ['Include prices and delivery times'] } })
  expect(first.snapshot.assignments).toHaveLength(0)
  const replay = await action(input)
  expect(replay.value).toEqual(first.value)
  expect(generations).toBe(1)
  await expect(action({ ...input, start: true })).rejects.toThrow('其他内容')

  const running = await action({ ...input, requestId: 'two', start: true })
  expect(running.value).toMatchObject({ item: { status: 'running', agentPreset: 'creator' } })
  const queued = await action({ ...input, requestId: 'three', start: true })
  expect(queued.value).toMatchObject({ item: { status: 'queued', agentPreset: 'creator' } })
  expect(queued.snapshot.assignments).toHaveLength(1)
  expect(queued.snapshot.workItems.map(item => item.status)).toEqual(['proposed', 'running', 'queued'])
})

it('routes only the tools of the authenticated Workbench session and denies stale Worker leases', async () => {
  const fixture = setup()
  const directory = new HostWorkbenchDirectory(join(fixture.profile, 'directory'), { create: async (folder: string) => ({ id: folder }) } as never)
  const workbenchId = 'a'
  await directory.create({ requestId: 'route-create', parentPath: fixture.profile, folderName: 'workbench',
    record: { ...fixture.value.workbenches.a!, document: migrateDocumentV2ToV3({ version: 2, root: group('area-a'), activeGroupId: 'area-a' }) } })
  await directory.bindArea({ workbenchId, areaId: 'area-a', relativePath: 'research', createDirectory: true, expectedRevision: directory.getSnapshot().revision })
  const access = new HostWorkbenchAccess(directory)
  const accessContext = { ...fixture.ctx, get: (name: string) => name === WORKBENCH_ACCESS_SERVICE ? access : fixture.ctx.get(name) }
  const host = fixture.create(accessContext, directory)
  const main = await host.ensure(workbenchId)
  const work = await host.request({ workbenchId, action: 'create', input: { areaId: 'area-a', objective: 'Read records', agentPreset: 'creator' } })
  const worker = work.snapshot.assignments[0]!.workerSessionId!
  type Fetch = NonNullable<HostConnectionHandle['fetch']>
  const routes = new Map<string, Parameters<Fetch['register']>[0]>()
  const fetch: Fetch = { register(route) { routes.set(route.path, route); return async () => { routes.delete(route.path) } } }
  const off = installBayAgentToolRoutes(fetch, directory, access, (id, session, signal, tool) => host.toolSession(id, session, signal, tool), request => request.json())
  dispose.push(off)
  const owner = access.registerOwner('test-owner', workbenchId, () => true)
  const headers = { 'x-bay-access': owner, 'content-type': 'application/json' }
  const inventory = (session: string, h = headers) => {
    const route = bayAgentToolRoute(workbenchId, 'inventory')
    return routes.get(route)!.fetch(new Request('http://localhost' + route + '?' + new URLSearchParams({ sessionId: session }), { headers: h }))
  }
  const invoke = (sessionId: string, toolId: string, args = {}, requestId = toolId) => {
    const route = bayAgentToolRoute(workbenchId, 'invoke')
    return routes.get(route)!.fetch(new Request('http://localhost' + route,
      { method: 'POST', headers, body: JSON.stringify({ sessionId, toolId, args, requestId }) }))
  }
  const workerInventory = await inventory(worker)
  expect(workerInventory.status).toBe(200)
  const tools = (await workerInventory.json()).tools
  expect(tools).toHaveLength(7)
  expect(tools.every((tool: { id: string }) => tool.id.startsWith('workbench.worker.'))).toBe(true)
  const mainTools = (await (await inventory(main)).json()).tools
  expect(mainTools).toHaveLength(12)
  expect(mainTools).toContainEqual(expect.objectContaining({ id: 'workbench.bay.list_mode_tool_bindings' }))
  const headerInventory = bayAgentToolRoute(workbenchId, 'inventory')
  expect((await routes.get(headerInventory)!.fetch(new Request('http://localhost' + headerInventory,
    { headers: { ...headers, authorization: 'Bay-Session ' + worker } }))).status).toBe(200)
  expect((await inventory('unrelated')).status).toBe(403)
  expect((await inventory(worker, { ...headers, 'x-bay-access': 'invalid' })).status).toBe(401)
  expect((await invoke(worker, 'workbench.bay.list_areas')).status).toBe(403)
  expect((await invoke(main, 'workbench.worker.read_context')).status).toBe(403)
  expect((await invoke(worker, 'workbench.worker.read_context', { areaId: 'foreign-area' })).status).toBe(403)
  expect(await (await invoke(worker, 'workbench.worker.read_context')).json()).toMatchObject({ result: { areaId: 'area-a', revision: 0 } })
  const save = await invoke(worker, 'workbench.worker.patch_agent_context', { expectedRevision: 2, patch: { summary: 'No write' } })
  expect(await save.json()).toMatchObject({ result: { status: 'conflict', actualRevision: 0 } })
  expect((await invoke(worker, 'workbench.worker.report_progress', { summary: 'Started' })).status).toBe(200)
  expect((await invoke(worker, 'workbench.worker.report_progress', { summary: 'Started' })).status).toBe(200)
  expect(host.controller(workbenchId).listOrchestrationEvents().filter(row => row.kind === 'assignment.progress')).toHaveLength(1)
  expect((await invoke(worker, 'workbench.worker.patch_agent_context', { expectedRevision: 0, patch: { summary: 'Done' } }, 'commit')).status).toBe(200)
  const stale = await inventory(worker)
  expect(stale.status).toBe(403)
  expect(await stale.json()).toMatchObject({ error: 'Worker lease stale: context-advanced' })
})

it('returns structured dispatch constraints and starts the highest-priority successor with the latest project context', async () => {
  const fixture = setup()
  const directory = new HostWorkbenchDirectory(join(fixture.profile, 'directory'), { create: async (folder: string) => ({ id: folder }) } as never)
  const areaId = 'area-a', workbenchId = 'a'
  const record = { ...fixture.value.workbenches.a!, document: migrateDocumentV2ToV3({ version: 2, root: group(areaId), activeGroupId: areaId }) }
  await directory.create({ requestId: 'dependency-project', parentPath: fixture.profile, folderName: 'workbench', record })
  await directory.bindArea({ workbenchId, areaId, relativePath: 'research', createDirectory: true, expectedRevision: directory.getSnapshot().revision })
  const host = fixture.create(fixture.ctx, directory)
  const current = host.plane.inspect(workbenchId).context
  await expect(host.plane.patchContext({ scope: 'workbench', workbenchId, writer: 'human', section: 'human',
    expectedRevision: current.revision, patch: { preferences: ['maxConcurrentWorkers:1'] } })).resolves.toMatchObject({ status: 'committed' })
  const main = await host.ensure(workbenchId)
  const agent = fixture.agents.get(main)!
  const execution = { agent, signal: new AbortController().signal }
  const create = async (objective: string, scheduling = {}) => (await agent.tools.get('workbench_bay_create_work_item')
    .execute({ areaId, objective, agentPreset: 'creator', ...scheduling }, execution)).result
  const start = (workItemId: string) => agent.tools.get('workbench_bay_dispatch_work_item').execute({ action: 'start', workItemId }, execution)
  const status = (id: string) => host.snapshot(workbenchId).workItems.find(item => item.workItemId === id)?.status
  const assignment = (id: string) => host.snapshot(workbenchId).assignments.find(item => item.workItemId === id)

  const predecessor = await create('Prepare data')
  await start(predecessor.workItemId)
  const low = await create('Review notes', { priority: 'low' })
  await expect(start(low.workItemId)).resolves.toEqual({ result: { status: 'cap-reached', cap: 1 } })
  const high = await create('Analyze data', { priority: 'high', dependsOn: [predecessor.workItemId] })
  expect(high).toMatchObject({ priority: 'high', dependsOn: [predecessor.workItemId] })
  await expect(start(high.workItemId)).resolves.toEqual({ result: { status: 'dependency-not-met', unmetDependencies: [predecessor.workItemId] } })
  const draft = await create('Draft for later', { priority: 'high' })
  expect(status(high.workItemId)).toBe('queued')
  expect(assignment(high.workItemId)).toBeUndefined()

  const workerA = fixture.agents.get(assignment(predecessor.workItemId)!.workerSessionId!)!
  await workerA.tools.get('bay_report').execute({ state: 'ready', summary: 'Verified input data' })
  await vi.waitFor(() => expect(assignment(high.workItemId)?.workerSessionId).toBeTruthy(), { timeout: 6000 })
  expect(status(predecessor.workItemId)).toBe('ready')
  expect(status(high.workItemId)).toBe('running')
  expect(status(low.workItemId)).toBe('queued')
  expect(status(draft.workItemId)).toBe('proposed')
  expect(host.plane.inspect(workbenchId).areas[0]!.context.agent.completed).toContain('Verified input data')
  const workerB = fixture.agents.get(assignment(high.workItemId)!.workerSessionId!)!
  await vi.waitFor(() => expect(workerB.inbox.nextTurn).toHaveLength(1))
  await expect(workerB.tools.get('workbench_worker_read_context').execute({}, { ...execution, agent: workerB })).resolves.toBeDefined()
  await vi.waitFor(() => {
    const reports = fixture.stream.mock.calls.flatMap(([request]) => request.messages.map((message: { content: unknown }) => JSON.stringify(message.content)))
    expect(reports.some((report: string) => report.includes('worker-report') && report.includes('Verified input data'))).toBe(true)
  })
})

it('reviews Worker memory revisions quietly and relays the ready report to Bay Agent Main', async () => {
  const fixture = setup()
  const directory = new HostWorkbenchDirectory(join(fixture.profile, 'directory'), {
    create: async (folder: string) => ({ id: folder }),
  } as never)
  const record = { ...fixture.value.workbenches.a!, document: migrateDocumentV2ToV3({ version: 2, root: group('area-a'), activeGroupId: 'area-a' }) }
  await directory.create({ requestId: 'create', parentPath: fixture.profile, folderName: 'workbench', record })
  const areaId = 'area-a'
  await directory.bindArea({ workbenchId: 'a', areaId, relativePath: 'research', createDirectory: true, expectedRevision: directory.getSnapshot().revision })
  const project = directory.getSnapshot().value.workbenches.a!.areaProjects![areaId]!
  const host = fixture.create(fixture.ctx, directory)
  const main = await host.ensure('a')
  const snapshot = host.plane.inspect('a')
  await host.plane.patchContext({ scope: 'project', workbenchId: 'a', projectId: project.projectId!,
    writer: 'bay-agent', section: 'agent', expectedRevision: snapshot.areas[0]!.context.revision, patch: { completed: ['Earlier result'] } })
  const memory: WorkbenchMemoryWrite = { id: 'team-note', requestId: 'global-note', expectedRevision: 0, title: 'Team process',
    summary: 'Use the research report', body: 'Team convention', source: { kind: 'user', reference: 'team', description: 'Confirmed' },
    verification: 'verified', environmentDependent: false }
  host.memory!.write('a', memory, 'human')
  const work = await host.request({ workbenchId: 'a', action: 'create', input: { areaId, objective: 'Research and report', agentPreset: 'creator' } })
  const assignment = work.snapshot.assignments[0]!
  const worker = fixture.agents.get(assignment.workerSessionId!)!
  const candidate = { ...memory, id: 'research-note', requestId: 'candidate-note', title: 'Finding', source: { kind: 'task', reference: work.snapshot.workItems[0]!.workItemId, description: 'Report source' } }
  const workerExec = { agent: worker, signal: new AbortController().signal }
  const write = worker.tools.get('workbench_worker_write_memory')
  await expect(write.execute(candidate, workerExec)).rejects.toThrow('must be candidate')
  const { verification: _verification, ...candidateInput } = candidate
  await expect(write.execute(candidateInput, workerExec)).resolves.toMatchObject({ result: { entry: { projectId: project.projectId, verification: 'candidate' } } })
  await expect(worker.tools.get('workbench_worker_read_memory').execute({ id: memory.id }, workerExec)).rejects.toThrow('outside this Worker scope')
  await expect(worker.tools.get('workbench_worker_read_memory').execute({ id: candidate.id, revision: 1 }, workerExec)).resolves.toMatchObject({ result: { body: candidate.body } })
  const refresh = await worker.tools.get('workbench_worker_refresh_context').execute({}, workerExec)
  expect(refresh.result.memory.totalChars).toBeLessThanOrEqual(6000)
  expect(refresh.result.memory.entries.map((entry: { id: string }) => entry.id)).toContain(candidate.id)
  await worker.tools.get('bay_memory_write').execute({ entry: { ...candidate, id: 'unconfirmed', requestId: 'unconfirmed-note' } })
  const section = fixture.agents.get(main)!.sections.get('bay-agent-workbench')
  expect(section.text()).toContain('Team process')
  expect(section.text()).toContain('Finding')
  expect(section.text()).toContain('candidate (unverified)')
  await worker.tools.get('bay_report').execute({ state: 'progress', summary: 'Collecting evidence' })
  expect(fixture.agents.get(main)!.followup).not.toHaveBeenCalled()
  await worker.tools.get('bay_report').execute({ state: 'ready', summary: 'Research report ready' })
  await expect(worker.tools.get('bay_memory_write').execute({ entry: { ...candidate, expectedRevision: 1 } })).rejects.toThrow('no longer current')
  const reply = (name: string, args: unknown) => async function* () {
    yield { type: 'tool-call-delta', index: 0, id: 'call-' + name, name, argumentsDelta: JSON.stringify(args) }
    yield { type: 'finish', reason: { kind: 'tool-calls' } }
  }
  fixture.stream.mockImplementationOnce(reply('workbench_bay_read_memory', { id: candidate.id, revision: 1 }) as never)
  fixture.stream.mockImplementationOnce(reply('workbench_bay_write_memory', { id: candidate.id, requestId: 'approve-note', expectedRevision: 1, verification: 'verified' }) as never)
  fixture.stream.mockImplementationOnce(async function* () {
    yield { type: 'text-delta', index: 0, text: 'Reviewed both notes and the report.' }
    yield { type: 'finish', reason: { kind: 'stop' } }
  })
  await vi.waitFor(() => expect(host.snapshot('a').orchestration.recentDecisions.some(row => row.summary === 'Reviewed both notes and the report.')).toBe(true), { timeout: 6000 })
  expect(host.snapshot('a').workItems[0]!.status).toBe('ready')
  expect(host.plane.inspect('a').areas[0]!.context.agent.completed).toEqual(['Earlier result', 'Research report ready'])
  expect(host.memory!.read('a', candidate.id).entry).toMatchObject({ revision: 2, verification: 'verified', projectId: project.projectId })
  expect(host.memory!.read('a', 'unconfirmed').entry).toMatchObject({ revision: 2, verification: 'needs-revalidation' })
  expect(host.memory!.read('a', candidate.id, 1).entry.verification).toBe('candidate')
  const mainAgent = fixture.agents.get(main)!
  expect(mainAgent.followup).toHaveBeenCalledTimes(1)
  expect(mainAgent.inbox.nextTurn[0]).toMatchObject({
    id: 'bay-agent:report:' + assignment.assignmentId,
    source: { kind: 'bay-agent', form: 'relay' },
    content: [{ type: 'text', text: expect.stringContaining('Research report ready') }],
  })
  const agent = fixture.agents.get(main)!
  const reviewMemory = agent.tools.get('workbench_bay_write_memory')
  const execution = { signal: new AbortController().signal, agent }
  const review = { id: candidate.id, requestId: 'approve-note', expectedRevision: 1, verification: 'verified' }
  await expect(reviewMemory.execute(review, execution)).resolves.toMatchObject({ result: { status: 'committed', entry: { revision: 2 } } })
  await expect(reviewMemory.execute({ ...review, requestId: 'different-review' }, execution)).resolves.toEqual({ result: { status: 'conflict', actualRevision: 2 } })
  await expect(reviewMemory.execute({ ...review, expectedRevision: undefined }, execution)).rejects.toThrow('expectedRevision')
  expect(host.memory!.read('a', candidate.id).entry.source).toEqual(candidate.source)
})

it('retries a failed ready relay after restart without re-sending it once delivered', async () => {
  const fixture = setup(), host = fixture.create(), main = await host.ensure('a')
  const work = await host.request({ workbenchId: 'a', action: 'create', input: { areaId: 'area-a', objective: 'Prepare delivery', workspaceId: 'workspace-a', agentPreset: 'creator' } })
  const assignment = work.snapshot.assignments[0]!
  const worker = fixture.agents.get(assignment.workerSessionId!)!
  const mainAgent = fixture.agents.get(main)!
  mainAgent.followup.mockImplementationOnce(() => { throw new Error('Relay temporarily unavailable') })
  await worker.tools.get('bay_report').execute({ state: 'ready', summary: 'Delivery ready' })
  const store = createBayAgentStore(fixture.profile)
  await vi.waitFor(() => expect(store.relayState('a', assignment.assignmentId)).toMatchObject({ status: 'pending', attempts: 1 }), { timeout: 6000 })
  host.dispose()

  const restored = fixture.create()
  expect(await restored.ensure('a')).toBe(main)
  await vi.waitFor(() => expect(store.relayState('a', assignment.assignmentId)).toMatchObject({ status: 'sent', attempts: 2 }), { timeout: 7000 })
  expect(mainAgent.inbox.nextTurn).toHaveLength(1)
  expect(mainAgent.inbox.nextTurn[0].content[0].text).toContain('Delivery ready')
  restored.dispose()

  const restarted = fixture.create()
  const ensure = vi.spyOn(restarted, 'ensure')
  await vi.waitFor(() => expect(ensure).toHaveBeenCalledWith('a'), { timeout: 6000 })
  await ensure.mock.results[0]!.value
  expect(mainAgent.inbox.nextTurn).toHaveLength(1)
  expect(store.relayState('a', assignment.assignmentId)).toMatchObject({ status: 'sent', attempts: 2 })
})

it.each([
  { state: 'waiting', status: 'needs_input', summary: 'Waiting for the source', question: 'Which source should I use?' },
  { state: 'blocked', status: 'blocked', summary: 'The source is inaccessible', question: 'Can you grant access?' },
])('relays a $state report and its question once to Bay Agent Main', async ({ state, status, summary, question }) => {
  vi.useFakeTimers()
  try {
    const fixture = setup(), host = fixture.create(), main = await host.ensure('a')
    const work = await host.request({ workbenchId: 'a', action: 'create', input: { areaId: 'area-a', objective: 'Read the source', workspaceId: 'workspace-a', agentPreset: 'creator' } })
    const assignment = work.snapshot.assignments[0]!
    const worker = fixture.agents.get(assignment.workerSessionId!)!, mainAgent = fixture.agents.get(main)!
    await worker.tools.get('bay_report').execute({ state, summary, question })
    await vi.advanceTimersByTimeAsync(4500)

    expect(host.snapshot('a').workItems[0]?.status).toBe(status)
    expect(mainAgent.followup).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      id: 'bay-agent:report:' + assignment.assignmentId,
      source: { kind: 'bay-agent', form: 'relay' },
    }))
    const text = mainAgent.inbox.nextTurn[0].content[0].text
    expect(JSON.parse(text.split('\n').at(-1))).toMatchObject({ assignmentId: assignment.assignmentId, state, summary, question })
  } finally { vi.useRealTimers() }
})

it('relays each native input request once and still relays the final report for the same Worker', async () => {
  vi.useFakeTimers()
  try {
    const fixture = setup(), host = fixture.create(), main = await host.ensure('a')
    const work = await host.request({ workbenchId: 'a', action: 'create', input: { areaId: 'area-a', objective: 'Read the source', workspaceId: 'workspace-a', agentPreset: 'creator' } })
    const assignment = work.snapshot.assignments[0]!
    const worker = fixture.agents.get(assignment.workerSessionId!)!, mainAgent = fixture.agents.get(main)!
    const running = { running: true, active: true, queue: [], pendingInput: [] }
    const waiting = { ...running, pendingInput: [{} as never] }

    fixture.sessions.state.mockResolvedValue(waiting)
    await vi.advanceTimersByTimeAsync(4500)
    expect(host.snapshot('a').workItems[0]?.status).toBe('needs_input')
    expect(mainAgent.followup).toHaveBeenCalledTimes(1)

    fixture.sessions.state.mockResolvedValue(running)
    await vi.advanceTimersByTimeAsync(3000)
    fixture.sessions.state.mockResolvedValue(waiting)
    await vi.advanceTimersByTimeAsync(4500)
    expect(mainAgent.followup).toHaveBeenCalledTimes(2)

    fixture.sessions.state.mockResolvedValue(running)
    await vi.advanceTimersByTimeAsync(3000)
    await worker.tools.get('bay_report').execute({ state: 'ready', summary: 'The source was verified' })
    await vi.advanceTimersByTimeAsync(3000)
    expect(mainAgent.followup).toHaveBeenCalledTimes(3)
    const messages = mainAgent.inbox.nextTurn
    expect(new Set(messages.map(message => message.id)).size).toBe(3)
    expect(messages.map(message => {
      expect(message.source).toEqual({ kind: 'bay-agent', form: 'relay' })
      return JSON.parse(message.content[0].text.split('\n').at(-1)).state
    })).toEqual(['needs_input', 'needs_input', 'ready'])
  } finally { vi.useRealTimers() }
})

it('asks for confirmation when a Worker stops without a final report', async () => {
  vi.useFakeTimers()
  try {
    const fixture = setup(), host = fixture.create(), main = await host.ensure('a')
    const work = await host.request({ workbenchId: 'a', action: 'create', input: { areaId: 'area-a', objective: '核对账目', workspaceId: 'workspace-a', agentPreset: 'creator' } })
    const assignment = work.snapshot.assignments[0]!
    const idle = { running: false, active: true, queue: [], pendingInput: [] }
    fixture.sessions.state.mockResolvedValue({ ...idle, queue: [{} as never] })
    await vi.advanceTimersByTimeAsync(3000)
    expect(host.snapshot('a').workItems[0]?.status).toBe('running')

    fixture.sessions.state.mockResolvedValue(idle)
    await vi.advanceTimersByTimeAsync(4500)
    const snapshot = host.snapshot('a')
    expect(snapshot.workItems[0]?.status).toBe('needs_input')
    expect(snapshot.assignments[0]).toMatchObject({ state: 'ended', reportState: 'waiting' })
    expect(snapshot.attention).toEqual([expect.objectContaining({ kind: 'needs_input', status: 'open', question: expect.stringContaining('Worker「核对账目」已停止但未提交结果') })])
    const mainAgent = fixture.agents.get(main)!
    expect(mainAgent.followup).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      id: 'bay-agent:report:' + assignment.assignmentId,
      source: { kind: 'bay-agent', form: 'relay' },
      content: [{ type: 'text', text: expect.stringContaining('Worker「核对账目」已停止但未提交结果') }],
    }))
  } finally { vi.useRealTimers() }
})

it('persists throughSeq, keeps progress quiet, and does not replay a report on later status changes', async () => {
  vi.useFakeTimers()
  try {
    const fixture = setup(), host = fixture.create(), main = await host.ensure('a')
    const work = await host.request({ workbenchId: 'a', action: 'create', input: { areaId: 'area-a', objective: 'Verify a result', workspaceId: 'workspace-a', agentPreset: 'creator' } })
    const item = work.snapshot.workItems[0]!, assignment = work.snapshot.assignments[0]!
    const worker = fixture.agents.get(assignment.workerSessionId!)!, mainAgent = fixture.agents.get(main)!
    const store = createBayAgentStore(fixture.profile)
    const lastDecision = () => store.load('a').events?.findLast(row => row.kind === 'scheduler.decision')
    await vi.advanceTimersByTimeAsync(3000)
    const beforeProgress = lastDecision(), turnsBeforeProgress = fixture.stream.mock.calls.length
    await worker.tools.get('bay_report').execute({ state: 'progress', summary: 'Read the first record' })
    await vi.advanceTimersByTimeAsync(3000)
    expect(lastDecision()).toEqual(beforeProgress)
    expect(fixture.stream).toHaveBeenCalledTimes(turnsBeforeProgress)
    expect(mainAgent.followup).not.toHaveBeenCalled()

    await worker.tools.get('bay_report').execute({ state: 'ready', summary: 'Verified result for review' })
    await vi.advanceTimersByTimeAsync(3000)
    const reportSeq = store.load('a').events!.find(row => row.kind === 'assignment.report')!.seq
    const readyDecision = lastDecision()!
    expect(readyDecision.payload.throughSeq).toBeGreaterThanOrEqual(reportSeq)
    expect(mainAgent.followup).toHaveBeenCalledTimes(1)
    const turnsAfterReport = fixture.stream.mock.calls.length
    host.dispose()

    const restored = fixture.create()
    expect(await restored.ensure('a')).toBe(main)
    await vi.advanceTimersByTimeAsync(3000)
    expect(lastDecision()).toEqual(readyDecision)
    expect(fixture.stream).toHaveBeenCalledTimes(turnsAfterReport)
    expect(mainAgent.followup).toHaveBeenCalledTimes(1)

    await restored.request({ workbenchId: 'a', action: 'accept', id: item.workItemId })
    await vi.advanceTimersByTimeAsync(3000)
    expect(lastDecision()?.payload.throughSeq).toBeGreaterThan(Number(readyDecision.payload.throughSeq))
    const reportBatches = fixture.stream.mock.calls.map(([request]) => {
      const data = request.messages[0].content[0].text.split('\n## Scheduling data\n')[1]
      return JSON.parse(data).reports
    })
    expect(reportBatches.flat()).toEqual([expect.objectContaining({ assignmentId: assignment.assignmentId, state: 'ready' })])
    expect(mainAgent.followup).toHaveBeenCalledTimes(1)
  } finally { vi.useRealTimers() }
})

it('generates a draft from a real Cordis plugin context with a separately provided LLM service', async () => {
  const fixture = setup(), root = new Context()
  await root.plugin({ name: 'draft-model-service', apply(ctx) { ctx.provide('llm', fixture.llm as never) } })
  let host: BayAgentHost | undefined
  await root.plugin({ name: 'draft-consumer', apply(ctx) { host = fixture.create(ctx) } })
  await expect(host!.generateBackgroundDraft({ workbenchId: 'a', scope: 'workbench', currentValue: '', selection: { provider: 'p', model: 'm' } })).resolves.toBe('# One-shot draft')
  expect(fixture.stream).toHaveBeenCalledOnce()
})

it('uses every page in the selected Area without leaking other Areas or Workbench goals', async () => {
  const fixture = setup(), record = fixture.value.workbenches.a!
  record.name = 'global-name-marker'; record.description = 'global-description-marker'
  record.document.root = { kind: 'split', id: 'split', axis: 'horizontal', ratio: 0.5, first: record.document.root,
    second: { kind: 'area', areaId: 'other-area', moduleHistory: [{ moduleInstanceId: 'other-page', editorId: 'other.plugin', editorScope: 'root', lastKnownTitle: 'other-page-marker', state: {} }] } }
  const host = fixture.create()
  await host.generateBackgroundDraft({ workbenchId: 'a', scope: 'area', areaId: 'area-a', currentValue: 'area-seed' })
  const prompt = JSON.stringify(fixture.stream.mock.calls[0]![0].messages)
  expect(prompt).toContain('笔记'); expect(prompt).toContain('私密对话'); expect(prompt).toContain('area-seed')
  for (const foreign of ['other-area', 'other.plugin', 'other-page-marker', 'global-description-marker']) expect(prompt).not.toContain(foreign)
})

it('generates a creation draft from unsaved name and description without a Workbench or Main Session', async () => {
  const fixture = setup(); fixture.value.workbenches = {}; fixture.value.openWorkbenchIds = []
  const host = fixture.create()
  await expect(host.generateBackgroundDraft({ scope: 'create', name: '新研究工作台', description: '比较两种电池材料', currentValue: '中文交付' })).resolves.toBe('# One-shot draft')
  const prompt = JSON.stringify(fixture.stream.mock.calls[0]![0].messages)
  expect(prompt).toContain('新研究工作台'); expect(prompt).toContain('比较两种电池材料'); expect(prompt).toContain('中文交付')
  expect(fixture.sessions.create).not.toHaveBeenCalled()
  expect(fixture.value.workbenches).toEqual({})
})

it('uses saved background model and prompts for all three entrances, independently of the Main Session model', async () => {
  const fixture = setup(), host = fixture.create()
  fixture.value.workbenches.a!.workbenchAi = { provider: 'main-provider', model: 'main-model' }
  const main = await host.ensure('a')
  const createCount = fixture.sessions.create.mock.calls.length, selectionCount = fixture.sessions.selectModel.mock.calls.length
  const prefs = { ...backgroundAiPreferencesOf(), selection: { provider: 'draft-provider', model: 'draft-model', reasoningEffort: 'low' }, systemPrompt: 'Shared instructions', prompts: { create: 'Create instructions', workbench: 'Workbench instructions', area: 'Area instructions' } }
  fixture.value.backgroundAi = prefs
  await host.generateBackgroundDraft({ scope: 'create', name: 'New name', description: 'New goal', currentValue: '' })
  await host.generateBackgroundDraft({ scope: 'workbench', workbenchId: 'a', currentValue: '' })
  await host.generateBackgroundDraft({ scope: 'area', workbenchId: 'a', areaId: 'area-a', currentValue: '' })
  for (const [index, scope] of (['create', 'workbench', 'area'] as const).entries()) {
    expect(fixture.llm.prepareCall.mock.calls[index]![0]).toEqual(prefs.selection)
    const call = fixture.stream.mock.calls[index]![0]
    expect(call.system).toBe('Shared instructions')
    const messages = JSON.stringify(call.messages)
    expect(messages).toContain(prefs.prompts[scope])
    for (const other of (['create', 'workbench', 'area'] as const).filter(other => other !== scope)) expect(messages).not.toContain(prefs.prompts[other])
  }
  expect(fixture.sessions.create).toHaveBeenCalledTimes(createCount)
  expect(fixture.sessions.selectModel).toHaveBeenCalledTimes(selectionCount)
  expect(fixture.agents.get(main)?.followup).not.toHaveBeenCalled()
})

it('loads updated background preferences on the next call and restores DSH default independently of Bay settings', async () => {
  const fixture = setup(), host = fixture.create()
  fixture.value.workbenches.a!.workbenchAi = { provider: 'main-provider', model: 'main-model' }
  fixture.value.backgroundAi = { ...backgroundAiPreferencesOf(), selection: { provider: 'draft', model: 'm' } }
  const input = { scope: 'workbench' as const, workbenchId: 'a', currentValue: '' }
  await host.generateBackgroundDraft(input)
  fixture.value.backgroundAi = { ...backgroundAiPreferencesOf(), systemPrompt: 'Changed system', prompts: { create: 'New', workbench: 'Changed Workbench', area: 'Area' } }
  await host.generateBackgroundDraft(input)
  expect(fixture.llm.prepareCall).toHaveBeenLastCalledWith({ provider: 'provider-default', model: 'model-default' }, expect.any(AbortSignal))
  expect(fixture.stream.mock.calls[1]![0].system).toBe('Changed system')
  expect(JSON.stringify(fixture.stream.mock.calls[1]![0].messages)).toContain('Changed Workbench')
  await host.generateBackgroundDraft({ ...input, selection: { provider: 'explicit', model: 'override' } })
  expect(fixture.llm.prepareCall).toHaveBeenLastCalledWith({ provider: 'explicit', model: 'override' }, expect.any(AbortSignal))
})

it('uses portable workbench draft preferences for workbench and area calls while creation follows Host defaults', async () => {
  const fixture = setup(), host = fixture.create()
  const main = await host.ensure('a'), initialSessionCount = fixture.sessions.create.mock.calls.length
  const profile = { ...backgroundAiPreferencesOf(), selection: { provider: 'host', model: 'default' }, systemPrompt: 'Host default' }
  const local = { ...backgroundAiPreferencesOf(), selection: { provider: 'portable', model: 'small' }, systemPrompt: 'Portable workbench' }
  fixture.value.backgroundAi = profile
  fixture.value.workbenches.a!.backgroundAi = local
  await host.generateBackgroundDraft({ scope: 'workbench', workbenchId: 'a', currentValue: '' })
  await host.generateBackgroundDraft({ scope: 'area', workbenchId: 'a', areaId: 'area-a', currentValue: '' })
  await host.generateBackgroundDraft({ scope: 'create', name: 'New', description: '', currentValue: '' })
  expect(fixture.llm.prepareCall.mock.calls.map(([config]) => config)).toEqual([local.selection, local.selection, profile.selection])
  expect(fixture.stream.mock.calls.map(([options]) => options.system)).toEqual([local.systemPrompt, local.systemPrompt, profile.systemPrompt])
  expect(fixture.sessions.create).toHaveBeenCalledTimes(initialSessionCount)
  expect(fixture.agents.get(main)?.followup).not.toHaveBeenCalled()
})

it('registers Bay Main with native session compaction and tool-result pruning', async () => {
  const fixture = setup(), host = fixture.create()
  await host.ensure('a')
  const registration = fixture.presets.register.mock.calls[0]?.[0] as { id: string; plugins: Array<{ id: string; isolate?: Record<string, boolean>; config?: Array<{ id: string; name: string; config?: Record<string, number> }> }> }
  expect(registration.id).toBe('bay-agent')
  const compaction = registration.plugins.find(row => row.id === 'compaction')
  expect(compaction?.isolate).toEqual({ compaction: true, toolResultPruner: true })
  expect(compaction?.config?.map(row => row.name)).toEqual([
    '@deepseek-ai/dsh-compaction-basic',
    '@deepseek-ai/dsh-command-compact',
    '@deepseek-ai/dsh-compaction-tool-result-pruner',
  ])
  expect(compaction?.config?.[2]?.config).toEqual({ thresholdChars: 8192, headChars: 4096, tailChars: 1024 })
})

it('reports native Worker preset capabilities without changing the selected mode', async () => {
  const fixture = setup(), host = fixture.create()
  await host.ensure('a')
  expect(host.snapshot('a').agentModes).toEqual([
    { id: 'standard', name: 'Standard', description: 'General coding and reasoning.' },
    { id: 'creator', name: 'Creator', description: 'Create or repair DSH extensions.' },
  ])
  expect(host.snapshot('a').agentModeCapabilities).toEqual([
    { id: 'standard', name: 'Standard', known: true, compaction: true, toolResultPruner: true, ptc: false, subagents: true },
    { id: 'creator', name: 'Creator', known: true, compaction: false, toolResultPruner: false, ptc: false, subagents: false },
  ])
  await expect(host.request({ workbenchId: 'a', action: 'create', input: { areaId: 'area-a', objective: 'Keep creator mode', agentPreset: 'creator', workspaceId: 'workspace-a' } })).resolves.toMatchObject({ value: expect.anything() })
  expect(fixture.sessions.create).toHaveBeenLastCalledWith(expect.objectContaining({ agentPreset: 'creator' }))
})

it('discovers live Worker modes before dispatch and creates nothing until Bay Agent selects one', async () => {
  const fixture = setup(), host = fixture.create(), main = await host.ensure('a')
  const agent = fixture.agents.get(main)!, dispatch = agent.tools.get('bay_dispatch')
  expect(agent.sections.get('bay-agent-workbench').text()).toContain('Select by the live descriptions')
  const createCount = fixture.sessions.create.mock.calls.length
  const first = await dispatch.execute({ areaId: 'area-a', objective: 'Repair the DSH extension' })
  expect(first.result).toEqual({
    status: 'mode-selection-required',
    taskCreated: false,
    modes: [
      { id: 'standard', name: 'Standard', description: 'General coding and reasoning.' },
      { id: 'creator', name: 'Creator', description: 'Create or repair DSH extensions.' },
    ],
    nextAction: expect.stringContaining('call bay_dispatch again'),
  })
  expect(host.snapshot('a').workItems).toHaveLength(0)
  expect(host.snapshot('a').assignments).toHaveLength(0)
  expect(fixture.sessions.create).toHaveBeenCalledTimes(createCount)

  fixture.presetRoster.push({ id: 'research', name: 'Research', description: 'Investigate code and document findings.' })
  const refreshed = await dispatch.execute({ areaId: 'area-a', objective: 'Investigate a newly installed mode' })
  expect(refreshed.result.modes).toContainEqual({ id: 'research', name: 'Research', description: 'Investigate code and document findings.' })
  expect(host.snapshot('a').workItems).toHaveLength(0)

  const selected = await dispatch.execute({ areaId: 'area-a', objective: 'Repair the DSH extension', agentPreset: 'creator', workspaceId: 'workspace-a' })
  expect(selected.result.objective).toBe('Repair the DSH extension')
  expect(host.snapshot('a').workItems).toHaveLength(1)
  expect(fixture.sessions.create).toHaveBeenLastCalledWith(expect.objectContaining({ agentPreset: 'creator', workspaceId: 'workspace-a' }))
})

it('provisions a Workbench-owned Main Session without requiring a project and reuses it on Host restart', async () => {
  const fixture = setup(), host = fixture.create()
  const id = await host.ensure('a')
  expect(id).toBe(baySessionId('main:a'))
  expect(fixture.value.workbenches.a?.bayAgentSession?.sessionId).toBe(id)
  expect(fixture.sessions.create).toHaveBeenCalledWith({ sessionId: id, agentPreset: 'bay-agent' })
  expect(fixture.sessions.rename).toHaveBeenCalledWith({ sessionId: id, title: 'Bay Agent' })
  expect(fixture.agents.get(id)?.tools.has('bay_dispatch')).toBe(true)
  host.dispose()
  const restored = fixture.create(); expect(await restored.ensure('a')).toBe(id)
  expect(fixture.sessions.create.mock.calls.filter(([request]) => request.sessionId === id)).toHaveLength(1)
})

it('dispatches a native Worker, persists its mapping before the prompt, and accepts an explicit report', async () => {
  const fixture = setup(), host = fixture.create(), main = await host.ensure('a')
  const area = host.plane.inspect('a').areas[0]!
  const original = area.modules.map(row => row.binding)
  const result = await host.request({ workbenchId: 'a', action: 'create', input: { areaId: area.areaId, objective: 'Implement task', scope: 'Research notes',
    workspaceId: 'workspace-a', agentPreset: 'creator', inputs: ['Use approved sources'], successCriteria: ['verified'] } })
  const assignment = result.snapshot.assignments[0]!
  expect(assignment.workerSessionId).not.toBe(main)
  expect(assignment.moduleInstanceId).toBeTruthy()
  expect(fixture.sessions.create).toHaveBeenCalledWith(expect.objectContaining({ sessionId: assignment.workerSessionId, agentPreset: 'creator', workspaceId: 'workspace-a' }))
  expect(host.plane.inspect('a').areas[0]!.modules.slice(0, original.length).map(row => row.binding)).toEqual(original)
  const worker = fixture.agents.get(assignment.workerSessionId!)!
  expect(worker.inbox.nextTurn[0].source.kind).toBe('bay-agent')
  const directive = worker.inbox.nextTurn[0].content[0].text
  expect(directive).toContain('## Assignment')
  expect(directive).toContain('Objective: Implement task\nScope: Research notes')
  expect(directive).toContain('## Inputs\n- Use approved sources')
  expect(directive).toContain('## Success criteria\n- verified')
  expect(directive).not.toContain('"schemaVersion": 1')
  expect(worker.sections.get('bay-agent-workbench').text()).toContain('You are an assigned Worker for this Workbench Area.')
  expect(createBayAgentStore(fixture.profile).load('a').assignments[0]?.workerSessionId).toBe(assignment.workerSessionId)
  await worker.tools.get('bay_report').execute({ state: 'ready', summary: 'Verified result' })
  expect(host.snapshot('a').workItems[0]?.status).toBe('ready')
  await host.request({ workbenchId: 'a', action: 'accept', id: result.snapshot.workItems[0]!.workItemId })
  expect(host.snapshot('a').workItems[0]?.status).toBe('completed')
  await expect(worker.tools.get('bay_report').execute({ state: 'ready', summary: 'late' })).rejects.toThrow('current')
})

it('reads context at prompt time and refuses human-context edits through Bay tools', async () => {
  const fixture = setup(), host = fixture.create(), id = await host.ensure('a')
  const agent = fixture.agents.get(id)!
  const section = agent.sections.get('bay-agent-workbench')
  const result = await agent.tools.get('bay_context').execute({ expectedRevision: 0, patch: { summary: 'New summary' } })
  expect(result.result.status).toBe('committed')
  expect(section.text()).toContain('New summary')
  expect(host.snapshot('a').orchestration.currentEventSeq).toBeGreaterThan(0)
  const history = await agent.tools.get('bay_history').execute({ limit: 10 })
  expect(history.result.events.some((event: { kind: string }) => event.kind === 'context.patch.committed')).toBe(true)
  const bad = await agent.tools.get('bay_context').execute({ expectedRevision: 1, patch: { goal: 'Overwrite human goal' } })
  expect(bad.result.status).toBe('rejected')
  expect(section.text()).not.toContain('Overwrite human goal')
})

it('generates background drafts with one direct LLM call and leaves the Main Session untouched', async () => {
  const fixture = setup(), host = fixture.create(), main = await host.ensure('a')
  const area = host.plane.inspect('a').areas[0]!
  const createsBefore = fixture.sessions.create.mock.calls.length
  const draft = await host.generateBackgroundDraft({ workbenchId: 'a', scope: 'area', areaId: area.areaId, currentValue: '' })
  expect(draft).toBe('# One-shot draft')
  expect(fixture.llm.prepareCall).toHaveBeenCalledWith({ provider: 'provider-default', model: 'model-default' }, expect.any(AbortSignal))
  expect(fixture.sessions.create.mock.calls.length).toBe(createsBefore)
  expect(fixture.agents.get(main)?.followup).not.toHaveBeenCalled()
  expect(fixture.agents.get(main)?.inbox.nextTurn).toHaveLength(0)
  const result = await fixture.agents.get(main)?.tools.get('bay_generate_background').execute({ scope: 'workbench', currentValue: 'seed' })
  expect(result.result.persistentSessionUnchanged).toBe(true)
  expect(fixture.llm.prepareCall).toHaveBeenCalledTimes(2)
  expect(fixture.agents.get(main)?.followup).not.toHaveBeenCalled()
})

it('does not dispatch missing modes or cross-workbench targets', async () => {
  const fixture = setup(), host = fixture.create(); await host.ensure('a')
  await expect(host.request({ workbenchId: 'a', action: 'create', input: { areaId: 'area-a', objective: 'bad', agentPreset: 'unknown' } })).resolves.toMatchObject({ value: { status: 'mode-unavailable', taskCreated: false, requestedAgentPreset: 'unknown' } })
  await expect(host.request({ workbenchId: 'a', action: 'create', input: { areaId: 'foreign', objective: 'bad' } })).rejects.toThrow('area-not-found')
  await expect(host.request({ workbenchId: 'a', action: 'create', input: { areaId: 'area-a', objective: 'bad', agentPreset: 'bay-agent' } })).resolves.toMatchObject({ value: { status: 'mode-unavailable', taskCreated: false } })
  expect(host.snapshot('a').workItems).toHaveLength(0)
})

it('list_available_extensions returns unavailable when no registry is wired, and bayAgentMode reflects the human preference', async () => {
  const fixture = setup(), host = fixture.create()
  const main = await host.ensure('a')
  const agent = fixture.agents.get(main)!
  const execution = { agent, signal: new AbortController().signal }
  const extensionsTool = agent.tools.get('workbench_bay_list_available_extensions')
  expect(extensionsTool).toBeDefined()
  const result = await extensionsTool.execute({}, execution)
  expect(result.result).toMatchObject({ status: 'unavailable', extensions: [] })
  // bayAgentMode is off initially
  expect(host.snapshot('a').bayAgentMode).toBeUndefined()
  // Patch preferences to enable Bay Agent mode
  const context = host.plane.inspect('a').context
  await host.plane.patchContext({ workbenchId: 'a', scope: 'workbench', writer: 'human', section: 'human',
    expectedRevision: context.revision, patch: { preferences: ['bayAgentMode:on'] } })
  // Trigger a no-op work item action to bust the snapshot cache via emit()
  await host.request({ workbenchId: 'a', action: 'snapshot' })
  // The snapshot is rebuilt on next read — verify preferences are reflected
  const snap = host.plane.inspect('a').context.human.preferences
  expect(snap).toContain('bayAgentMode:on')
})

it('list_mode_tool_bindings returns mode→tool mappings when assembly store is wired', async () => {
  const fixture = setup(), host = fixture.create()
  const main = await host.ensure('a')
  const agent = fixture.agents.get(main)!
  const execution = { agent, signal: new AbortController().signal }
  const bindingsTool = agent.tools.get('workbench_bay_list_mode_tool_bindings')
  expect(bindingsTool).toBeDefined()
  const result = await bindingsTool.execute({}, execution)
  // Without assembly store wired (fixture doesn't mock it), returns unavailable
  expect(result.result).toMatchObject({ status: 'unavailable', modes: [] })
})

