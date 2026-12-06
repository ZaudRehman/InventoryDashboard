import { createClient } from 'npm:@supabase/supabase-js@2.120.0'

const BATCH_SIZE = 5
const STUCK_MINUTES = 15
const PDF_BUCKET = 'document-pdfs'
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers':
    'authorization, x-client-info, apikey, content-type, x-worker-key',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  })
}

type ClaimedJob = {
  id: string
  job_type: string
  document_id: string
  payload: unknown
  attempts: number | null
}

type AdminClient = ReturnType<typeof createClient<any>>

type JobContext = {
  admin: AdminClient
  supabaseUrl: string
  serviceKey: string
}

function asRecord(value: unknown): Record<string, unknown> {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>
  }
  return {}
}

function pdfPathFrom(result: Record<string, unknown>): string {
  if (typeof result.path === 'string' && result.path.trim()) return result.path.trim()
  if (typeof result.signedUrl === 'string' && result.signedUrl) {
    const url = new URL(result.signedUrl)
    const marker = `/${PDF_BUCKET}/`
    const index = url.pathname.indexOf(marker)
    if (index >= 0) {
      const path = decodeURIComponent(url.pathname.slice(index + marker.length))
      if (path) return path
    }
  }
  throw new Error('PDF response did not include a storage path')
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
  const digest = await crypto.subtle.digest('SHA-256', buffer)
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('')
}

