import { h } from './element.js'

/**
 * Per-annotation colours.
 *
 * The Host stores an index so a colour survives reloads, and the same entry
 * paints its mark on the page and its accent in the list.
 */
const MARK_PALETTE = [
  { line: '#d08a1e', fill: 'rgba(208, 138, 30, .20)' },
  { line: '#2f7fd0', fill: 'rgba(47, 127, 208, .20)' },
  { line: '#2f9e6f', fill: 'rgba(47, 158, 111, .20)' },
  { line: '#8b5cf6', fill: 'rgba(139, 92, 246, .20)' },
  { line: '#d0456b', fill: 'rgba(208, 69, 107, .20)' },
  { line: '#0e9aa7', fill: 'rgba(14, 154, 167, .20)' },
  { line: '#c2551e', fill: 'rgba(194, 85, 30, .20)' },
  { line: '#6b7a8f', fill: 'rgba(107, 122, 143, .20)' },
]

/**
 * Resolve one annotation's colour.
 * @param entry - the stored annotation.
 * @returns the line and fill colours for its mark.
 */
export function markColor(entry: { id: string; color?: number }) {
  if (typeof entry.color === 'number' && Number.isInteger(entry.color))
    return MARK_PALETTE[Math.abs(entry.color) % MARK_PALETTE.length]
  // Annotations written before colours existed fall back to a stable hash.
  let hash = 0
  for (const char of String(entry?.id ?? '')) hash = (hash * 31 + char.charCodeAt(0)) % 100000
  return MARK_PALETTE[hash % MARK_PALETTE.length]
}
/** Line icons for the controls, so no glyph depends on a font. */
const ICONS = {
  left: ['M15 18l-6-6 6-6'],
  right: ['M9 18l6-6-6-6'],
  up: ['m6 15 6-6 6 6'],
  down: ['m6 9 6 6 6-6'],
  search: ['M10.5 4a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13Z', 'm16 16 5 5'],
  zoomIn: ['M12 5v14', 'M5 12h14'],
  zoomOut: ['M5 12h14'],
  fit: ['M3 5v14m18-14v14', 'M6 12h12m-9-3-3 3 3 3m6-6 3 3-3 3'],
  close: ['M18 6L6 18', 'M6 6l12 12'],
  outline: ['M4 6h2m4 0h10M4 12h2m4 0h10M4 18h2m4 0h10'],
  text: ['M8 4h2q2 0 2 2v12q0 2-2 2H8', 'M16 4h-2q-2 0-2 2m0 12q0 2 2 2h2'],
  region: ['M8 4H4v4m6-4h4m2 0h4v4m0 2v4m0 2v4h-4m-2 0h-4m-2 0H4v-4m0-2v-4'],
  point: ['M12 21s7-7 7-12a7 7 0 0 0-14 0c0 5 7 12 7 12Z', 'M12 7a2 2 0 1 0 0 4 2 2 0 0 0 0-4Z'],
}

/**
 * Read whether the shell is currently dark.
 *
 * The theme may be set by an attribute, a class or the OS, so the tokens are
 * the reliable signal: a probe element resolves one to a colour, in whichever
 * notation the shell authored it.
 * @param host - an element inside the shell, for inheritance.
 * @returns true when the surface colour reads dark.
 */
export function shellIsDark(host: HTMLElement | null) {
  try {
    const probe = globalThis.document.createElement('span')
    probe.style.color = 'var(--dsw-alias-bg-base, #ffffff)'
    probe.style.display = 'none'
    ;(host ?? globalThis.document.body)?.appendChild(probe)
    const resolved = globalThis.getComputedStyle(probe).color
    probe.remove()
    const rgb = /^rgba?\(([^)]+)\)/.exec(resolved)
    if (rgb !== null) {
      const [r, g, b] = rgb[1].split(/[\s,/]+/).map(Number)
      return 0.2126 * r + 0.7152 * g + 0.0722 * b < 128
    }
    // Chrome keeps modern notations as authored; oklch's L is already 0..1.
    const oklch = /^oklch\(([\d.]+)/.exec(resolved)
    if (oklch !== null) return Number(oklch[1]) < 0.6
  } catch {
    // An unreadable token just means "assume light".
  }
  return false
}

/**
 * The printed number on a page, when it differs from the physical index.
 * @param labels - `/PageLabels` from the PDF, or null.
 * @param page - 1-based physical page.
 * @returns the printed label, or undefined when there is nothing to add.
 */
export function pageLabelOf(labels: string[] | null, page: number) {
  const label = labels?.[page - 1]
  if (typeof label !== 'string' || label.length === 0) return undefined
  return label === String(page) ? undefined : label
}

/**
 * Render a page position the way a viewer does: `3 / 8`, or `3 / 8 (iv)` when
 * the document prints its own numbers.
 * @param page - 1-based physical page.
 * @param total - page count.
 * @param labels - `/PageLabels` from the PDF, or null.
 * @returns the text for the counter.
 */
export function formatPagePosition(page: number, total: number, labels: string[] | null) {
  const label = pageLabelOf(labels, page)
  return label === undefined ? `${page} / ${total}` : `${page} / ${total} (${label})`
}
/**
 * Render one line icon.
 * @param name - a key of ICONS.
 * @returns the svg element.
 */
export function icon(name: keyof typeof ICONS) {
  return h(
    'svg',
    {
      width: 16,
      height: 16,
      viewBox: '0 0 24 24',
      fill: 'none',
      stroke: 'currentColor',
      strokeWidth: 2,
      strokeLinecap: 'round',
      strokeLinejoin: 'round',
      'aria-hidden': 'true',
      focusable: 'false',
    },
    ICONS[name].map((d, index) => h('path', { key: index, d })),
  )
}

/**
 * Format a tiny template string.
 * @param {string} template - text with `{name}` slots.
 * @param {Record<string, unknown>} values - slot values.
 * @returns the filled text.
 */
export function format(template: string, values: Record<string, unknown>) {
  return template.replace(/\{(\w+)\}/g, (_match, key) => String(values[key] ?? ''))
}
