export const MAX_PHOTO_BYTES = 10 * 1024 * 1024
const ACCEPTED_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp'])
const MAIN_LONG_EDGE = 1000
const THUMB_LONG_EDGE = 200
const MAIN_TARGET_BYTES = 150 * 1024
const THUMB_TARGET_BYTES = 30 * 1024

export type PreparedPhoto = {
  main: Blob
  thumb: Blob
  width: number
  height: number
  extension: 'webp' | 'jpg'
}

let webpSupport: boolean | null = null

function supportsWebP(): boolean {
  if (webpSupport !== null) return webpSupport
  if (typeof document === 'undefined') {
    webpSupport = false
    return false
  }
  const canvas = document.createElement('canvas')
  canvas.width = 1
  canvas.height = 1
  webpSupport = canvas.toDataURL('image/webp').startsWith('data:image/webp')
  return webpSupport
}

export function validatePhotoFile(file: File): string | null {
  if (!ACCEPTED_TYPES.has(file.type)) return 'product.photo.invalidType10'
  if (file.size > MAX_PHOTO_BYTES) return 'product.photo.tooLarge10'
  return null
}

async function decode(file: File): Promise<{ source: CanvasImageSource; width: number; height: number; dispose: () => void }> {
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' })
      return {
        source: bitmap,
        width: bitmap.width,
        height: bitmap.height,
        dispose: () => bitmap.close(),
      }
    } catch {
      // Some browsers reject orientation hints for certain formats. Fall back to Image.
    }
  }

  const url = URL.createObjectURL(file)
  const image = new Image()
  image.decoding = 'async'
  image.src = url
  await image.decode()
  return {
    source: image,
    width: image.naturalWidth,
    height: image.naturalHeight,
    dispose: () => URL.revokeObjectURL(url),
  }
}

function scaled(width: number, height: number, longEdge: number) {
  const scale = Math.min(1, longEdge / Math.max(width, height))
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  }
}

function render(source: CanvasImageSource, width: number, height: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext('2d')
  if (!context) throw new Error('Canvas is not available')
  context.imageSmoothingEnabled = true
  context.imageSmoothingQuality = 'high'
  context.drawImage(source, 0, 0, width, height)
  return canvas
}

async function encode(canvas: HTMLCanvasElement, mime: string, targetBytes: number): Promise<Blob> {
  let quality = 0.82
  for (;;) {
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, mime, quality))
    if (!blob) throw new Error('Image encoding failed')
    if (blob.size <= targetBytes || quality <= 0.55) return blob
    quality = Math.round((quality - 0.07) * 100) / 100
  }
}

export async function preparePhoto(file: File): Promise<PreparedPhoto> {
  const invalid = validatePhotoFile(file)
  if (invalid) throw new Error(invalid)

  const decoded = await decode(file)
  try {
    const useWebP = supportsWebP()
    const mime = useWebP ? 'image/webp' : 'image/jpeg'
    const mainSize = scaled(decoded.width, decoded.height, MAIN_LONG_EDGE)
    const thumbSize = scaled(decoded.width, decoded.height, THUMB_LONG_EDGE)
    const mainCanvas = render(decoded.source, mainSize.width, mainSize.height)
    const thumbCanvas = render(decoded.source, thumbSize.width, thumbSize.height)
    const main = await encode(mainCanvas, mime, MAIN_TARGET_BYTES)
    const thumb = await encode(thumbCanvas, mime, THUMB_TARGET_BYTES)
    return {
      main,
      thumb,
      width: mainSize.width,
      height: mainSize.height,
      extension: useWebP ? 'webp' : 'jpg',
    }
  } finally {
    decoded.dispose()
  }
}

export function makePhotoPaths(productId: string, photoId: string, extension: PreparedPhoto['extension']) {
  const prefix = `products/${productId}/${photoId}`
  return {
    main: `${prefix}-main.${extension}`,
    thumb: `${prefix}-thumb.${extension}`,
  }
}
