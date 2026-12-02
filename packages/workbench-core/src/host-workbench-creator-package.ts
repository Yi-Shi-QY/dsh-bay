import { lstat, readFile, realpath } from 'node:fs/promises'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent-preset-registry'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { AgentToolRegistry } from '@deepseek-ai/dsh-tools/pipeline'
import { buildExport, bundlePlatform, verifyWorkbenchBundleForCreator } from './host-workbench-bundle-route.ts'
import { WORKBENCH_COMPLETE_EXTENSIONS, type CompleteExtensions } from './host-complete-extensions.ts'
import { WORKBENCH_DIRECTORY_SERVICE } from './workbench-directory-contract.ts'
import type { HostWorkbenchDirectory } from './host-workbench-directory.ts'
import { currentWorkbenchExecutionOrigin } from './host-workbench-native-access.ts'
import { portableRelativePath, resolvePortablePath } from './host-native-session-portability.ts'
import { createRc3WorkbenchSessionCheckpointSource, rc3CheckpointDeps } from './workbench-session-checkpoint.ts'
import { WORKBENCH_BUNDLE_MAX_BYTES } from './workbench-bundle-contract.ts'
import { buildWorkbenchBundle } from './workbench-bundle.ts'
import { WORKBENCH_DSH_GENERATION } from './release-compatibility.ts'

const hints: Readonly<Record<string, string>> = {
  extension: '核对分发声明、目标系统、精确运行文件和宿主依赖；用最终的 .tgz 复查。',
  collect: '从已有工作台的 Creator 对话运行检查；先确认扩展已经添加到测试工作台。',
  extensions: '检查扩展制品、内嵌策略、目标系统和依赖；测试环境请使用打包制品安装。',
  sessions: '按原会话和事件定位；检查交付文件是否在允许的目录内、附件是否齐全。不要手改日志序号。',
  files: '检查工作台文件的名称、大小和目录结构；不要把本机私密文件放进待分发目录。',
  pack: '核对归档大小和文件清单。',
  archive: '用 Bay 原版 .dshbay.zip 复查，不要解压后重新压缩；若有外部依赖，当前离线检查不能通过。',
  layout: '核对工作台布局、内页绑定和项目登记。',
}

async function candidatePath(cwd: string | undefined, input: string, type: 'directory' | 'file', maxBytes: number) {
  if (!cwd) throw new Error('当前会话没有工作目录。')
  const root = await realpath(cwd)
  const relative = input === '.' ? '' : input.replaceAll('\\', '/')
  const file = await realpath(resolvePortablePath(root, relative))
  portableRelativePath(root, file)
  const info = await lstat(file)
  if (type === 'directory' ? !info.isDirectory() : !info.isFile() || info.size > maxBytes) throw new Error('请选择当前会话目录内、大小符合限制的普通文件或扩展目录。')
  return file
}

