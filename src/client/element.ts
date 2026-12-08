import { createElement, type JSX, type ReactNode, type ReactElement } from 'react'

/** Preserve each HTML tag's event and ref types when creating controls. */
export const h = createElement as <K extends keyof JSX.IntrinsicElements>(
  tag: K,
  props?: (JSX.IntrinsicElements[K] & { [attribute: `data-${string}`]: unknown }) | null,
  ...children: ReactNode[]
) => ReactElement
