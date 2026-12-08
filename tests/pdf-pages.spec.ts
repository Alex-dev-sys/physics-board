import { expect, test } from '@playwright/test'

function multiPagePdf(pages: number, padding = 0): Buffer {
 const objects: string[] = []
 const kids = Array.from({ length: pages }, (_, i) => `${3 + i * 2} 0 R`).join(' ')
 objects.push('<< /Type /Catalog /Pages 2 0 R >>')
 objects.push(`<< /Type /Pages /Kids [${kids}] /Count ${pages} >>`)
 const font = '<< /Font << /F1 << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> >> >>'
 for (let i = 0; i < pages; i++) {
  const shade = (0.2 + 0.6 * i / Math.max(1, pages - 1)).toFixed(2)
  // Helvetica is not embedded, so pdf.js warns if standardFontDataUrl is missing.
  const content = `${shade} 0 0 rg 50 50 400 600 re f BT /F1 24 Tf 80 640 Td (Page ${i + 1}) Tj ET` +
   (padding ? '\n%' + 'x'.repeat(padding) : '')
  objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 500 700] /Resources ${font} /Contents ${4 + i * 2} 0 R >>`)
  objects.push(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`)
 }
 const pieces = [Buffer.from('%PDF-1.4\n')]
 const offsets: string[] = []
 let offset = pieces[0].length
 for (const [i, object] of objects.entries()) {
  const piece = Buffer.from(`${i + 1} 0 obj\n${object}\nendobj\n`)
  offsets.push(String(offset).padStart(10, '0') + ' 00000 n \n')
  pieces.push(piece)
  offset += piece.length
 }
 pieces.push(Buffer.from(`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.join('')}` +
  `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${offset}\n%%EOF\n`))
 return Buffer.concat(pieces)
}

for (const padding of [0, 3_000_000]) {
 test(`every page of a multi-page PDF renders (${padding ? 'large' : 'small'} file)`, async ({ page }) => {
  const warnings: string[] = []
  page.on('console', message => {
   if (/wasmUrl|standardFontDataUrl|cMapUrl|iccUrl/.test(message.text())) warnings.push(message.text())
  })
  await page.goto('/board')
  await expect(page.locator('.tl-canvas')).toBeVisible()
  await page.locator('input[type=file]').setInputFiles({ name: 'pages.pdf', mimeType: 'application/pdf', buffer: multiPagePdf(3, padding) })
  const pdf = page.locator('[data-shape-type=pdf]')
  const paper = pdf.locator('.board-pdf-paper')
  const toolbar = page.getByRole('toolbar', { name: 'Действия с pages.pdf' })
  await expect(toolbar).toContainText('1 / 3')
  await expect(paper).toHaveAttribute('aria-busy', 'false')
  for (const expected of ['2 / 3', '3 / 3']) {
   await page.getByTitle('Следующая страница').click()
   await expect(toolbar).toContainText(expected)
   await expect(paper).toHaveAttribute('aria-busy', 'false')
   await expect(pdf.getByText('Не удалось')).toHaveCount(0)
  }
  await page.getByTitle('Предыдущая страница').click()
  await expect(toolbar).toContainText('2 / 3')
  await expect(paper).toHaveAttribute('aria-busy', 'false')
  expect(warnings).toEqual([])
 })
}

test('pdf.js decoder, font and colour data are served', async ({ request }) => {
 for (const file of ['wasm/openjpeg.wasm', 'wasm/jbig2.wasm', 'wasm/qcms_bg.wasm', 'standard_fonts/FoxitSerif.pfb', 'cmaps/Adobe-GB1-0.bcmap']) {
  expect((await request.get('/pdfjs/' + file)).status(), file).toBe(200)
 }
})
