import * as React from 'react'
import { en, zh } from './locale.js'
import { createPreview } from './preview.js'
import type { ClientContext, PreviewProps } from './types.js'
const NS = 'scholia'
const ID = 'dsh-scholia'
export const inject = ['locale', 'slots', 'connection', 'documentPreviews', 'uiSession']
export function apply(ctx: ClientContext) {
  ctx.effect(() => ctx.locale.register(NS, { en, zh }), 'scholia: dictionaries')
  const t = ctx.locale.bind(NS)
  const PdfPreview = createPreview(ctx, t)
  /**
   * Turn a render failure into a sentence.
   *
   * Without this a thrown render leaves an empty pane, which is
   * indistinguishable from "no previewer claimed this file" — the worst kind of
   * bug to report.
   */
  class PreviewBoundary extends React.Component<React.PropsWithChildren, { failure: Error | null }> {
    constructor(props: React.PropsWithChildren) {
      super(props)
      this.state = { failure: null }
    }

    static getDerivedStateFromError(failure: Error) {
      return { failure }
    }

    componentDidCatch(failure: unknown) {
      globalThis.console?.error?.('scholia: preview failed', failure)
    }

    render() {
      if (this.state.failure !== null) {
        const reason = String(this.state.failure?.message ?? this.state.failure)
        return React.createElement(
          'div',
          { className: 'dsh-scholia-empty', style: { padding: '12px' } },
          `${t('renderFailed')} ${reason}`,
        )
      }
      return this.props.children
    }
  }

  /** The panel as the slot mounts it, with a visible failure mode. */
  const Preview = (props: PreviewProps) =>
    React.createElement(
      PreviewBoundary,
      { key: JSON.stringify([props.sessionId, props.resourceAddress]) },
      React.createElement(PdfPreview, props),
    )
  ctx.effect(
    () =>
      ctx.documentPreviews.register({
        id: ID,
        extensions: ['typ', 'tex', 'pdf'],
        binaryExtensions: ['pdf'],
        priority: 'extension',
        title: () => t('viewerName'),
        loading: 'renderer',
        wrap: false,
      }),
    'scholia: PDF renderer',
  )
  ctx.effect(
    () =>
      ctx.slots.inject('sidebar.right.tab.document', () =>
        ctx.slots.register({ name: 'sidebar.right.tab.document', key: ID, locale: NS }, Preview),
      ),
    'scholia: preview panel',
  )
}
