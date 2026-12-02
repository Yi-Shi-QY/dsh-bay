import { installBayAgentHost } from './host-bay-agent.ts'
import { installAgentAssemblyHost } from './host-agent-assembly-service.ts'
import { installWorkbenchDirectoryHost } from './host-workbench-directory-service.ts'
import { installWorkbenchNativeAccess } from './host-workbench-native-service.ts'
import { installFloatingUiSettings } from './host-floating-ui-settings.ts'
import { registerWorkbenchExtensionService } from './host-distribution-route.ts'
import { CompleteMigrationRegistry, WORKBENCH_COMPLETE_MIGRATIONS } from './host-complete-migrations.ts'
export { CompleteMigrationRegistry, WORKBENCH_COMPLETE_MIGRATIONS, type CompleteMigrationProvider } from './host-complete-migrations.ts'
export * from './module-contract.ts'
export * from './agent-kit-contract.ts'
export {
  isWorkbenchExtensionDeclarationV1,
  validateWorkbenchExtensionDeclarationV1,
  workbenchExtensionDeclarationFailureV1,
  type WorkbenchExtensionDeclarationV1,
  type WorkbenchExtensionProviderDiagnosticV1,
  type WorkbenchExtensionProviderDiagnosticCodeV1,
  type WorkbenchExtensionProviderResolutionV1,
} from './workbench-extension-access.ts'
export * from './workbench-interaction-policy.ts'
export * from './release-compatibility.ts'
export * from './module-registry.ts'
export * from './composition-package.ts'
export * from './install-coordinator.ts'
export * from './contributions.ts'
export * from './module-catalog.ts'
export * from './install-plan.ts'
export * from './module-receipt.ts'
export * from './transaction-journal.ts'
export * from './host-adapter.ts'
export * from './signed-catalog.ts'
export * from './module-manager.ts'
export * from './browser-artifact-staging.ts'
export * from './browser-module-install.ts'
export * from './host-module-install-route.ts'
export * from './host-profile-services.ts'
export * from './mode-controller.ts'
export * from './surface-controller.ts'
export * from './core-runtime.ts'
export * from './core-manifest.ts'
export * from './conversation-suite-contract.ts'
export * from './module-identity.ts'
export {
  classifyWorkbenchSourceUpdate,
  compareWorkbenchVersions,
  sameWorkbenchModuleSource,
  validateWorkbenchModuleSource,
  validateWorkbenchModuleSourceRequest,
  type WorkbenchModuleSourceV1 as WorkbenchModuleOriginV1,
  type WorkbenchModuleSourceRequestV1,
  type WorkbenchModuleTrustV1,
  type WorkbenchSourceUpdateDecisionV1,
} from './module-source.ts'
export * from './host-source-resolver.ts'
export * from './restart-contract.ts'
export * from './source-resolution.ts'
export * from './host-direct-source-install-route.ts'
export * from './host-direct-source-service.ts'
export * from './dsh-native-plugin-manager.ts'
export * from './dsh-native-offline-bundle.ts'
export * from './foundation/workbench-context.ts'
export * from './foundation/workbench-context-portability.ts'
export * from './foundation/workbench-control-plane.ts'
export * from './foundation/workbench-bay-agent-adapter.ts'
export * from './foundation/workbench-bay-agent-work.ts'
export * from './foundation/workbench-superagent-adapter.ts'
export * from './workbench-complete-contract.ts'
export * from './workbench-memory-contract.ts'
export * from './workbench-collaboration-contract.ts'
export * from './host-workbench-collaboration.ts'
export * from './workbench-snapshot.ts'
export * from './workbench-snapshot-store.ts'
export * from './workbench-snapshot-diff.ts'
export * from './workbench-bundle.ts'
export * from './workbench-bundle-reader.ts'
export * from './workbench-bundle-writer.ts'
export * from './workbench-sync.ts'
export * from './workbench-sync-provider.ts'
export * from './workbench-sync-scheduler.ts'
export * from './workbench-sync-contract.ts'
export * from './workbench-merge.ts'
export * from './workbench-session-checkpoint.ts'
export * from './workbench-bundle-contract.ts'
export * from './host-workbench-bundle-route.ts'
export * from './host-workbench-sync-route.ts'

import { WORKBENCH_CORE_MANIFEST } from './core-manifest.ts'
import { WORKBENCH_CORE_RUNTIME_SERVICE_NAME, createWorkbenchCoreRuntime } from './core-runtime.ts'
import { installWorkbenchHostSignedCatalogInstallRoute } from './host-module-install-route.ts'
import { installWorkbenchCoreProfileServices } from './host-profile-services.ts'
import { installWorkbenchModuleIdentityRoute } from './host-module-identity-route.ts'
import { installWorkbenchModuleCenterRoutes } from './host-module-center-route.ts'
import { installWorkbenchHostDirectSourceInstallRoute } from './host-direct-source-install-route.ts'
import { WorkbenchSettingsSchema, WORKBENCH_SETTINGS_NAMESPACE } from './host-layout-settings.ts'
import { installWorkbenchBrowserWindowController, type BrowserWindowHostContext } from './host-browser-window-controller.ts'
import { installWorkbenchCreatorSkillProvider } from './workbench-creator-skill.ts'
import { installWorkbenchCreatorPackageTool } from './host-workbench-creator-package.ts'

/**
 * DSH 0.1.7 projects live Workbench layout state through the plugin Config
 * schema. Marking the envelope volatile keeps it editable through the native
 * SettingsForms/ConfigForm path while the Host still owns profile writes.
 */