async function renderPdf(job: ClaimedJob, ctx: JobContext): Promise<void> {
  const payload = asRecord(job.payload)
  const suppliedId = typeof payload.documentId === 'string' ? payload.documentId.trim() : ''
  const documentId = UUID.test(suppliedId) ? suppliedId : job.document_id
  if (!UUID.test(documentId)) throw new Error('Job has no valid document id')

  const language = payload.language === 'ar' ? 'ar' : 'en'
  const endpoint = `${ctx.supabaseUrl.replace(/\/+$/, '')}/functions/v1/generate-document-pdf`

  const response = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${ctx.serviceKey}`,
      'X-Internal-Token': ctx.serviceKey,
    },
    body: JSON.stringify({ documentId, language, mode: 'download' }),
  })
  const body = await response.text()
  if (!response.ok) {
    throw new Error(`PDF renderer returned ${response.status}: ${body.slice(0, 500)}`)
  }

  let result: Record<string, unknown>
  try {
    result = asRecord(JSON.parse(body))
  } catch {
    throw new Error('PDF renderer returned invalid JSON')
  }
  if (result.error) throw new Error(String(result.error))

  const path = pdfPathFrom(result)
  const { data: blob, error: downloadError } = await ctx.admin.storage
    .from(PDF_BUCKET)
    .download(path)
  if (downloadError || !blob) {
    throw new Error(downloadError?.message ?? 'Could not download the rendered PDF')
  }

  const bytes = new Uint8Array(await blob.arrayBuffer())
  if (bytes.length < 5 || new TextDecoder().decode(bytes.subarray(0, 4)) !== '%PDF') {
    throw new Error('Rendered object is not a PDF')
  }

  const { error: upsertError } = await ctx.admin.from('document_files').upsert(
    {
      document_id: documentId,
      path,
      kind: 'pdf',
      sha256: await sha256Hex(bytes),
      size_bytes: bytes.length,
    },
    { onConflict: 'document_id,kind' },
  )
  if (upsertError) throw new Error(upsertError.message)
}

async function expireSweep(ctx: JobContext): Promise<void> {
  const expired = await ctx.admin.rpc('expire_overdue_quotations')
  if (expired.error) throw new Error(expired.error.message)

  const { data: due, error } = await ctx.admin
    .from('documents')
    .select('id, number, salesman_id, follow_up_at')
    .eq('type', 'quotation')
    .eq('status', 'sent')
    .lte('follow_up_at', new Date().toISOString())
  if (error) throw new Error(error.message)

  for (const quote of due ?? []) {
    if (!quote.salesman_id) continue
    await ctx.admin.rpc('enqueue_job', {
      p_job_type: 'follow_up_reminder',
      p_document_id: quote.id,
      p_payload: {
        userId: quote.salesman_id,
        documentId: quote.id,
        title: `Follow up ${quote.number}`,
        body: `Quotation ${quote.number} is ready for follow up.`,
      },
    })
  }
}

async function followUpReminder(job: ClaimedJob, ctx: JobContext): Promise<void> {
  const payload = asRecord(job.payload)
  const userId = typeof payload.userId === 'string' ? payload.userId : ''
  const title = typeof payload.title === 'string' ? payload.title : 'Quotation follow up'
  const body = typeof payload.body === 'string' ? payload.body : 'A quotation needs follow up.'
  const documentId = typeof payload.documentId === 'string' ? payload.documentId : job.document_id
  if (!UUID.test(userId)) throw new Error('Follow-up job has no valid user id')

  const { error } = await ctx.admin.rpc('create_notification', {
    p_user_id: userId,
    p_title: title,
    p_body: body,
    p_document_id: UUID.test(documentId) ? documentId : null,
  })
  if (error) throw new Error(error.message)
}

async function processJob(job: ClaimedJob, ctx: JobContext): Promise<void> {
  if (job.job_type === 'render_pdf') {
    await renderPdf(job, ctx)
    return
  }
  if (job.job_type === 'expire_sweep') {
    await expireSweep(ctx)
    return
  }
  if (job.job_type === 'follow_up_reminder') {
    await followUpReminder(job, ctx)
    return
  }
  throw new Error(`Unsupported job type: ${String(job.job_type)}`)
}

Deno.serve(async (request: Request) => {
  if (request.method === 'OPTIONS') return new Response(null, { headers: corsHeaders })
  if (request.method !== 'POST') return json({ error: 'Method not allowed' }, 405)

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL')
    const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
    const workerKey = Deno.env.get('DOCUMENT_JOB_WORKER_KEY')
    if (!supabaseUrl || !serviceKey) return json({ error: 'Function is not configured' }, 500)
    if (!workerKey) return json({ error: 'Worker key is not configured' }, 503)
    if ((request.headers.get('X-Worker-Key') ?? '') !== workerKey) {
      return json({ error: 'Unauthorized' }, 401)
    }

    const admin = createClient<any>(supabaseUrl, serviceKey, { auth: { persistSession: false } })
    const ctx: JobContext = { admin, supabaseUrl, serviceKey }
    const workerName =
      Deno.env.get('DOCUMENT_JOB_WORKER_NAME') ?? `document-jobs-${crypto.randomUUID()}`

    const rawBody = await request.text()
    let requested: Record<string, unknown> = {}
    if (rawBody.trim()) {
      try {
        requested = asRecord(JSON.parse(rawBody))
      } catch {
        return json({ error: 'Invalid JSON body' }, 400)
      }
    }
    if (requested.enqueue === 'expire_sweep') {
      const { error: enqueueError } = await admin.rpc('enqueue_job', {
        p_job_type: 'expire_sweep',
        p_payload: {},
      })
      if (enqueueError) throw new Error(enqueueError.message)
    }

    const requeue = await admin.rpc('requeue_stuck_jobs', { p_minutes: STUCK_MINUTES })
    if (requeue.error) throw new Error(requeue.error.message)

    const processed: string[] = []
    const failed: string[] = []

    for (let index = 0; index < BATCH_SIZE; index += 1) {
      const { data: claimed, error: claimError } = await admin.rpc('claim_jobs', {
        p_worker: workerName,
        p_limit: 1,
      })
      if (claimError) throw new Error(claimError.message)

      const job = claimed as ClaimedJob | null
      if (!job || typeof job.id !== 'string') break

      try {
        await processJob(job, ctx)
        const { error: completeError } = await admin.rpc('complete_job', { p_id: job.id })
        if (completeError) throw new Error(completeError.message)
        processed.push(job.id)
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Unexpected error'
        failed.push(job.id)
        try {
          const { error: failError } = await admin.rpc('fail_job', {
            p_id: job.id,
            p_error: message,
          })
          if (failError) console.error(`fail_job failed for ${job.id}:`, failError.message)
        } catch (failError) {
          console.error(`fail_job threw for ${job.id}:`, failError)
        }
      }
    }

    return json({
      requeued: typeof requeue.data === 'number' ? requeue.data : 0,
      processed: processed.length,
      failed: failed.length,
      processedIds: processed,
      failedIds: failed,
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unexpected error'
    return json({ error: message }, 500)
  }
})
