// @vitest-environment node
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs'
import { describe, expect, it } from 'vitest'

// Skip PDF tests if sample files are not available (e.g., in CI)
const pdfSamplesAvailable = existsSync(path.resolve('docs/pdf-samples/invoice.pdf'))

async function loadPdf(name: string) {
  const data = new Uint8Array(readFileSync(path.resolve(`docs/pdf-samples/${name}.pdf`)))
  const pdf = await getDocument({ data, useSystemFonts: true }).promise
  const pages = []
  for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
    const page = await pdf.getPage(pageNumber)
    const viewport = page.getViewport({ scale: 1 })
    const content = await page.getTextContent()
    const items = content.items.filter((item) => 'str' in item && 'transform' in item && 'width' in item) as Array<{
      str: string
      transform: number[]
      width: number
    }>
    pages.push({
      page,
      viewport,
      content,
      items,
      text: items.map((item) => item.str).join(' '),
    })
  }
  return { pdf, pages, first: pages[0]! }
}

describe.skipIf(!pdfSamplesAvailable)('PDF output', () => {
  it('extracts the invoice number, title and totals as searchable text', async () => {
    const { first } = await loadPdf('invoice')
    expect(first.text).toContain('TAX INVOICE')
    expect(first.text).toContain('S1306')
    expect(first.text).toContain('1,828.50')
    expect(first.text).toContain('SAR 1,590.00')
    expect(first.text).toContain('SAR 238.50')
  })

  it('prints the Arabian Desert quote from the sum of its lines', async () => {
    const { first } = await loadPdf('arabian-desert-quotation')
    expect(first.text).toContain('SAR 875.00')
    expect(first.text).toContain('SAR 131.25')
    expect(first.text).toContain('1,006.25')
    expect(first.text).toContain('Total Qty')
    expect(first.text).toContain('13')
    expect(first.text).toContain('One Thousand and Six Riyals and Twenty Five Halalas Only')
  })

  it('does not print barcode text in any sample', async () => {
    for (const name of ['invoice', 'quotation', 'arabian-desert-quotation', 'empty-profile-quotation', 'many-lines-invoice', 'multipage-invoice']) {
      const { pages } = await loadPdf(name)
      for (const page of pages) {
        expect(page.text.toUpperCase()).not.toContain('BARCODE')
        expect(page.text).not.toContain('الباركود')
        expect(page.text).not.toContain('Zaud Rehman')
      }
    }
  })

  it('prints the requested signature and payment terms wording', async () => {
    const { first } = await loadPdf('invoice')
    expect(first.text).toContain('Prepared by: Abdul Azeez')
    expect(first.text).toContain('Issued By')
    expect(first.text).not.toContain('Authorised Signatory')
    expect(first.text).toContain('CASH PAYMENT | CARD PAYMENT | BANK TRANSFER')
  })

  it('prints the delivery statement at the end of every document', async () => {
    for (const name of ['invoice', 'quotation', 'arabian-desert-quotation', 'empty-profile-quotation', 'many-lines-invoice', 'multipage-invoice']) {
      const { pages } = await loadPdf(name)
      const lastPage = pages.at(-1)!
      expect(lastPage.text).toContain('GOODS DELIVERED FROM DAMMAM INVENTORY')
      expect(lastPage.text).not.toContain('GOODS DELIVERED FROM DAMMAM STOCK')
    }
  })

  it('prints plain numbers in table cells and currency once in the header', async () => {
    const { first } = await loadPdf('invoice')
    expect(first.text).toContain('RATE (SAR)')
    expect(first.text).toContain('1,590.00')
    expect(first.text).not.toContain('SAR 1,590.00 15%')
  })

  it('prints dates without a time and keeps quantity on one line', async () => {
    const { first } = await loadPdf('invoice')
    expect(first.text).toContain('05-Dec-2026')
    expect(first.text).not.toContain('5 Dec 2026, 05:30')
    expect(first.text).toContain('30.000')
  })

  it('keeps the footer strip inside the page border', async () => {
    const { first } = await loadPdf('invoice')
    const footer = first.items.filter((item) => item.str.includes('Printed At') || item.str.includes('Page 1 of 1'))
    expect(footer.length).toBeGreaterThan(0)
    for (const item of footer) {
      expect(item.transform[4]).toBeGreaterThan(24)
      expect(item.transform[5]).toBeGreaterThan(24)
    }
  })

  it('places totals directly under the table on a 25-line invoice', async () => {
    const { pdf, first } = await loadPdf('many-lines-invoice')
    expect(pdf.numPages).toBe(1)
    const lastLine = first.items.filter((item) => item.str.includes('Installation item 25')).at(-1)
    const totals = first.items.filter((item) => item.str.includes('Total Qty')).at(-1)
    expect(lastLine).toBeDefined()
    expect(totals).toBeDefined()
    expect(Number(lastLine!.transform[5]) - Number(totals!.transform[5])).toBeLessThan(30)
  })

  it('keeps all text inside the page margins', async () => {
    const { first } = await loadPdf('invoice')
    const margin = 35
    const maxX = first.viewport.width - margin
    for (const item of first.items) {
      const x = Number(item.transform[4])
      const width = Number(item.width)
      expect(x).toBeGreaterThanOrEqual(margin)
      expect(x + width).toBeLessThanOrEqual(maxX)
    }
  })
})
