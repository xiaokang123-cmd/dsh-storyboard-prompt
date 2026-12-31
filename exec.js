import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const exec = promisify(execFile)

export async function run(binary, args, { timeoutMs = 120000, maxBuffer = 16 * 1024 * 1024, signal } = {}) {
  return exec(binary, args, {
    windowsHide: true,
    encoding: 'buffer',
    maxBuffer,
    timeout: timeoutMs,
    ...(signal ? { signal } : {}),
  })
}
