import { expect, test, type Page } from '@playwright/test'
import type { Editor } from 'tldraw'
import { docxType, wordDocument } from './docx-fixture'

const tracker = 'http://127.0.0.1:5999/tracker.png'

type UploadWindow = Window & { testEditor: Editor; finishUpload: (fail: boolean) => void }
async function holdUpload(page: Page, attachment: { name: string; mimeType: string; buffer: Buffer } = {
 name: 'опыт.csv', mimeType: 'text/csv', buffer: Buffer.from('t,v\n1,2'),
}) {
 await page.goto('/board')
 await expect(page.locator('.tl-canvas')).toBeVisible()
 await page.evaluate(() => {
  const w = window as unknown as UploadWindow
  const editor = w.testEditor
  const upload = editor.uploadAsset.bind(editor)
  editor.uploadAsset = (...args) => new Promise((resolve, reject) => {
   w.finishUpload = fail => fail ? reject(new Error('Simulated upload failure')) : resolve(upload(...args))
  })
 })
 await page.locator('input[type=file]').setInputFiles(attachment)
 await expect(page.getByText('Сохранение файлов…')).toBeVisible()
 await expect(page.getByTitle('Поделиться')).toBeDisabled()
}

async function selectFileCard(page: Page, name = 'опыт.csv') {
 const card = page.locator('[data-shape-type=pdf]', { hasText: name })
 await expect(card).toBeVisible()
 // tldraw receives pointer events on the canvas overlay.
 const box = (await card.boundingBox())!
 await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
}

test('a slow file blocks sharing and navigation until its bytes are saved', async ({ page }) => {
 await holdUpload(page)
 await page.getByRole('link', { name: 'Мои доски' }).click()
 await expect(page.getByText('Сохраняем последние изменения…')).toBeVisible()
 await page.evaluate(() => (window as unknown as UploadWindow).finishUpload(false))
 await expect(page).toHaveURL(/\/$/)
 await page.goBack()
 await selectFileCard(page)
 const download = page.waitForEvent('download')
 await page.getByTitle('Скачать файл').click()
 expect((await download).suggestedFilename()).toBe('опыт.csv')
})

test('a failed file remains visible to the exit check until the card is deleted', async ({ page }) => {
 await holdUpload(page)
 await page.evaluate(() => (window as unknown as UploadWindow).finishUpload(true))
 await expect(page.getByText('Не все файлы загружены')).toBeVisible()
 await expect(page.getByTitle('Поделиться')).toBeDisabled()
 await page.getByRole('link', { name: 'Мои доски' }).click()
 const warning = page.getByRole('alertdialog')
 await expect(warning).toContainText('опыт.csv')
 await warning.getByText('Остаться').click()
 await selectFileCard(page)
 await page.keyboard.press('Delete')
 await expect(page.getByTitle('Поделиться')).toBeEnabled()
 await expect(page.getByText('Сохранено на устройстве')).toBeVisible()
})

async function openPreview(page: Page, name: string) {
 const card = page.locator('[data-shape-type=pdf]', { hasText: name })
 const box = (await card.boundingBox())!
 await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
 await page.getByTitle('Открыть документ').click()
 const dialog = page.getByRole('dialog', { name })
 await expect(dialog.locator('iframe')).toHaveAttribute('data-state', 'ready')
 return { dialog, content: dialog.frameLocator('iframe') }
}

test('a failed DOCX can be reattached in place after reopening the board', async ({ page }) => {
 const doc = { name: 'Упражнения.docx', mimeType: docxType, buffer: await wordDocument('Закон Гука') }
 await holdUpload(page, doc)
 await page.evaluate(() => (window as unknown as UploadWindow).finishUpload(true))
 const card = page.locator('[data-shape-type=pdf]')
 await expect(card).toContainText('Не удалось загрузить файл')
 const id = await card.getAttribute('data-shape-id')
 await page.getByRole('link', { name: 'Мои доски' }).click()
 await page.getByRole('button', { name: 'Выйти без этих файлов' }).click()
 await expect(page).toHaveURL(/\/$/)
 await page.goBack()
 await selectFileCard(page, doc.name)
 const chooser = page.waitForEvent('filechooser')
 await page.getByRole('button', { name: 'Выбрать файл заново' }).click()
 await (await chooser).setFiles(doc)
 await expect(card).toHaveCount(1)
 await expect(card).toHaveAttribute('data-shape-id', id!)
 await expect(card).toContainText('Дважды нажмите, чтобы открыть')
 await expect(page.getByTitle('Поделиться')).toBeEnabled()
 await page.getByTitle('Открыть документ').click()
 const frame = page.getByRole('dialog', { name: doc.name }).frameLocator('iframe')
 await expect(frame.locator('body')).toContainText('Закон Гука')
})

