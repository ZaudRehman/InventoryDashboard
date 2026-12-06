#!/usr/bin/env node
/*
 * One-time importer for the embedded product photos in the PLATO STOCK workbook.
 *
 * Default mode inspects the workbook, validates every picture, and writes a
 * review report to docs/product-photo-import-report.md. Nothing is uploaded.
 * Pass --apply to upload resized WebP files and write product_images rows.
 *
 * Configuration comes from the environment only:
 *   SUPABASE_URL or VITE_SUPABASE_URL   project URL
 *   SUPABASE_SERVICE_ROLE_KEY           service role key, never written to disk
 *   PRODUCT_PHOTO_UPLOADED_BY           optional uploader UUID (nullable column)
 */

import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomUUID } from 'node:crypto'
import ExcelJS from 'exceljs'
import sharp from 'sharp'
import { createClient } from '@supabase/supabase-js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const WORKBOOK_NAME = 'PLATO STOCK - DAMMAM-27.11.2026 ( correction mentioned.xlsx'
const WORKBOOK_PATH = path.join(ROOT, 'docs', WORKBOOK_NAME)
const REPORT_PATH = path.join(ROOT, 'docs', 'product-photo-import-report.md')

const BUCKET = 'product-photos'
const TABLE = 'product_images'
const MAX_SOURCE_BYTES = 10 * 1024 * 1024
const DATA_START_ROW = 4
const BRAND_COL = 1
const PRODUCT_COL = 2
const PICTURE_COL = 3
const ALLOWED_EXTENSIONS = new Set(['jpeg', 'jpg', 'png', 'webp'])
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

// Two source files in the workbook are truncated JPEGs. They are skipped even
// if an image decoder happens to recover a partial frame from them.
const KNOWN_CORRUPTED = new Set(['image319.jpeg', 'image323.jpeg'])

const APPLY = process.argv.includes('--apply')

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

function log(message) {
  console.log(message)
}

function warn(message) {
  console.warn(`WARN: ${message}`)
}

function fatal(message) {
  console.error(`FATAL: ${message}`)
  process.exit(1)
}

function cellText(value) {
  if (value === null || value === undefined) return ''
  if (typeof value === 'string') return value.trim()
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  if (value instanceof Date) return value.toISOString()
  if (typeof value === 'object') {
    if (Array.isArray(value.richText)) {
      return value.richText.map((part) => part.text ?? '').join('').trim()
    }
    if (typeof value.text === 'string') return value.text.trim()
    if ('result' in value) return cellText(value.result)
  }
  return String(value).trim()
}

function mdCell(value) {
  return String(value ?? '')
    .replace(/\|/g, '\\|')
    .replace(/\r?\n/g, ' ')
    .trim()
}

function imageLabel(medium) {
  if (!medium) return 'unknown image'
  const extension = String(medium.extension ?? '').toLowerCase()
  return `${medium.name ?? 'image'}${extension ? `.${extension}` : ''}`
}

function detectFormat(buffer) {
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'jpeg'
  }
  if (buffer.length >= PNG_SIGNATURE.length && buffer.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)) {
    return 'png'
  }
  if (
    buffer.length >= 12 &&
    buffer.toString('ascii', 0, 4) === 'RIFF' &&
    buffer.toString('ascii', 8, 12) === 'WEBP'
  ) {
    return 'webp'
  }
  return null
}

/*
 * Encodes one variant and walks quality, then scale, until the output lands in
 * the requested KB band. The loop is bounded so a single awkward image can
 * never stall the import.
 */
