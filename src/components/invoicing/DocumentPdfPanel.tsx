import { useEffect, useState } from 'react'
import { Button } from '../ui/Button'
import { Card } from '../ui/Card'
import { useToast } from '../ui/ToastProvider'
import { useDocumentPdf, openPdf, type PdfLanguage } from '../../hooks/useDocumentPdf'
import { useI18n } from '../../lib/i18n'
import { copyToClipboard, mailtoUrl, whatsappUrl } from '../../lib/quotations'

type Action = 'download' | 'copy' | 'email' | 'whatsapp' | null

export function DocumentPdfPanel({
  documentId,
  number,
  title,
}: {
  documentId: string
  number: string
  title: string
}) {
  const { t, language: uiLanguage } = useI18n()
  const { showToast } = useToast()
  const mutation = useDocumentPdf()
  const [language, setLanguage] = useState<PdfLanguage>(uiLanguage)
  const [link, setLink] = useState('')
  const [pending, setPending] = useState<Action>(null)

  useEffect(() => {
    setLanguage(uiLanguage)
    setLink('')
  }, [uiLanguage])

  async function getLink(): Promise<string | null> {
    try {
      const result = await mutation.mutateAsync({
        documentId,
        language,
        mode: 'share',
      })
      setLink(result.signedUrl)
      return result.signedUrl
    } catch (error) {
      showToast(error instanceof Error ? error.message : t('pdf.linkFailed'), 'error')
      return null
    }
  }

  async function download() {
    setPending('download')
    try {
      const result = await mutation.mutateAsync({
        documentId,
        language,
        mode: 'download',
      })
      openPdf(result.signedUrl)
    } catch (error) {
      showToast(error instanceof Error ? error.message : t('pdf.linkFailed'), 'error')
    } finally {
      setPending(null)
    }
  }

  async function copy() {
    setPending('copy')
    try {
      const url = link || (await getLink())
      if (!url) return
      const ok = await copyToClipboard(url)
      showToast(t(ok ? 'pdf.linkReady' : 'pdf.linkFailed'), ok ? 'success' : 'error')
    } finally {
      setPending(null)
    }
  }

  async function email() {
    setPending('email')
    try {
      const url = link || (await getLink())
      if (!url) return
      window.location.href = mailtoUrl(`${title} ${number}`, `${title} ${number}\n${url}`)
    } finally {
      setPending(null)
    }
  }

  async function whatsapp() {
    setPending('whatsapp')
    try {
      const url = link || (await getLink())
      if (!url) return
      window.open(whatsappUrl(`${title} ${number}\n${url}`), '_blank', 'noopener,noreferrer')
    } finally {
      setPending(null)
    }
  }

  return (
    <Card>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <h2 className="text-base font-semibold text-[var(--ink)]">{t('pdf.title')}</h2>
        <label className="flex items-center gap-2 text-xs text-[var(--muted)]">
          {t('pdf.language')}
          <select
            value={language}
            onChange={(event) => {
              setLanguage(event.target.value as PdfLanguage)
              setLink('')
            }}
            className="h-9 rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] px-2 text-sm"
          >
            <option value="en">English</option>
            <option value="ar">العربية</option>
          </select>
        </label>
      </div>

      <div className="mt-4 flex flex-wrap gap-2">
        <Button loading={pending === 'download'} onClick={() => void download()}>{t('pdf.download')}</Button>
        <Button variant="secondary" loading={pending === 'copy'} onClick={() => void copy()}>{t('pdf.copyLink')}</Button>
        <Button variant="secondary" loading={pending === 'email'} onClick={() => void email()}>{t('pdf.email')}</Button>
        <Button variant="secondary" loading={pending === 'whatsapp'} onClick={() => void whatsapp()}>{t('whatsapp.sharePdf')}</Button>
      </div>

      {link ? (
        <p dir="ltr" className="mt-3 break-all rounded-lg bg-[var(--surface-2)] p-2 text-xs text-[var(--muted)]">
          {link}
        </p>
      ) : null}
    </Card>
  )
}