export function installWorkbenchCreatorPackageTool(ctx: Context): (() => void) | undefined {
  const tools = ctx.get('tools', false)
  const presets = ctx.get('agentPresets', false)
  const agents = ctx.get('agents', false)
  if (!tools || !presets || !agents) return undefined
  const registry = new AgentToolRegistry()
  const isCreator = (session: Parameters<typeof presets.presetForSession>[0]) => {
    const preset = presets.presetForSession(session) ?? presets.defaultId
    return preset === 'cordis' || preset === 'creator' || preset === 'workbench-creator'
  }
  const disposeTool = registry.register(defineTool({
    name: 'workbench_package_check',
    description: 'Creator-only distribution preflight. Check an extension source directory or final .tgz (extension), dry-run a complete/template export of this Session’s Workbench (export), or verify an original .dshbay.zip (archive). Use only with the owner’s request. Returns blockers and next steps; never installs, imports, or saves an archive.',
    parameters: {
      action: { type: 'string', enum: ['extension', 'export', 'archive'], required: true },
      path: { type: 'string', description: 'Path relative to the Session root. Extension defaults to "."; archive requires a .dshbay.zip path.' },
      kind: { type: 'string', enum: ['template', 'complete'], description: 'For export only; defaults to complete.' },
      platform: { type: 'string', enum: ['win32', 'darwin', 'linux'], description: 'Target system; defaults to this Host. Dependencies are checked on this Host only.' },
    },
    output: { schema: { type: 'json' }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }] },
    async execute(args, exec) {
      const { agent, signal } = exec
      if (!agent || currentWorkbenchExecutionOrigin() || !isCreator(agent.session)) throw new Error('请在桌面端的 Creator 对话中运行分发预检。')
      const action = args.action
      let stage: string = action === 'export' ? 'collect' : action
      try {
        signal.throwIfAborted()
        const platform = args.platform ?? bundlePlatform()
        const extensions = ctx.get(WORKBENCH_COMPLETE_EXTENSIONS, false) as CompleteExtensions | undefined
        if (action === 'extension') {
          if (!extensions?.inspectCandidate) throw new Error('当前环境没有可用的扩展制品检查服务。')
          const input = args.path ?? '.'
          const kind = /\.tgz$/iu.test(input) ? 'artifact' : 'source'
          const file = await candidatePath(agent.session.header.cwd, input, kind === 'source' ? 'directory' : 'file', 64 * 1024 * 1024)
          const { dependency, platforms } = await extensions.inspectCandidate(file, kind, signal)
          const blockers = [
            ...(dependency.exportPolicy === 'embed' ? [] : [`扩展声明为 ${dependency.exportPolicy}，不会随工作台离线迁移。`]),
            ...(platforms.includes(platform) ? [] : [`扩展未声明支持 ${platform}。`]),
          ]
          return { action, status: blockers.length ? 'blocked' : 'passed', targetPlatform: platform, blockers,
            packageName: dependency.packageName, version: dependency.version, editorIds: dependency.editorScopes.map(row => row.editorId), exportPolicy: dependency.exportPolicy,
            artifactSha256: dependency.archiveSha256, runtimeFiles: dependency.runtimeFiles, platforms, requires: dependency.requires,
            next: blockers.length ? hints.extension! : '在独立测试 Profile 装载制品并添加内页，然后检查完整工作台导出；静态检查不验证扩展已启用、内页状态或业务功能。' }
        }
        const attachments = ctx.get('attachments', false)
        const verify = (bytes: Uint8Array) => verifyWorkbenchBundleForCreator(bytes, { platform, extensions, attachments, signal, onStage: value => { stage = value } })
        if (action === 'archive') {
          if (!args.path || !/\.dshbay\.zip$/iu.test(args.path)) throw new Error('请提供当前会话目录内的原始 .dshbay.zip 文件。')
          const file = await candidatePath(agent.session.header.cwd, args.path, 'file', WORKBENCH_BUNDLE_MAX_BYTES)
          const summary = await verify(await readFile(file, { signal }))
          return { action, status: 'passed', targetPlatform: platform, summary, next: '在干净 Profile 实际导入，验证扩展激活、Host 路由、内页和用户配置。' }
        }
        const directory = ctx.get(WORKBENCH_DIRECTORY_SERVICE, false) as HostWorkbenchDirectory | undefined
        if (!directory) throw new Error('当前环境没有可用的工作台目录服务。')
        const matches = Object.keys(directory.getSnapshot().value.workbenches).filter(id => directory.sessionIds(id).includes(agent.id))
        if (matches.length !== 1) throw new Error('无法唯一确认当前对话所属的工作台。')
        const kind = args.kind ?? 'complete'
        const deps = { sessionQuery: ctx.get('sessionQuery', false), sessionPersistence: ctx.get('sessionPersistence', false), attachments, sessions: ctx.get('sessions', false) }
        const checkpoint = kind === 'complete' && deps.sessionQuery && deps.sessionPersistence && attachments ? createRc3WorkbenchSessionCheckpointSource(rc3CheckpointDeps(deps)) : undefined
        const snapshot = await buildExport(directory, matches[0]!, kind, checkpoint, extensions, progress => { stage = progress.stage; signal.throwIfAborted() }, signal)
        stage = 'pack'
        const built = await buildWorkbenchBundle({ snapshot: snapshot.snapshot, objects: snapshot.objects, dshVersion: WORKBENCH_DSH_GENERATION, ...(snapshot.externalDependencies ? { externalDependencies: snapshot.externalDependencies } : {}) })
        const summary = await verify(built.archive)
        return { action, status: snapshot.notices.length > 0 ? 'passed-with-notices' : 'passed', targetPlatform: platform, summary, notices: snapshot.notices.map(({ sessionKey, reason }) => ({ sessionKey, reason })),
          next: '查看所有跳过项，再使用正常入口导出并在干净 Profile 实际导入。此次检查未保存归档、导入数据或安装扩展。' }
      } catch (error) {
        signal.throwIfAborted()
        return { action, status: 'blocked', stage, message: error instanceof Error ? error.message : String(error), hint: hints[stage] ?? hints.collect! }
      }
    },
    presentCall: () => ({ card: 'generic', kind: 'read', title: '检查工作台分发' }),
  }))
  const sync = (agent: Agent) => registry.set(agent, isCreator(agent.session) ? ['workbench_package_check'] : [])
  const disposeRegistry = tools.include(registry)
  const disposeCreated = ctx.on('agent/created', ({ agent }) => { sync(agent); return undefined })
  const disposeSelected = ctx.on('agent-preset/selected', (sessionId) => {
    for (const agent of agents.list()) if (agent.id === sessionId) sync(agent)
  })
  for (const agent of agents.list()) sync(agent)
  return () => {
    disposeSelected()
    disposeCreated()
    disposeRegistry()
    disposeTool()
  }
}
