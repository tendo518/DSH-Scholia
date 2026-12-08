/**
 * Where a plugin writes inside the user's project.
 *
 * Everything transient lives under one hidden directory so a project gains a
 * single ignore line, and so the two formats never look like two plugins. The
 * directory is namespaced by plugin, then by format, then by what wrote it.
 */

import { mkdir, mkdtemp } from 'node:fs/promises'
import { join } from 'node:path'

/** The one hidden directory this plugin owns in a project. */
export const PROJECT_DIR = '.dsh-scholia'

/**
 * Resolve a path inside the plugin's project directory.
 * @param workspace - project root.
 * @param parts - path segments below the plugin directory.
 * @returns the absolute path.
 */
export function projectPath(workspace: string, ...parts: string[]) {
  return join(workspace, PROJECT_DIR, ...parts)
}

/** Keep artifacts from earlier and concurrent tool calls independently readable. */
export async function createRenderDirectory(workspace: string, format: string, name: string) {
  const directory = projectPath(workspace, format, 'render')
  await mkdir(directory, { recursive: true })
  return mkdtemp(join(directory, `${name}-`))
}
