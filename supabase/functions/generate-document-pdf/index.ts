import { createClient } from 'npm:@supabase/supabase-js@2.120.0'
import {
  MAX_LINES,
  RENDERER_VERSION,
  QRCode,
  bytesToBase64,
  clean,
  corsHeaders,
  json,
  loadFonts,
  pdfmake,
  zatcaQr,
  buildDefinition,
} from './pdf.ts'
import type { Language, Payload, RequestBody } from './pdf.ts'

type PdfPayload = Payload & {
  document: Payload['document'] & { show_photos?: boolean }
  lines: Array<Payload['lines'][number] & { image_path?: string | null; image_data_url?: string | null }>
}

Deno.serve(async (request: Request) => {
  if (request.method === 'OPTIONS') return new Response(null, { headers: corsHeaders })
  if (request.method !== 'POST') return json({ error: 'Method not allowed' }, 405)

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL')
    const anonKey = Deno.env.get('SUPABASE_ANON_KEY')
    const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
    if (!supabaseUrl || !anonKey || !serviceKey) {
      return json({ error: 'Function is not configured' }, 500)
    }

    const internalToken = request.headers.get('X-Internal-Token') ?? ''
    const isInternalCall = internalToken !== '' && internalToken === serviceKey
    const authHeader = request.headers.get('Authorization') ?? ''
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : ''
    if (!isInternalCall && !token) return json({ error: 'Authentication required' }, 401)

    const userClient = createClient(supabaseUrl, anonKey, {
      global: token ? { headers: { Authorization: `Bearer ${token}` } } : {},
      auth: { persistSession: false },
    })
    if (!isInternalCall) {
      const { data: authData, error: authError } = await userClient.auth.getUser(token)
      if (authError || !authData.user) return json({ error: 'Invalid session' }, 401)
    }

    const body = (await request.json()) as RequestBody
    const documentId = (body.documentId ?? '').trim()
    if (!crypto.randomUUID || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(documentId)) {
      return json({ error: 'Invalid document id' }, 400)
    }

    const language: Language = body.language === 'ar' ? 'ar' : 'en'
    const mode = body.mode === 'download' ? 'download' : 'share'
    const expiresIn = Math.min(Math.max(Math.floor(Number(body.expiresIn) || 604800), 60), 604800)

    const { data: payload, error: payloadError } = await userClient.rpc('get_document_pdf_payload_v2', {
      p_id: documentId,
      p_language: language,
    })
    if (payloadError || !payload) {
      return json({ error: payloadError?.message ?? 'Document not available' }, 403)
    }

    const admin = createClient(supabaseUrl, serviceKey, {
      auth: { persistSession: false },
    })

    const basePayload = payload as PdfPayload
    const { data: arabicSettings, error: arabicError } = await admin
      .from('settings')
      .select('address_ar, tagline_ar')
      .single()
    if (!arabicError && arabicSettings) {
      basePayload.settings.address_ar = arabicSettings.address_ar ?? null
      basePayload.settings.tagline_ar = arabicSettings.tagline_ar ?? null
      basePayload.source = {
        ...basePayload.source,
        addressAr: arabicSettings.address_ar ?? null,
        taglineAr: arabicSettings.tagline_ar ?? null,
      }
    }
    if (basePayload.document.status !== 'draft' && basePayload.document.seller_snapshot) {
      const snapshot = basePayload.document.seller_snapshot
      basePayload.settings = { ...basePayload.settings, ...snapshot }
      basePayload.source = {
        ...basePayload.source,
        companyProfileVersion: snapshot.profile_version ?? null,
      }
    }

    const sourceHashBytes = await crypto.subtle.digest(
      'SHA-256',
      new TextEncoder().encode(`${RENDERER_VERSION}:${JSON.stringify((payload as PdfPayload).source)}`),
    )
    const hash = Array.from(new Uint8Array(sourceHashBytes))
      .map((byte) => byte.toString(16).padStart(2, '0'))
      .join('')

    const typedPayload = payload as PdfPayload
    if (typedPayload.lines.length > MAX_LINES) return json({ error: 'Document has too many lines' }, 400)

    const existing = typedPayload.document.pdf_files?.[language]
    let path = existing?.path ?? ''
    let generated = false

    if (existing?.hash === hash) {
      const check = await admin.storage.from('document-pdfs').info(path)
      if (check.error) path = ''
    }

    if (!path) {
      await loadFonts()

      let logoDataUrl: string | null = null
      if (typedPayload.settings.logo_path) {
        const { data: logoBlob, error: logoError } = await admin.storage
          .from('company-assets')
          .download(typedPayload.settings.logo_path)
        if (!logoError && logoBlob) {
          const logoBytes = new Uint8Array(await logoBlob.arrayBuffer())
          logoDataUrl = `data:${logoBlob.type || 'image/png'};base64,${bytesToBase64(logoBytes)}`
        }
      }

      let watermarkDataUrl: string | null = null
      if (
        typedPayload.settings.watermark_enabled === true &&
        typedPayload.settings.watermark_path
      ) {
        const { data: watermarkBlob, error: watermarkError } = await admin.storage
          .from('company-assets')
          .download(typedPayload.settings.watermark_path)
        if (!watermarkError && watermarkBlob) {
          const watermarkBytes = new Uint8Array(await watermarkBlob.arrayBuffer())
          watermarkDataUrl = `data:${watermarkBlob.type || 'image/png'};base64,${bytesToBase64(watermarkBytes)}`
        }
      }

      let qrDataUrl: string | null = null
      if (
        typedPayload.document.type === 'invoice' &&
        typedPayload.document.zatca_qr &&
        typedPayload.settings.zatca_enabled &&
        typedPayload.settings.vat_number
      ) {
        const encoded = zatcaQr({
          sellerName: clean(typedPayload.settings.company_name),
          vatNumber: typedPayload.settings.vat_number,
          timestamp: new Date(typedPayload.document.created_at).toISOString(),
          total: typedPayload.document.total,
          vatAmount: typedPayload.document.vat_amount,
        })
        qrDataUrl = await QRCode.toDataURL(encoded, { width: 220, margin: 1, errorCorrectionLevel: 'M' })
      }

      if (
        typedPayload.document.type === 'quotation' &&
        typedPayload.document.show_photos === true
      ) {
        const cache = new Map<string, string | null>()
        for (const line of typedPayload.lines) {
          const path = line.image_path ?? null
          if (!path) {
            line.image_data_url = null
            continue
          }
          if (!cache.has(path)) {
            const { data: blob, error } = await admin.storage.from('product-photos').download(path)
            if (error || !blob) {
              cache.set(path, null)
            } else {
              const bytes = new Uint8Array(await blob.arrayBuffer())
              cache.set(path, `data:${blob.type || 'image/webp'};base64,${bytesToBase64(bytes)}`)
            }
          }
          line.image_data_url = cache.get(path) ?? null
        }
      }

      const definition = buildDefinition(typedPayload, logoDataUrl, qrDataUrl, watermarkDataUrl)
      const output = pdfmake.createPdf(definition, {})
      const pdfBytes = new Uint8Array(await output.getBuffer())
      if (pdfBytes[0] !== 0x25 || pdfBytes[1] !== 0x50 || pdfBytes[2] !== 0x44 || pdfBytes[3] !== 0x46) {
        return json({ error: 'PDF generation failed' }, 500)
      }

      const safeNumber = typedPayload.document.number.replace(/[^a-zA-Z0-9._-]/g, '_')
      path = `${typedPayload.document.id}/${language}/${safeNumber}.pdf`
      const { error: uploadError } = await admin.storage
        .from('document-pdfs')
        .upload(path, pdfBytes, {
          upsert: true,
          contentType: 'application/pdf',
          cacheControl: '3600',
        })
      if (uploadError) return json({ error: 'Could not store the PDF' }, 500)

      const { error: markError } = await userClient.rpc('mark_document_pdf', {
        p_id: documentId,
        p_language: language,
        p_path: path,
        p_hash: hash,
      })
      if (markError) return json({ error: markError.message }, 500)
      generated = true
    }

    const downloadName = `${typedPayload.document.number}-${language}.pdf`
    const signedOptions = mode === 'download' ? { download: downloadName } : undefined
    const { data: signed, error: signError } = await admin.storage
      .from('document-pdfs')
      .createSignedUrl(path, expiresIn, signedOptions)
    if (signError || !signed) return json({ error: 'Could not create a secure link' }, 500)

    return json({
      signedUrl: signed.signedUrl,
      path,
      language,
      generated,
      expiresIn,
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unexpected error'
    return json({ error: message }, 500)
  }
})
