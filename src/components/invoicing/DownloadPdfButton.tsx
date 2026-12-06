import { useState } from 'react'
import { openPdf, useDocumentPdf } from '../../hooks/useDocumentPdf'
import { useI18n } from '../../lib/i18n'
import { Button } from '../ui/Button'

export function DownloadPdfButton({
  documentId,
  title,
}: {
  documentId: string | null
  title: string
}) {
  const { t, language } = useI18n()
  const pdf = useDocumentPdf()
  const [error, setError] = useState<string | null>(null)

  async function preview() {
    if (!documentId) return
    setError(null)
    try {
      const result = await pdf.mutateAsync({ documentId, language, mode: 'download' })
      openPdf(result.signedUrl)
    } catch (error) {
      setError(error instanceof Error ? error.message : t('pdf.linkFailed'))
    }
  }

  return (
    <div className="flex flex-col gap-1">
      <Button
        type="button"
        variant="secondary"
        disabled={!documentId}
        title={title}
        loading={pdf.isPending}
        onClick={() => void preview()}
      >
        {t('pdf.download')}
      </Button>
      {error ? <p className="text-[12px] text-[var(--bad)]">{error}</p> : null}
    </div>
  )
}