test('Word and other files are placed on the board as cards', async ({ page }) => {
 await page.goto('/board')
 await expect(page.locator('.tl-canvas')).toBeVisible()
 const input = page.locator('input[type=file]')

 await input.setInputFiles({ name: 'Задачи.docx', mimeType: docxType, buffer: await wordDocument('Второй закон Ньютона') })
 const word = page.locator('[data-shape-type=pdf]', { hasText: 'Задачи.docx' })
 await expect(word).toContainText('DOCX')
 await expect(word).toContainText('Дважды нажмите, чтобы открыть')

 const { dialog, content } = await openPreview(page, 'Задачи.docx')
 await expect(content.locator('body')).toContainText('Второй закон Ньютона')
 // Keys pressed in the dialog or inside the document never reach the board.
 await page.keyboard.press('Delete')
 await content.getByText('Второй закон Ньютона').click()
 await page.keyboard.press('Delete')
 await page.keyboard.press('Escape')
 await expect(dialog).toHaveCount(0)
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

test('a Word document is shown in an isolated frame without embedded HTML or external requests', async ({ page }) => {
 const external: string[] = [], blocked: string[] = [], delivered: string[] = []
 const outside = (url: string) => url.startsWith('http://127.0.0.1:5999')
 page.on('request', request => { if (outside(request.url())) external.push(request.url()) })
 page.on('requestfailed', request => { if (outside(request.url())) blocked.push(request.failure()?.errorText ?? '') })
 page.on('requestfinished', request => { if (outside(request.url())) delivered.push(request.url()) })
 await page.goto('/board')
 await expect(page.locator('.tl-canvas')).toBeVisible()
 await page.locator('input[type=file]').setInputFiles({
  name: 'Отчёт.docx', mimeType: docxType,
  buffer: await wordDocument({
   text: 'Контрольный текст',
   table: [['Величина', 'Значение'], ['Масса', '2 кг']],
   picture: true,
   html: `<html><body><p>Скрытая HTML-вставка</p><img src="${tracker}"><script>parent.postMessage("escaped","*")</script></body></html>`,
   externalPicture: tracker,
  }),
 })
 const { dialog, content } = await openPreview(page, 'Отчёт.docx')
 await expect(content.locator('body')).toContainText('Контрольный текст')
 await expect(content.locator('body')).toContainText('Конец документа')
 await expect(content.locator('table td', { hasText: 'Масса' })).toBeVisible()
 await expect(content.locator('table td', { hasText: '2 кг' })).toBeVisible()
 const picture = content.locator('img[src^="blob:"]')
 await expect(picture).toHaveCount(1)
 await expect.poll(() => picture.evaluate((image: HTMLImageElement) => image.complete && image.naturalWidth > 0)).toBe(true)
 await expect(content.locator('body')).not.toContainText('Скрытая HTML-вставка')
 await expect(content.locator('iframe')).toHaveCount(0)

 const frame = dialog.locator('iframe')
 await expect(frame).toHaveAttribute('sandbox', 'allow-scripts')
 // The document itself asks for nothing outside the file.
 expect(external).toEqual([])
 const viewer = page.frames().find(item => item.url().endsWith('/file-viewer'))!
 const isolation = await viewer.evaluate(async address => {
  const blocked = async (action: () => unknown) => { try { await action(); return false } catch { return true } }
  const image = new Image()
  image.src = address + '?probe'
  return {
   origin: window.origin,
   parent: await blocked(() => window.parent.document.title),
   storage: await blocked(() => window.localStorage.length),
   network: await blocked(() => fetch(address)),
   board: await blocked(() => fetch('/board')),
  }
 }, tracker)
 expect(isolation).toEqual({ origin: 'null', parent: true, storage: true, network: true, board: true })
 // Even a script inside the frame cannot reach the network: the policy blocks it.
 await expect.poll(() => blocked).toContain('csp')
 expect(blocked.every(reason => reason === 'csp')).toBe(true)
 expect(delivered).toEqual([])

 // Escape inside the document closes it through the board.
 await content.getByText('Контрольный текст').click()
 await page.keyboard.press('Escape')
 await expect(dialog).toHaveCount(0)
 await expect(page.locator('[data-shape-type=pdf]', { hasText: 'Отчёт.docx' })).toHaveCount(1)
})

test('a damaged Word file shows an explanation and a download button', async ({ page }) => {
 await page.goto('/board')
 await expect(page.locator('.tl-canvas')).toBeVisible()
 await page.locator('input[type=file]').setInputFiles({ name: 'Сломанный.docx', mimeType: docxType, buffer: Buffer.from('not a zip file') })
 await expect(page.locator('[data-shape-type=pdf]', { hasText: 'Сломанный.docx' })).toContainText('Дважды нажмите')
 await page.getByTitle('Открыть документ').click()
 const dialog = page.getByRole('dialog', { name: 'Сломанный.docx' })
 await expect(dialog.getByRole('alert')).toContainText('Не удалось открыть документ')
 const download = page.waitForEvent('download')
 await dialog.getByRole('alert').getByRole('button', { name: 'Скачать файл' }).click()
 expect((await download).suggestedFilename()).toBe('Сломанный.docx')
})

test('a Word file shared by another participant opens in the same isolated viewer', async ({ browser }) => {
 const first = await browser.newContext(), second = await browser.newContext()
 const a = await first.newPage(), b = await second.newPage()
 await a.goto('/board')
 await expect(a.locator('.tl-canvas')).toBeVisible()
 await a.locator('input[type=file]').setInputFiles({ name: 'Общий.docx', mimeType: docxType, buffer: await wordDocument('Текст от преподавателя') })
 await expect(a.locator('[data-shape-type=pdf]', { hasText: 'Общий.docx' })).toContainText('Дважды нажмите, чтобы открыть')
 await a.getByRole('button', { name: 'Локальная комната' }).click()
 await expect(a.getByText('Комната на этом компьютере')).toBeVisible()
 await b.goto(a.url())
 await expect(b.locator('[data-shape-type=pdf]', { hasText: 'Общий.docx' })).toBeVisible()
 const { content } = await openPreview(b, 'Общий.docx')
 await expect(content.locator('body')).toContainText('Текст от преподавателя')
 await first.close()
 await second.close()
})
