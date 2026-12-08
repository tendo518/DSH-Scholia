/**
 * The Client half, mounted without a browser.
 *
 * A blank preview is indistinguishable from a preview that never registered, so
 * this evaluates the module against stubbed services, registers both document
 * bodies, and renders the panel once. It catches the whole class of mistakes that
 * only appear at mount — a temporal-dead-zone reference, a missing locale key, a
 * slot registration shape the host does not expect.
 */

import { runInNewContext } from 'node:vm'
import type { PreviewProps, ClientContext } from '../src/client/types.js'
import { readFileSync } from 'node:fs'

import { check, equal } from './helpers.mts'

export const name = 'client: mounts and renders'

export async function run() {
  const source = readFileSync(new URL(import.meta.resolve('dsh-plugin-scholia/client')), 'utf8')

  interface Descriptor {
    factory(require: (specifier: string) => unknown): { apply(ctx: ClientContext): void }
  }
  interface Element {
    type(props: PreviewProps): { props: { className: string } }
    props: PreviewProps
  }
  type Definition = Parameters<ClientContext['documentPreviews']['register']>[0]
  let descriptor: Descriptor | undefined
  const React = {
    createElement: (type: unknown, props: unknown, ...children: unknown[]) => ({ type, props, children }),
    useState: (initial: unknown) => [typeof initial === 'function' ? initial() : initial, () => {}],
    useEffect: () => {},
    useLayoutEffect: () => {},
    useCallback: (callback: unknown) => callback,
    useMemo: (factory: () => unknown) => factory(),
    useRef: (value: unknown) => ({ current: value }),
    Component: class {
      props: unknown
      state = {}
      constructor(props: unknown) {
        this.props = props
      }
      setState() {}
    },
  }

  const definitions: Definition[] = []
  const cells: { cell: { key: string }; component(props: PreviewProps): { children: Element[] } }[] = []
  const ctx: ClientContext = {
    locale: { register: () => () => {}, bind: () => (key) => key },
    slots: {
      inject: (_slot, callback) => callback(),
      register: (cell, component) => {
        cells.push({
          cell,
          component: component as unknown as (props: PreviewProps) => { children: Element[] },
        })
        return () => {}
      },
    },
    documentPreviews: {
      register: (definition) => {
        definitions.push(definition)
        return () => {}
      },
    },
    effect: (effect, label) => {
      try {
        return effect() ?? (() => {})
      } catch (error) {
        throw new Error(`${label}: ${error instanceof Error ? error.message : error}`)
      }
    },
  }

  const window = {
    __ModuleLoader__: {
      load: (module: Descriptor) => {
        descriptor = module
      },
    },
    localStorage: { getItem: () => null, setItem: () => {} },
    document: {},
    getComputedStyle: () => ({ color: 'rgb(255, 255, 255)' }),
    matchMedia: () => ({ addEventListener: () => {}, removeEventListener: () => {} }),
  }
  runInNewContext(source, { window, AbortController })

  check(descriptor !== undefined, 'the module registers itself with the loader')
  const plugin = descriptor.factory((spec) => {
    if (spec === 'react') return React
    throw new Error(`unexpected require: ${spec}`)
  })
  plugin.apply(ctx)

  equal(
    definitions.map(({ id }) => id),
    ['dsh-scholia'],
    'one renderer claim',
  )
  equal(definitions[0].extensions, ['typ', 'tex', 'pdf'], 'rendered extensions')
  equal(definitions[0].binaryExtensions, ['pdf'], 'standalone PDFs are binary')
  equal(definitions[0].loading, 'renderer', 'all formats load through the renderer')
  equal(
    cells.map(({ cell }) => cell.key),
    ['dsh-scholia'],
    'one PDF reader',
  )

  // Render the panel once: hooks are stubs, so this only proves the module-level
  // wiring of the component holds.
  const wrapper = cells[0].component({
    sessionId: 'session',
    resourceAddress: 'dsh-resource://file/session/session/examples/demo.typ',
    content: { kind: 'renderer', revision: 0 },
    scrollportRef: () => {},
  })
  const body = wrapper.children[0]
  const tree = body.type(body.props)
  check(tree?.props?.className === 'dsh-scholia-root', 'the panel renders its root')
}