async function encodeVariant(buffer, { maxSide, minKb, maxKb, startQuality }) {
  let quality = startQuality
  let scale = 1
  let last = null

  for (let attempt = 0; attempt < 6; attempt += 1) {
    const side = Math.max(64, Math.round(maxSide * scale))
    const { data, info } = await sharp(buffer, { failOn: 'error', limitInputPixels: 200_000_000 })
      .rotate()
      .resize({ width: side, height: side, fit: 'inside', withoutEnlargement: true })
      .webp({ quality, effort: 4 })
      .toBuffer({ resolveWithObject: true })

    const kb = data.length / 1024
    last = { data, width: info.width, height: info.height, quality, kb }

    if (kb > maxKb) {
      if (quality > 52) quality = Math.max(52, quality - 10)
      else scale = Math.max(0.5, scale - 0.12)
      continue
    }
    if (kb < minKb) {
      if (quality < 92) {
        quality = Math.min(92, quality + 8)
        continue
      }
      return { ...last, inRange: false }
    }
    return { ...last, inRange: true }
  }

  return { ...last, inRange: false }
}

async function prepareImage(medium) {
  const label = imageLabel(medium)
  const buffer = medium?.buffer

  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    return { ok: false, label, reason: 'Missing image data' }
  }

  const extension = String(medium.extension ?? '').toLowerCase()
  if (!ALLOWED_EXTENSIONS.has(extension)) {
    return { ok: false, label, reason: `Unsupported format (${extension || 'unknown'})` }
  }
  if (buffer.length > MAX_SOURCE_BYTES) {
    return {
      ok: false,
      label,
      reason: `Source file over 10MB (${(buffer.length / (1024 * 1024)).toFixed(2)} MB)`,
    }
  }
  const detected = detectFormat(buffer)
  if (!detected || !ALLOWED_EXTENSIONS.has(detected)) {
    return { ok: false, label, reason: `Unrecognized image bytes (${detected ?? 'unknown'})` }
  }
  if (KNOWN_CORRUPTED.has(label)) {
    return { ok: false, label, reason: 'Corrupted image, known truncated file' }
  }

  try {
    const metadata = await sharp(buffer, { failOn: 'error', limitInputPixels: 200_000_000 }).metadata()
    if (!metadata.width || !metadata.height) throw new Error('Decoder returned no dimensions')

    const main = await encodeVariant(buffer, { maxSide: 1000, minKb: 80, maxKb: 150, startQuality: 80 })
    const thumb = await encodeVariant(buffer, { maxSide: 200, minKb: 10, maxKb: 20, startQuality: 80 })

    return { ok: true, label, sourceBytes: buffer.length, orientation: metadata.orientation ?? 1, main, thumb }
  } catch (error) {
    return { ok: false, label, reason: `Decode failed: ${error.message}` }
  }
}

async function fetchProducts(supabase) {
  const products = []
  const pageSize = 1000
  for (let from = 0; ; from += pageSize) {
    const { data, error } = await supabase
      .from('products')
      .select('id,name,brand,sku')
      .range(from, from + pageSize - 1)
    if (error) throw new Error(`Product lookup failed: ${error.message}`)
    const page = data ?? []
    products.push(...page)
    if (page.length < pageSize) break
  }
  return products
}

async function fetchExistingPhotoCounts(supabase) {
  const counts = new Map()
  const pageSize = 1000
  for (let from = 0; ; from += pageSize) {
    const { data, error } = await supabase
      .from(TABLE)
      .select('product_id')
      .range(from, from + pageSize - 1)
    if (error) throw new Error(`Existing photo lookup failed: ${error.message}`)
    const page = data ?? []
    for (const row of page) {
      counts.set(row.product_id, (counts.get(row.product_id) ?? 0) + 1)
    }
    if (page.length < pageSize) break
  }
  return counts
}

