import { useMutation } from '@tanstack/react-query'
import { supabase } from '../lib/supabase'

export type PdfLanguage = 'en' | 'ar'
export type PdfMode = 'download' | 'share'

export type PdfResponse = {
  signedUrl: string
  path: string
  language: PdfLanguage
  generated: boolean
  expiresIn: number
}

export function useDocumentPdf() {
  return useMutation<PdfResponse, Error, { documentId: string; language: PdfLanguage; mode: PdfMode }>({
    mutationFn: async ({ documentId, language, mode }) => {
      const { data, error } = await supabase.functions.invoke('generate-document-pdf', {
        body: { documentId, language, mode, expiresIn: 604800 },
      })
      if (error) throw error
      if (data?.error) throw new Error(String(data.error))
      return data as PdfResponse
    },
  })
}

export function openPdf(url: string): void {
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.target = '_blank'
  anchor.rel = 'noopener noreferrer'
  document.body.append(anchor)
  anchor.click()
  anchor.remove()
}
