import { h } from './element.js'
import type { usePdfSourceLink } from './use-pdf-source-link.js'
import { format } from './ui.js'

const errors: Record<string, string> = {
  'pdf/source-index-unavailable': 'pdfSourceMissing',
  'pdf/source-index-invalid': 'pdfSourceInvalid',
  'pdf/source-link-stale': 'pdfSourceStale',
}

export function PdfSourceControl({
  source,
  disabled,
  t,
}: {
  source: ReturnType<typeof usePdfSourceLink>
  disabled: boolean
  t: (key: string) => string
}) {
  const { current, ready, toggle } = source
  let status = t('linkPdfSourceHelp')
  let title = status
  if (current?.phase === 'linked') {
    const { source: file } = current.link
    status = format(t('linkedPdfSource'), { file: file.split(/[\\/]/).pop() ?? '' })
    title = file
  } else if (current?.phase === 'loading') {
    status = title = t('checkingPdfSource')
  } else if (current?.phase === 'failed') {
    status = title = t(errors[current.code ?? ''] ?? 'pdfSourceFailed')
  }
  return h(
    'div',
    { className: 'dsh-scholia-source-link' },
    h(
      'button',
      {
        type: 'button',
        className: 'dsh-scholia-btn',
        'aria-pressed': current?.phase === 'linked',
        disabled: disabled || !ready || current?.phase === 'loading',
        onClick: () => void toggle(),
      },
      t('linkPdfSource'),
    ),
    h(
      'small',
      { className: 'dsh-scholia-muted dsh-scholia-source-link-status', role: 'status', title },
      status,
    ),
  )
}