export const Config = WorkbenchSettingsSchema.volatile()

export const inject = ['connection', 'pluginManager', 'profileContext', 'pluginPackages', 'credentials', 'sessions', 'sessionQuery', 'sessionController', 'webServer', 'settings', 'skills', 'agentPresets', 'sessionPersistence', 'workspaceRegistry', 'attachments', 'fileUploads', 'typertGateway', 'remoteAccess', 'tools', 'agents', 'workingDirectory'] as const

interface WorkbenchCoreHostContextV1 {
  baseUrl?: string
  get?: (name: string, strict?: boolean) => unknown
  emit?: BrowserWindowHostContext['emit']
  inject?: (names: readonly string[], callback: (child: WorkbenchCoreHostContextV1) => unknown) => unknown
  provide?: (name: string, value: unknown) => unknown
  effect?: (handler: () => (() => void) | void, key?: string) => unknown
}

/**
 * Core's Host entry owns Profile installation and startup verification.
 * Its browser entry embeds the Shell, Settings and Module Manager; the
 * optional Conversation Suite activates only after verified restart.
 */
export function apply(ctx: WorkbenchCoreHostContextV1): void {
  const context = ctx
  if (typeof context.provide !== 'function') return
  if (typeof context.get === 'function') {
    try { if (context.get(WORKBENCH_CORE_RUNTIME_SERVICE_NAME) !== undefined) return } catch { /* optional service */ }
  }
  // 0.1.6 exposed settings.register(); 0.1.7 discovers Config from the
  // plugin runtime and exposes it through SettingsForms. Keep the old call
  // optional for the rollback line without making it a 0.1.7 requirement.
  const settings = context.get?.('settings') as { register?: (namespace: string, schema: unknown) => void } | undefined
  settings?.register?.(WORKBENCH_SETTINGS_NAMESPACE, WorkbenchSettingsSchema)
  const disposeCreatorSkill = installWorkbenchCreatorSkillProvider(context.get?.('skills') as never)
  const disposeCreatorPackageTool = typeof context.get === 'function' ? installWorkbenchCreatorPackageTool(context as never) : undefined
  installWorkbenchCoreProfileServices(context as WorkbenchCoreHostContextV1 & { get<T = unknown>(name: string): T | undefined; provide(name: string, value: unknown): unknown })
  const disposeDirectoryHost = installWorkbenchDirectoryHost(context as never)
  if (!context.get?.(WORKBENCH_COMPLETE_MIGRATIONS, false)) context.provide(WORKBENCH_COMPLETE_MIGRATIONS, new CompleteMigrationRegistry())
  // Assembled presets must be registered again before Bay resolves any session that names one.
  const disposeAgentAssembly = installAgentAssemblyHost(context as never)
  const disposeBayAgent = installBayAgentHost(context as never)
  const disposeNativeAccess = installWorkbenchNativeAccess(context as never)
  const runtime = createWorkbenchCoreRuntime({ core: WORKBENCH_CORE_MANIFEST })
  context.provide(WORKBENCH_CORE_RUNTIME_SERVICE_NAME, runtime)
  const installHostRoutes = (child: WorkbenchCoreHostContextV1) => {
    const routeContext = {
      baseUrl: context.baseUrl,
      // Resolve Connection and WebServer from the same Cordis child. Reading
      // Connection from the parent can return undefined in DSH Desktop even
      // though it is declared by this plugin.
      get: (name: string, strict?: boolean) => child.get?.(name, strict) ?? context.get?.(name, strict),
      emit: child.emit?.bind(child),
      provide: (name: string, value: unknown) => context.provide?.(name, value),
    }
    const disposeRoute = installWorkbenchHostSignedCatalogInstallRoute(routeContext as never)
    const disposeIdentity = installWorkbenchModuleIdentityRoute(routeContext as never)
    const disposeCenter = installWorkbenchModuleCenterRoutes(routeContext as never)
    const disposeFloatingUi = installFloatingUiSettings(routeContext as never)
    registerWorkbenchExtensionService(routeContext as never)
    const disposeDirectSource = installWorkbenchHostDirectSourceInstallRoute(routeContext as never)
    const disposeBrowserWindows = installWorkbenchBrowserWindowController(routeContext as never)
    return () => {
      disposeBrowserWindows?.()
      disposeDirectSource?.()
      void disposeFloatingUi?.()
      disposeCenter?.()
      disposeIdentity?.()
      disposeRoute?.()
    }
  }
  let disposeHostRoutes: (() => void) | undefined
  if (typeof context.inject === 'function') {
    context.inject(['connection', 'webServer', 'settings'], child => {
      disposeHostRoutes = installHostRoutes(child)
      return () => { disposeHostRoutes?.(); disposeHostRoutes = undefined }
    })
  } else if (typeof context.get === 'function') {
    // Compatibility fixtures and pre-injection hosts can still boot in
    // layout-only mode; route installers fail closed when webServer is absent.
    disposeHostRoutes = installHostRoutes(context)
    installWorkbenchCreatorSkillProvider(context.get?.('skills') as never)
  }
  context.effect?.(() => () => { disposeCreatorPackageTool?.(); disposeCreatorSkill?.(); disposeNativeAccess?.(); disposeAgentAssembly?.(); disposeBayAgent?.(); disposeHostRoutes?.(); disposeDirectoryHost?.(); runtime.dispose() }, 'workbench-core: runtime')
}
