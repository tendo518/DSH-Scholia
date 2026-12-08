import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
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

/** Prepare a directory under .dsh-scholia and create its ignore rule if absent. */
export async function ensureOutputDirectory(workspace: string, directory: string) {
  await mkdir(directory, { recursive: true })
  try {
    await writeFile(projectPath(workspace, '.gitignore'), '*\n', { flag: 'wx' })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
  }
}

/** Keep artifacts from earlier and concurrent tool calls independently readable. */
export async function createRenderDirectory(workspace: string, format: string, name: string) {
  const directory = projectPath(workspace, format, 'render')
  await ensureOutputDirectory(workspace, directory)
  return mkdtemp(join(directory, `${name}-`))
}
