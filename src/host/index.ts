import { join } from 'node:path'
import { homedir } from 'node:os'
import { createDocuments } from './documents.js'
import { createAnnotationStore } from './annotations.js'
import { registerRoutes } from './transport.js'
import { registerTools } from './tools.js'
import type { HostContext, Body } from './context.js'
import z from '@deepseek-ai/schemastery'
import type { Config as PluginConfig } from '../providers/types.js'

export const Config = z.object({
  typstPath: z.string(),
  tinymistPath: z.string(),
  latexmkPath: z.string(),
  ppi: z.number(),
  reviewImagePolicy: z
    .union(['off', 'prefer', 'required'])
    .description('Legacy setting. Off disables review image lookup unless reviewOnDemandImages is set.'),
  reviewOnDemandImages: z.boolean().description('Retain annotated PDF versions for optional image lookup.'),
  reviewPreset: z
    .union(['source', 'visual', 'concise'])
    .default('source')
    .description('Default annotation prompt preset'),
  reviewTemplate: z
    .string()
    .role('textarea')
    .description('Optional batch template containing {{annotations}}'),
  annotationTemplate: z
    .string()
    .role('textarea')
    .description('Optional per-comment template containing {{comment}}'),
})

/** Host services this plugin requires before it can activate. */
export const inject = ['connection', 'tools', 'agents', 'workingDirectory', 'systemPrompt', 'webServer']

export function apply(ctx: HostContext, config: PluginConfig = {}) {
  const documents = createDocuments(ctx, config)
  const home = process.env.DSH_HOME || join(homedir(), '.dsh')
  const store = createAnnotationStore(join(home, 'storages', 'dsh-plugin-scholia', 'annotations'))
  async function annotations(body: Body, resource = false) {
    const target = await documents.resolveTarget(body.sessionId, body.file, resource)
    return store(target.absolute, body)
  }
  /**
   * Latest agent status per Session plus a transition counter.
   *
   * A listener may attach mid-run, so a Status is only trusted once its `seq`
   * moved past the baseline the Client recorded when it queued its prompt.
   */
  const activity = new Map<string, { status: string; seq: number }>()

  ctx.effect(
    () =>
      ctx.on('agent/status', (payload) => {
        const id = payload?.agent?.id
        if (typeof id !== 'string') return
        const previous = activity.get(id)
        activity.set(id, { status: payload.status, seq: (previous?.seq ?? 0) + 1 })
      }),
    'typst: agent activity',
  )

  /**
   * Answer the panel's activity probe.
   * @param body - `{ sessionId }`.
   * @returns the observed status and its transition sequence.
   */
  function statusFor(body: Body) {
    const record = typeof body.sessionId === 'string' ? activity.get(body.sessionId) : undefined
    return { sessionId: body.sessionId, status: record?.status ?? 'unknown', seq: record?.seq ?? 0 }
  }
  registerRoutes(ctx, {
    build: documents.buildFor,
    changes: documents.changesFor,
    resolve: documents.resolveAction,
    sourceLink: documents.linkSource,
    annotations: (body) => annotations(body, true),
    status: statusFor,
  })
  registerTools(ctx, documents, annotations, store.lookup)
  ctx.effect(
    () =>
      ctx.systemPrompt.section({
        name: 'typst-preview',
        order: 108,
        interpolate: false,
        text: [
          'Typst sources are previewed by compiling them to a PDF under `.dsh-scholia/typst/`, LaTeX sources through `latexmk` under `.dsh-scholia/latex/`, and a plain `.pdf` is previewed as it is. The user reads the rendered pages, where selection, search and annotation live.',
          'When the user asks for a change described against a Typst preview, edit the `.typ` source, never the generated PDF. Use the source file for edits. The reader can refresh the PDF when the source changes.',
          'Use doc_render to confirm an edit still compiles, and to look at the rendered pages before describing the result.',
        ].join('\n'),
      }),
    'typst: prompt section',
  )
  ctx.effect(() => () => documents.dispose(), 'typst: cleanup')
}
