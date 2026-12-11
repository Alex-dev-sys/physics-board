import { readFile } from 'node:fs/promises'
import { expect, test, type Page } from '@playwright/test'
import { docxType, wordDocument } from './docx-fixture'

type Pixels = { dark: number; grid: number; width: number; height: number }

/** Count dark (ink) pixels and light-grey grid pixels in the dialog's sheet preview. */
async function previewPixels(page: Page): Promise<Pixels> {
 const preview = page.getByRole('img', { name: 'Так будет выглядеть лист PDF' })
 await expect(page.getByRole('dialog', { name: 'Экспорт в PDF' }).getByRole('status')).toHaveCount(0)
 return preview.evaluate(async (image: HTMLImageElement) => {
  await image.decode()
  const canvas = document.createElement('canvas')
  canvas.width = image.naturalWidth
  canvas.height = image.naturalHeight
  const context = canvas.getContext('2d')!
  context.drawImage(image, 0, 0)
  const data = context.getImageData(0, 0, canvas.width, canvas.height).data
  let dark = 0, grid = 0
  for (let i = 0; i < data.length; i += 4) {
   const [r, g, b] = [data[i], data[i + 1], data[i + 2]]
   if (r + g + b < 300) dark++
   else if (r > 205 && r < 238 && Math.abs(r - b) < 18 && Math.abs(r - g) < 14) grid++
  }
  return { dark, grid, width: canvas.width, height: canvas.height }
 })
}

/** Every cross-reference entry must point at the start of its object. */
function checkPdf(bytes: Buffer) {
 const text = bytes.toString('latin1')
 expect(text.startsWith('%PDF-1.4')).toBe(true)
 expect(text.trimEnd().endsWith('%%EOF')).toBe(true)
 const start = Number(/startxref\n(\d+)/.exec(text)![1])
 expect(text.startsWith('xref', start)).toBe(true)
 const entries = text.slice(start).split('\n').slice(3).filter(line => / n $/.test(line))
 expect(entries.length).toBeGreaterThanOrEqual(5)
 entries.forEach((line, index) => expect(text.startsWith(`${index + 1} 0 obj`, Number(line.slice(0, 10)))).toBe(true))
 return text
}

test.beforeEach(async ({ page }) => {
 await page.addInitScript(() => localStorage.setItem('physics-board-initialized-v1', '1'))
 await page.goto('/board')
 await expect(page.locator('.tl-canvas')).toBeVisible()
})

test('the PDF export includes the selected Word page with its picture', async ({ page }) => {
 const buffer = await wordDocument({text:'Задача', picture:true, nextPage:'Ответ'})
 await page.locator('input[type=file]').setInputFiles({name:'Урок.docx', mimeType:docxType, buffer})
 await expect(page.locator('.board-pdf canvas')).toBeVisible()
 const exportPage = async () => {
  await page.getByTitle('Экспорт в PDF').click()
  const dialog = page.getByRole('dialog', {name:'Экспорт в PDF'})
  const pixels = await previewPixels(page)
  await expect(dialog.getByRole('alert')).toHaveCount(0)
  await dialog.getByRole('button', {name:'Отмена'}).click()
  return pixels.dark
 }
 const first = await exportPage()
 await page.getByTitle('Следующая страница').click()
 await expect(page.locator('.board-pdf canvas')).toBeVisible()
 const second = await exportPage()
 expect(second).toBeGreaterThan(50)
 expect(first).toBeGreaterThan(second + 2000)
})

