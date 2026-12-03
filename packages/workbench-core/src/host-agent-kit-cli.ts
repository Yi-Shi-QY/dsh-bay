import { execFile } from 'node:child_process'
import { isAbsolute } from 'node:path'
import { scrubbedParentEnv } from '@deepseek-ai/dsh-subprocess'
import type { AgentKitCliToolV1, AgentKitToolV1 } from './agent-kit-contract.ts'

const MAX_BYTES = 1024 * 1024
const MAX_TIMEOUT_MS = 120_000

export function createAgentKitCliTool(tool: AgentKitCliToolV1): AgentKitToolV1 {
  const { command, args = [], cwd, timeoutMs = 30_000, ...capability } = tool
  if (typeof command !== 'string' || !isAbsolute(command) || /\.(cmd|bat)$/iu.test(command) ||
    typeof cwd !== 'string' || !isAbsolute(cwd) || !Array.isArray(args) || args.some(arg => typeof arg !== 'string') ||
    !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > MAX_TIMEOUT_MS) {
    throw new Error('Agent kit CLI is invalid: ' + tool.id)
  }
  const fixedArgs = [...args]
  return {
    ...capability,
    async execute(input, { signal, workbenchId, agentId, revision, sessionId }) {
      signal.throwIfAborted()
      const request = JSON.stringify({ input, context: { workbenchId, agentId, revision, sessionId } })
      if (Buffer.byteLength(request) > MAX_BYTES) throw new Error('Agent kit CLI input is too large: ' + tool.id)
      return new Promise((resolve, reject) => {
        const child = execFile(command, fixedArgs, {
          cwd, signal, timeout: timeoutMs, maxBuffer: MAX_BYTES, windowsHide: true, env: scrubbedParentEnv(),
        }, (error, stdout) => {
          if (error) {
            reject(new Error('Agent kit CLI failed: ' + tool.id))
            return
          }
          try { resolve(JSON.parse(stdout)) }
          catch { reject(new Error('Agent kit CLI did not return JSON: ' + tool.id)) }
        })
        child.stdin?.on('error', () => {
          child.kill()
          reject(new Error('Agent kit CLI could not read input: ' + tool.id))
        })
        child.stdin?.end(request)
      })
    },
  }
}
