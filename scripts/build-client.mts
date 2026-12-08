import { build } from 'esbuild'
import { readFile } from 'node:fs/promises'

const manifest = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
// DSH supplies React through the loader factory when the plugin activates.
await build({
  entryPoints: ['src/client/index.ts'],
  outfile: 'build/client.js',
  bundle: true,
  platform: 'browser',
  format: 'iife',
  target: 'es2022',
  globalName: 'Scholia',
  external: ['react'],
  loader: { '.css': 'text' },
  banner: { js: `window.__ModuleLoader__.load({ id: ${JSON.stringify(manifest.name)}, factory(require) {` },
  footer: { js: 'return Scholia } })' },
})
