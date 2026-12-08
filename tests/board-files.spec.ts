import { expect, test } from '@playwright/test'
import JSZip from 'jszip'

async function wordDocument(text: string): Promise<Buffer> {
 const zip = new JSZip()
 zip.file('[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
  '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>' +
  '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>')
 zip.file('_rels/.rels', '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
  '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>')
 zip.file('word/document.xml', '<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
  `<w:body><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:body></w:document>`)
 return zip.generateAsync({ type: 'nodebuffer' })
}

test('Word and other files are placed on the board as cards', async ({ page }) => {
 await page.goto('/board')
 await expect(page.locator('.tl-canvas')).toBeVisible()
 const input = page.locator('input[type=file]')

 await input.setInputFiles({
  name: 'Задачи.docx', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  buffer: await wordDocument('Второй закон Ньютона'),
 })
 const word = page.locator('[data-shape-type=pdf]', { hasText: 'Задачи.docx' })
 await expect(word).toContainText('DOCX')
 await expect(word).toContainText('Дважды нажмите, чтобы открыть')

 await page.getByTitle('Открыть документ').click()
 const preview = page.getByRole('dialog', { name: 'Задачи.docx' })
 await expect(preview).toContainText('Второй закон Ньютона')
 await page.keyboard.press('Delete')
 await page.keyboard.press('Escape')
 await expect(preview).toHaveCount(0)
 await expect(word).toHaveCount(1)

 await input.setInputFiles({ name: 'данные.csv', mimeType: 'text/csv', buffer: Buffer.from('t,v\n1,2\n') })
 const csv = page.locator('[data-shape-type=pdf]', { hasText: 'данные.csv' })
 await expect(csv).toContainText('CSV')
 const download = page.waitForEvent('download')
 await page.getByTitle('Скачать файл').click()
 expect((await download).suggestedFilename()).toBe('данные.csv')

 // tldraw saves the local board on a throttle.
 await page.waitForTimeout(1500)
 await page.reload()
 await expect(page.locator('[data-shape-type=pdf]', { hasText: 'Задачи.docx' })).toBeVisible()
 await expect(page.locator('[data-shape-type=pdf]', { hasText: 'данные.csv' })).toContainText('Дважды нажмите, чтобы скачать')
})
