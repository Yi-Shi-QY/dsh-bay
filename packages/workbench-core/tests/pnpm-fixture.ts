import { existsSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'

/** Run the same pnpm as the test script, even inside an offline Profile. */
export function testPnpm(): { command: string; args: string[] } {
  const launcher = process.env.npm_execpath
  if (launcher && /^pnpm\.[cm]?js$/u.test(basename(launcher)) && existsSync(launcher)) {
    return { command: process.execPath, args: [launcher] }
  }
  const corepack = join(dirname(process.execPath), 'node_modules', 'corepack', 'dist', 'pnpm.js')
  if (existsSync(corepack)) return { command: process.execPath, args: [corepack] }
  throw new Error('Run the distribution tests with pnpm test to provide the pnpm launcher.')
}
