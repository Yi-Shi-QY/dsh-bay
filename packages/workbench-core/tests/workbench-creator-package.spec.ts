import { cp, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { installWorkbenchCreatorPackageTool } from '../src/host-workbench-creator-package.ts'
import { createCompleteExtensions, WORKBENCH_COMPLETE_EXTENSIONS } from '../src/host-complete-extensions.ts'
import { CompleteMigrationRegistry } from '../src/host-complete-migrations.ts'
import { HostWorkbenchDirectory } from '../src/host-workbench-directory.ts'
import { WORKBENCH_DIRECTORY_SERVICE } from '../src/workbench-directory-contract.ts'
import { buildExport } from '../src/host-workbench-bundle-route.ts'
import { buildWorkbenchBundle } from '../src/workbench-bundle.ts'
import { WORKBENCH_DSH_GENERATION } from '../src/release-compatibility.ts'
import { prepareDistributionArtifact } from '../src/host-distribution-artifacts.ts'
import { withWorkbenchExecutionOrigin } from '../src/host-workbench-native-access.ts'

const template = fileURLToPath(new URL('../presets/workbench-creator/skills/workbench-extension-development/templates/workbench-editor/', import.meta.url))
const roots: string[] = []
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }) })

async function fixture(withPage = false) {
  const root = await mkdtemp(join(tmpdir(), 'dshbay-creator-check-')); roots.push(root)
  const directory = new HostWorkbenchDirectory(join(root, 'profile'), { async create(folder: string) { return { id: folder } } } as never)
  await directory.create({ requestId: 'create', parentPath: root, folderName: 'source', open: false, record: {
    workbenchId: 'source', name: 'Creator check', description: '', createdAt: 1, updatedAt: 1,
    document: { version: 3, activeAreaId: 'area', root: { kind: 'area', areaId: 'area', moduleHistory: withPage ? [{ moduleInstanceId: 'example', editorId: 'workbench.example', editorScope: 'root', lastKnownTitle: 'Example', state: {} }] : [] } },
  } })
  const cwd = directory.rootPath('source')
  await directory.registerSession('source', 'creator-session', { sessionKey: 'main', role: 'main', relativePath: '', title: 'Main', agentPreset: 'cordis', createdAt: 1 })
  const installed = join(root, 'test-extension')
  const artifact = join(root, 'test-extension.tgz')
  const extensions = createCompleteExtensions({ profile: { dir: join(root, 'profile') }, native: { listBundles: async () => withPage ? [{ name: '@local/workbench-editor-example', installed: true, source: `file:${artifact}` }] : [] }, resolve: () => installed, peerAvailable: () => false } as never, new CompleteMigrationRegistry())
  const register = vi.fn()
  const services = new Map<string, unknown>([['tools', { register }], ['agentPresets', { presetForSession: (session: { preset: string }) => session.preset }], [WORKBENCH_COMPLETE_EXTENSIONS, extensions], [WORKBENCH_DIRECTORY_SERVICE, directory]])
  installWorkbenchCreatorPackageTool({ get: (name: string) => services.get(name) } as never)
  const [tool, options] = register.mock.calls[0]!
  const agent = { id: 'creator-session', session: { preset: 'cordis', header: { cwd } } }
  const call = (args: unknown) => tool.execute(args, { agent, signal: new AbortController().signal })
  return { root, cwd, directory, call, options, agent, installed, artifact }
}

describe('Creator Workbench package preflight', () => {
  it('checks a real extension source and final artifact, and stays scoped to Creator', async () => {
    const { cwd, call, options, agent } = await fixture()
    const extension = join(cwd, 'extension')
    await cp(template, extension, { recursive: true })
    const { bytes, dependency } = await prepareDistributionArtifact(extension, () => false)
    await writeFile(join(cwd, 'extension.tgz'), bytes)
    expect(options.when({ agent })).toBe(true)
    expect(options.when({ agent: { session: { preset: 'standard' } } })).toBe(false)
    await expect(call({ action: 'extension', path: 'extension', platform: 'win32' })).resolves.toMatchObject({ status: 'passed', packageName: dependency.packageName, artifactSha256: dependency.archiveSha256 })
    await expect(call({ action: 'extension', path: 'extension.tgz', platform: 'linux' })).resolves.toMatchObject({ status: 'passed', editorIds: ['workbench.example'], artifactSha256: dependency.archiveSha256 })
    await expect(call({ action: 'extension', path: '../outside' })).resolves.toMatchObject({ status: 'blocked', stage: 'extension' })
    await expect(withWorkbenchExecutionOrigin({ accessId: 'guest', workbenchId: 'source', actor: 'lan-guest' }, () => call({ action: 'extension' }))).rejects.toThrow('Creator')
  })

  it('runs the real export collector without writing an archive or registering an import', async () => {
    const { directory, root, cwd, call } = await fixture()
    const previous = await readdir(root)
    const snapshot = directory.getSnapshot()
    await expect(call({ action: 'export', kind: 'template' })).resolves.toMatchObject({ status: 'passed', summary: { kind: 'template', sessionCount: 0, extensions: [] } })
    const source = await buildExport(directory, 'source', 'template')
    const artifact = await buildWorkbenchBundle({ ...source, dshVersion: WORKBENCH_DSH_GENERATION })
    await writeFile(join(cwd, 'candidate.dshbay.zip'), artifact.archive)
    await expect(call({ action: 'archive', path: 'candidate.dshbay.zip' })).resolves.toMatchObject({ status: 'passed', summary: { snapshotId: artifact.manifest.snapshotId } })
    await writeFile(join(cwd, 'invalid.dshbay.zip'), 'not a zip')
    await expect(call({ action: 'archive', path: 'invalid.dshbay.zip' })).resolves.toMatchObject({ status: 'blocked', stage: 'archive' })
    expect(await readdir(root)).toEqual(previous)
    expect(directory.getSnapshot()).toEqual(snapshot)
  })

  it('reports the exact embedded extension digest and blocks a damaged installed artifact', async () => {
    const { installed, artifact, call } = await fixture(true)
    await cp(template, installed, { recursive: true })
    const { bytes, dependency } = await prepareDistributionArtifact(installed, () => false)
    await writeFile(artifact, bytes)
    await expect(call({ action: 'export', kind: 'template', platform: 'win32' })).resolves.toMatchObject({
      status: 'passed-with-notices',
      summary: { extensions: [{ packageName: dependency.packageName, editorIds: ['workbench.example'], artifactSha256: dependency.archiveSha256 }] },
    })
    await writeFile(artifact, 'invalid tarball')
    await expect(call({ action: 'export', kind: 'template' })).resolves.toMatchObject({ status: 'blocked', stage: 'extensions' })
  })
})
