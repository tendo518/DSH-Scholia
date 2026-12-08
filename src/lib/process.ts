/**
 * Running one executable to completion.
 *
 * Shared by every provider: argument lists are never shell-interpolated, output
 * is capped, and colour is disabled so compiler reports stay parseable.
 */

import { execFile } from 'node:child_process'

/**
 * Run one executable to completion.
 * @param file - resolved executable path.
 * @param args - argument list, never shell-interpolated.
 * @param options - working directory and timeout.
 * @returns exit code, decoded output, and any spawn failure.
 */
export function run(
  file: string,
  args: string[],
  options: { cwd?: string; timeoutMs?: number } = {},
): Promise<{ code: number; stdout: string; stderr: string; spawnError?: Error }> {
  return new Promise((settle) => {
    execFile(
      file,
      args,
      {
        cwd: options.cwd,
        timeout: options.timeoutMs ?? 120_000,
        maxBuffer: 16 * 1024 * 1024,
        env: { ...process.env, NO_COLOR: '1', CLICOLOR: '0' },
      },
      (error, stdout, stderr) => {
        settle({
          code: error ? (typeof error.code === 'number' ? error.code : 1) : 0,
          stdout: String(stdout ?? ''),
          stderr: String(stderr ?? ''),
          spawnError: error && typeof error.code === 'string' ? error : undefined,
        })
      },
    )
  })
}