function buildReport(context) {
  const {
    mode, generatedAt, lastDataRow, totalAnchors, pictureAnchors, headerAnchors,
    multiRows, unmatched, rejected, noPhoto, products, matchedProducts,
    ready, applyResults, uploadedBy,
  } = context

  const lines = []
  lines.push('# Product photo import report')
  lines.push('')
  lines.push(`Generated: ${generatedAt}`)
  lines.push(`Mode: ${mode}`)
  lines.push(`Workbook: ${WORKBOOK_NAME}`)
  lines.push('Worksheet: first sheet')
  lines.push(`Data rows: ${DATA_START_ROW} to ${lastDataRow}`)
  lines.push(`Storage bucket: ${BUCKET}`)
  lines.push(`Database table: public.${TABLE}`)
  lines.push(`Uploaded by: ${uploadedBy ?? 'not supplied, column left null'}`)
  lines.push('')

  const failed = (applyResults ?? []).filter((item) => item.status === 'failed').length
  const uploaded = (applyResults ?? []).filter((item) => item.status === 'ok').length

  lines.push('## Summary')
  lines.push('')
  lines.push(`- Pictures anchored in the sheet: ${totalAnchors}`)
  lines.push(`- Product pictures anchored in column C: ${pictureAnchors}`)
  lines.push(`- Non product pictures outside column C: ${headerAnchors}`)
  lines.push(`- Rows with 2 or more pictures: ${multiRows.length}`)
  lines.push(`- Products in the database: ${products.length}`)
  lines.push(`- Distinct products matched to a picture: ${matchedProducts}`)
  lines.push(`- Pictures ready for import: ${ready.length}`)
  lines.push(`- Unmatched pictures: ${unmatched.length}`)
  lines.push(`- Rejected pictures: ${rejected.length}`)
  lines.push(`- Corrupted images: ${rejected.filter((item) => /corrupt|decode failed/i.test(item.reason)).length}`)
  lines.push(`- Products with no photo in the workbook: ${noPhoto.length}`)
  if (applyResults) {
    lines.push(`- Successfully uploaded and inserted: ${uploaded}`)
    lines.push(`- Failed uploads or inserts: ${failed}`)
  } else {
    lines.push('- Uploads and inserts: none, dry run only')
  }
  lines.push('')

  lines.push('## Corrupted images')
  lines.push('')
  lines.push('These source files are known to be truncated and are skipped.')
  lines.push('')
  for (const name of [...KNOWN_CORRUPTED].sort()) {
    lines.push(`- ${name} (known corrupted source file)`)
  }
  const decodedFailures = rejected.filter((item) => /decode failed/i.test(item.reason))
  if (decodedFailures.length > 0) {
    lines.push('')
    lines.push('Additional pictures that failed to decode during this run:')
    lines.push('')
    for (const item of decodedFailures) {
      lines.push(`- ${mdCell(item.image ?? item.label)} at row ${item.row}: ${mdCell(item.reason)}`)
    }
  }
  lines.push('')

  lines.push('## Rows with 2 or more pictures')
  lines.push('')
  lines.push('| Excel row | Brand | Product | Pictures |')
  lines.push('| --- | --- | --- | --- |')
  for (const entry of multiRows) {
    const list = entry.images.map((image) => mdCell(image)).join(', ')
    lines.push(`| ${entry.row} | ${mdCell(entry.brand)} | ${mdCell(entry.name)} | ${list} |`)
  }
  if (multiRows.length === 0) lines.push('| none | | | |')
  lines.push('')

  lines.push('## Unmatched pictures')
  lines.push('')
  lines.push('Pictures whose anchored row could not be matched to a product in the database.')
  lines.push('')
  lines.push('| Excel row | Image | Brand | Product | Reason |')
  lines.push('| --- | --- | --- | --- | --- |')
  for (const item of unmatched) {
    lines.push(
      `| ${item.row} | ${mdCell(item.image)} | ${mdCell(item.brand)} | ${mdCell(item.name)} | ${mdCell(item.reason)} |`,
    )
  }
  if (unmatched.length === 0) lines.push('| none | | | | |')
  lines.push('')

  lines.push('## Rejected pictures')
  lines.push('')
  lines.push('Pictures skipped because of format, size, or decoding problems.')
  lines.push('')
  lines.push('| Excel row | Image | Reason |')
  lines.push('| --- | --- | --- |')
  for (const item of rejected) {
    lines.push(`| ${item.row} | ${mdCell(item.image ?? item.label)} | ${mdCell(item.reason)} |`)
  }
  if (rejected.length === 0) lines.push('| none | | |')
  lines.push('')

  lines.push('## Products with no photo')
  lines.push('')
  lines.push('Workbook product rows with no picture anchored in column C.')
  lines.push('')
  lines.push('| Excel row | Brand | Product |')
  lines.push('| --- | --- | --- |')
  for (const item of noPhoto) {
    lines.push(`| ${item.row} | ${mdCell(item.brand)} | ${mdCell(item.name)} |`)
  }
  if (noPhoto.length === 0) lines.push('| none | | |')
  lines.push('')

  const outliers = ready.filter((item) => !item.prepared.main.inRange || !item.prepared.thumb.inRange)
  lines.push('## Size outliers')
  lines.push('')
  lines.push('Pictures whose encoded size fell outside the requested KB band after the bounded search.')
  lines.push('')
  lines.push('| Excel row | Image | Main KB | Thumb KB |')
  lines.push('| --- | --- | --- | --- |')
  for (const item of outliers) {
    lines.push(
      `| ${item.row} | ${mdCell(item.image)} | ${item.prepared.main.kb.toFixed(1)} | ${item.prepared.thumb.kb.toFixed(1)} |`,
    )
  }
  if (outliers.length === 0) lines.push('| none | | | |')
  lines.push('')

  if (applyResults) {
    lines.push('## Apply results')
    lines.push('')
    lines.push('| Excel row | Product ID | Image | Status | Paths | Detail |')
    lines.push('| --- | --- | --- | --- | --- | --- |')
    for (const item of applyResults) {
      const paths = item.status === 'ok' ? `${item.mainPath}, ${item.thumbPath}` : 'none, rolled back'
      lines.push(
        `| ${item.row} | ${mdCell(item.productId)} | ${mdCell(item.image)} | ${item.status} | ${mdCell(paths)} | ${mdCell(item.error ?? item.note ?? '')} |`,
      )
    }
    if (applyResults.length === 0) lines.push('| none | | | | | |')
    lines.push('')
  } else {
    lines.push('## Apply instructions')
    lines.push('')
    lines.push('This was a dry run. To upload the resized images and insert the database rows, rerun with `--apply`.')
    lines.push('')
  }

  return `${lines.join('\n')}\n`
}