test('the PDF sheet shows the task page, formulas and labels, with a chosen orientation and grid', async ({ page, browser }) => {
 const generator = await browser.newPage()
 await generator.setContent('<h1 style="font-size:64px">Условие задачи</h1><p style="font-size:32px">Брусок массой 2 кг</p>')
 const pdf = await generator.pdf({ format: 'A5' })
 await generator.close()
 await page.locator('input[type=file]').setInputFiles({ name: 'Условие.pdf', mimeType: 'application/pdf', buffer: pdf })
 await expect(page.locator('[data-shape-type=pdf] canvas')).toBeVisible()

 // Only the PDF is selected: the embedded page must be drawn, not left blank.
 await page.getByRole('button', { name: 'Экспорт в PDF' }).click()
 const dialog = page.getByRole('dialog', { name: 'Экспорт в PDF' })
 await expect(dialog.getByLabel('Выделенное')).toBeChecked()
 await dialog.getByLabel('Книжный').check()
 const portrait = await previewPixels(page)
 expect(portrait.height).toBeGreaterThan(portrait.width)
 expect(portrait.dark).toBeGreaterThan(2000)
 await dialog.getByLabel('Альбомный').check()
 await expect.poll(async () => { const value = await previewPixels(page); return value.width > value.height }).toBe(true)
 const plain = await previewPixels(page)
 await dialog.getByLabel('Сетка в клетку').check()
 await expect.poll(async () => (await previewPixels(page)).grid).toBeGreaterThan(plain.grid + 5000)
 await dialog.getByRole('button', { name: 'Отмена' }).click()
 await expect(dialog).toHaveCount(0)

 // A formula with Greek letters and a fraction, on its own.
 await page.getByRole('button', { name: 'Физика' }).click()
 await page.getByRole('dialog', { name: 'Физика' }).getByRole('button', { name: /Формула/ }).click()
 const formula = page.getByRole('dialog', { name: 'Новая формула' })
 await formula.getByLabel('Формула в LaTeX').fill('\\alpha = \\frac{\\Delta v}{\\Delta t}')
 await formula.getByRole('button', { name: 'Сохранить' }).click()
 await expect(page.locator('[data-shape-type=formula] .katex')).toBeVisible()
 await page.getByRole('button', { name: 'Экспорт в PDF' }).click()
 await expect(dialog.getByLabel('Выделенное')).toBeChecked()
 expect((await previewPixels(page)).dark).toBeGreaterThan(300)

 // The whole page goes into the downloaded file.
 await dialog.getByLabel('Всю страницу доски').check()
 await dialog.getByLabel('Альбомный').check()
 expect((await previewPixels(page)).dark).toBeGreaterThan(2300)
 const [download] = await Promise.all([page.waitForEvent('download'), dialog.getByRole('button', { name: 'Скачать PDF' }).click()])
 expect(download.suggestedFilename()).toMatch(/\.pdf$/)
 const text = checkPdf(await readFile((await download.path())!))
 expect(text).toContain('/MediaBox [0 0 841.89 595.28]')
 expect(text).toContain('/Filter /DCTDecode')
 // Nothing in the file refers to the network.
 expect(text).not.toMatch(/\/URI|https?:\/\//)
 await expect(dialog).toHaveCount(0)
})

test('a picture that cannot be read is listed and the export can be retried', async ({ page }) => {
 await page.evaluate(() => {
  const editor = (window as unknown as { testEditor: import('tldraw').Editor }).testEditor
  const assetId = 'asset:missing-photo' as import('tldraw').TLAssetId
  editor.createAssets([{ id: assetId, typeName: 'asset', type: 'image', meta: {}, props: { name: 'Фото опыта.png', src: location.origin + '/missing-photo.png', w: 200, h: 120, mimeType: 'image/png', isAnimated: false } }])
  editor.createShape({ type: 'image', x: 0, y: 0, props: { assetId, w: 200, h: 120 } })
  editor.createShape({ type: 'text', x: 0, y: 160, props: { richText: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Сила тяжести' }] }] } } })
  editor.selectNone()
 })
 await page.getByRole('button', { name: 'Экспорт в PDF' }).click()
 const dialog = page.getByRole('dialog', { name: 'Экспорт в PDF' })
 await expect(dialog.getByLabel('Выделенное')).toBeDisabled()
 await expect(dialog.getByRole('alert')).toContainText('Фото опыта.png')
 await expect(dialog.getByRole('button', { name: 'Повторить' })).toBeVisible()
 // The label is still on the sheet.
 expect((await previewPixels(page)).dark).toBeGreaterThan(200)
 await dialog.getByRole('button', { name: 'Повторить' }).click()
 await expect(dialog.getByRole('alert')).toContainText('Фото опыта.png')
})
