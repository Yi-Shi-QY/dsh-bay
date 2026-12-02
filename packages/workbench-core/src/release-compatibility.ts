/** Workbench 18.x Core-only contract pinned to DSH 0.2.3-alpha.3. */
export const WORKBENCH_PACKAGE_NAME = 'dsh-bay'
/** Historical package identity retained for audit data; the public v1 bundle reader never accepts it. */
export const WORKBENCH_LEGACY_PACKAGE_NAME = '@dsh-workbench/core'
export function isWorkbenchCorePackageName(value: unknown): value is typeof WORKBENCH_PACKAGE_NAME | typeof WORKBENCH_LEGACY_PACKAGE_NAME {
  return value === WORKBENCH_PACKAGE_NAME || value === WORKBENCH_LEGACY_PACKAGE_NAME
}
export const WORKBENCH_CORE_VERSION = '0.1.3-dsh-alpha.3.1'
export const WORKBENCH_SUITE_VERSION = '0.2.0-rc.4'
export const WORKBENCH_DSH_GENERATION = '0.2.3-alpha.3'
export const WORKBENCH_UPSTREAM_COMMIT = '841f76d3c51966375ebed9b25512ebce4ac02079'
export const WORKBENCH_DSH_ENGINE_RANGE = '0.2.3-alpha.3'

/** Only the active DSH generation is accepted by the portable package protocol. */
const WORKBENCH_PORTABLE_PACKAGE_DSH_GENERATIONS = new Set([WORKBENCH_DSH_GENERATION])
export function isWorkbenchPortablePackageDshGenerationCompatible(value: unknown): value is string {
  return typeof value === 'string' && WORKBENCH_PORTABLE_PACKAGE_DSH_GENERATIONS.has(value)
}

/**
 * Workbench bundles move between builds of the same DSH release line.
 */
export function isWorkbenchBundleDshCompatible(value: unknown): value is string {
  if (typeof value !== 'string') return false
  const line = (version: string) => /^(\d+)\.(\d+)\.(\d+)(?:-[0-9A-Za-z.-]+)?$/u.exec(version)?.slice(1, 4).join('.')
  const current = line(WORKBENCH_DSH_GENERATION)
  return current !== undefined && line(value) === current
}