async function main() {
  const url = (process.env.SUPABASE_URL ?? process.env.VITE_SUPABASE_URL ?? '').trim()
  const serviceKey = (process.env.SUPABASE_SERVICE_ROLE_KEY ?? '').trim()

  if (!url) fatal('SUPABASE_URL or VITE_SUPABASE_URL is required.')
  if (!serviceKey) {
    fatal('SUPABASE_SERVICE_ROLE_KEY is required. It must be supplied through the environment only.')
  }

  let parsedUrl
  try {
    parsedUrl = new URL(url)
  } catch {
    fatal('The Supabase URL is not a valid URL.')
  }
  const localHost = parsedUrl.hostname === 'localhost' || parsedUrl.hostname === '127.0.0.1'
  if (parsedUrl.protocol !== 'https:' && !(parsedUrl.protocol === 'http:' && localHost)) {
    fatal('The Supabase URL must use https, except for localhost.')
  }

  const uploadedBy = (process.env.PRODUCT_PHOTO_UPLOADED_BY ?? '').trim() || null
  if (uploadedBy && !UUID_PATTERN.test(uploadedBy)) {
    fatal('PRODUCT_PHOTO_UPLOADED_BY must be a UUID when supplied.')
  }

  const supabase = createClient(url, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { headers: { 'X-Client-Info': 'product-photo-import' } },
  })

  log(`Reading workbook: ${WORKBOOK_NAME}`)
  const workbook = new ExcelJS.Workbook()
  try {
    await workbook.xlsx.readFile(WORKBOOK_PATH)
  } catch (error) {
    fatal(`Unable to read the workbook: ${error.message}`)
  }
  const worksheet = workbook.worksheets[0]
  if (!worksheet) fatal('The workbook has no worksheets.')

  let lastDataRow = worksheet.rowCount
  for (let rowNumber = worksheet.rowCount; rowNumber >= DATA_START_ROW; rowNumber -= 1) {
    const row = worksheet.getRow(rowNumber)
    const markerFound = [BRAND_COL, PRODUCT_COL, PICTURE_COL].some((column) =>
      /^total\s+pcs\b/i.test(cellText(row.getCell(column).value)),
    )
    if (markerFound) {
      lastDataRow = rowNumber - 1
      break
    }
  }
  log(`Data rows: ${DATA_START_ROW} to ${lastDataRow}`)

  const anchors = []
  worksheet.getImages().forEach((image, index) => {
    const topLeft = image.range?.tl
    if (!topLeft) return
    // ExcelJS exposes nativeRow/nativeCol as zero based integers. The row and
    // col getters add a pixel offset fraction, so floor them as a fallback.
    const zeroRow = Number.isFinite(topLeft.nativeRow)
      ? topLeft.nativeRow
      : Math.floor(Number(topLeft.row))
    const zeroCol = Number.isFinite(topLeft.nativeCol)
      ? topLeft.nativeCol
      : Math.floor(Number(topLeft.col))
    if (!Number.isFinite(zeroRow) || !Number.isFinite(zeroCol)) return
    anchors.push({
      order: index,
      excelRow: zeroRow + 1,
      excelCol: zeroCol + 1,
      imageId: image.imageId,
      medium: workbook.getImage(image.imageId),
    })
  })

  const rowGroups = new Map()
  for (const anchor of anchors) {
    const group = rowGroups.get(anchor.excelRow) ?? []
    group.push(anchor)
    rowGroups.set(anchor.excelRow, group)
  }
  const multiRows = [...rowGroups.entries()]
    .map(([rowNumber, group]) => {
      const row = worksheet.getRow(rowNumber)
      return {
        row: rowNumber,
        brand: cellText(row.getCell(BRAND_COL).value),
        name: cellText(row.getCell(PRODUCT_COL).value),
        images: group.map((anchor) => imageLabel(anchor.medium)),
      }
    })
    .filter((entry) => entry.images.length >= 2)
    .sort((a, b) => a.row - b.row)

  const pictureAnchors = anchors
    .filter((anchor) => anchor.excelCol === PICTURE_COL)
    .sort((a, b) => a.excelRow - b.excelRow || a.order - b.order)

  log(`Fetching products from Supabase REST`)
  const products = await fetchProducts(supabase)
  log(`Loaded ${products.length} products`)

  const byBrandAndName = new Map()
  const byName = new Map()
  const addToMap = (map, key, id) => {
    const list = map.get(key) ?? []
    list.push(id)
    map.set(key, list)
  }
  for (const product of products) {
    const name = String(product.name ?? '').trim()
    const brand = String(product.brand ?? '').trim()
    if (!name) continue
    addToMap(byName, name, product.id)
    addToMap(byBrandAndName, `${brand}\u0000${name}`, product.id)
  }

  function matchProduct(brand, name) {
    if (!name) return { productId: null, reason: 'No product name in column B' }
    const exact = byBrandAndName.get(`${brand}\u0000${name}`) ?? []
    if (exact.length === 1) return { productId: exact[0], note: '' }
    if (exact.length > 1) {
      return { productId: null, reason: `Ambiguous brand and product name (${exact.length} matches)` }
    }
    const nameOnly = byName.get(name) ?? []
    if (nameOnly.length === 1) {
      return { productId: nameOnly[0], note: 'Matched by name only, workbook brand differs' }
    }
    if (nameOnly.length > 1) {
      return { productId: null, reason: `Ambiguous product name (${nameOnly.length} matches)` }
    }
    return { productId: null, reason: 'No product with this exact name and brand' }
  }

  const unmatched = []
  const candidates = []
  const seenPairs = new Set()

  for (const anchor of pictureAnchors) {
    const row = worksheet.getRow(anchor.excelRow)
    const brand = cellText(row.getCell(BRAND_COL).value)
    const name = cellText(row.getCell(PRODUCT_COL).value)
    const image = imageLabel(anchor.medium)

    if (anchor.excelRow < DATA_START_ROW || anchor.excelRow > lastDataRow) {
      unmatched.push({
        row: anchor.excelRow, image, brand, name,
        reason: `Row outside data range (${DATA_START_ROW} to ${lastDataRow})`,
      })
      continue
    }

    const match = matchProduct(brand, name)
    if (!match.productId) {
      unmatched.push({ row: anchor.excelRow, image, brand, name, reason: match.reason })
      continue
    }

    const pairKey = `${match.productId}\u0000${anchor.imageId}`
    if (seenPairs.has(pairKey)) continue
    seenPairs.add(pairKey)

    candidates.push({
      row: anchor.excelRow,
      order: anchor.order,
      image,
      imageId: anchor.imageId,
      medium: anchor.medium,
      brand,
      name,
      productId: match.productId,
      note: match.note,
    })
  }

  const keysWithPicture = new Set()
  for (const anchor of pictureAnchors) {
    const row = worksheet.getRow(anchor.excelRow)
    keysWithPicture.add(
      `${cellText(row.getCell(BRAND_COL).value)}\u0000${cellText(row.getCell(PRODUCT_COL).value)}`,
    )
  }
  const noPhoto = []
  for (let rowNumber = DATA_START_ROW; rowNumber <= lastDataRow; rowNumber += 1) {
    const row = worksheet.getRow(rowNumber)
    const brand = cellText(row.getCell(BRAND_COL).value)
    const name = cellText(row.getCell(PRODUCT_COL).value)
    if (!name) continue
    if (keysWithPicture.has(`${brand}\u0000${name}`)) continue
    noPhoto.push({ row: rowNumber, brand, name })
  }

  log(`Validating and resizing ${candidates.length} unique product pictures`)
  const preparedCache = new Map()
  const rejected = []
  const ready = []
  for (let index = 0; index < candidates.length; index += 1) {
    const candidate = candidates[index]
    if (!preparedCache.has(candidate.imageId)) {
      preparedCache.set(candidate.imageId, await prepareImage(candidate.medium))
    }
    const prepared = preparedCache.get(candidate.imageId)
    if (!prepared.ok) {
      rejected.push({
        row: candidate.row,
        image: prepared.label,
        reason: prepared.reason,
      })
      continue
    }
    ready.push({ ...candidate, prepared })
    if ((index + 1) % 25 === 0 || index + 1 === candidates.length) {
      log(`Prepared ${index + 1}/${candidates.length} pictures`)
    }
  }

  const groups = new Map()
  for (const item of ready) {
    const group = groups.get(item.productId) ?? []
    group.push(item)
    groups.set(item.productId, group)
  }
  for (const group of groups.values()) {
    group.sort((a, b) => a.row - b.row || a.order - b.order)
    group.forEach((item, index) => {
      item.isPrimary = index === 0
      item.sortOrder = index
    })
  }

  const baseContext = {
    mode: APPLY ? 'apply' : 'dry run',
    generatedAt: new Date().toISOString(),
    lastDataRow,
    totalAnchors: anchors.length,
    pictureAnchors: pictureAnchors.length,
    headerAnchors: anchors.length - pictureAnchors.length,
    multiRows,
    unmatched,
    rejected,
    noPhoto,
    products,
    matchedProducts: groups.size,
    ready,
    uploadedBy,
  }

  try {
    await fs.writeFile(REPORT_PATH, buildReport(baseContext), 'utf8')
  } catch (error) {
    fatal(`Unable to write the report: ${error.message}`)
  }
  log(`Report written: ${path.relative(ROOT, REPORT_PATH)}`)

  if (!APPLY) {
    log('Dry run complete. No files were uploaded and no rows were inserted.')
    log('Pass --apply to upload the resized images and insert the product_images rows.')
    return
  }

  const existingCounts = await fetchExistingPhotoCounts(supabase)
  const allItems = []
  let alreadyImported = 0
  for (const [productId, group] of groups.entries()) {
    const existing = existingCounts.get(productId) ?? 0
    alreadyImported += Math.min(existing, group.length)
    allItems.push(...group.slice(existing))
  }
  log(`Resuming: ${alreadyImported} pictures already in the database`)
  const applyResults = []
  log(`Uploading ${allItems.length} remaining pictures to ${BUCKET}`)

  for (let index = 0; index < allItems.length; index += 1) {
    const item = allItems[index]
    const uuid = randomUUID()
    const mainPath = `products/${item.productId}/${uuid}-main.webp`
    const thumbPath = `products/${item.productId}/${uuid}-thumb.webp`
    const uploadedPaths = []

    try {
      const mainUpload = await supabase.storage.from(BUCKET).upload(mainPath, item.prepared.main.data, {
        contentType: 'image/webp',
        cacheControl: '3600',
        upsert: false,
      })
      if (mainUpload.error) throw new Error(`main upload: ${mainUpload.error.message}`)
      uploadedPaths.push(mainPath)

      const thumbUpload = await supabase.storage.from(BUCKET).upload(thumbPath, item.prepared.thumb.data, {
        contentType: 'image/webp',
        cacheControl: '3600',
        upsert: false,
      })
      if (thumbUpload.error) throw new Error(`thumb upload: ${thumbUpload.error.message}`)
      uploadedPaths.push(thumbPath)

      const insert = await supabase.from(TABLE).insert({
        product_id: item.productId,
        main_path: mainPath,
        thumb_path: thumbPath,
        width: item.prepared.main.width,
        height: item.prepared.main.height,
        file_size: item.prepared.main.data.length,
        is_primary: item.isPrimary,
        sort_order: item.sortOrder,
        uploaded_by: uploadedBy,
        uploaded_at: new Date().toISOString(),
      })
      if (insert.error) throw new Error(`insert: ${insert.error.message}`)

      applyResults.push({
        row: item.row,
        productId: item.productId,
        image: item.image,
        status: 'ok',
        mainPath,
        thumbPath,
        note: item.note,
      })
      log(`[${index + 1}/${allItems.length}] imported ${item.image} for product ${item.productId}`)
    } catch (error) {
      const removal = await supabase.storage.from(BUCKET).remove(uploadedPaths)
      if (removal.error) {
        warn(`Rollback failed for ${item.image}: ${removal.error.message}`)
      }
      applyResults.push({
        row: item.row,
        productId: item.productId,
        image: item.image,
        status: 'failed',
        mainPath,
        thumbPath,
        error: error.message,
      })
      log(`[${index + 1}/${allItems.length}] failed ${item.image} for product ${item.productId}: ${error.message}`)
    }
  }

  try {
    await fs.writeFile(REPORT_PATH, buildReport({ ...baseContext, applyResults }), 'utf8')
  } catch (error) {
    fatal(`Unable to update the report: ${error.message}`)
  }

  const failed = applyResults.filter((item) => item.status === 'failed').length
  log(`Apply complete. ${applyResults.length - failed} imported, ${failed} failed.`)
  if (failed > 0) process.exitCode = 1
}

main().catch((error) => {
  console.error(`FATAL: ${error?.stack ?? String(error)}`)
  process.exit(1)
})
