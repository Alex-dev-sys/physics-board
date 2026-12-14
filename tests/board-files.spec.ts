import { expect, test, type Page } from '@playwright/test'
import type { Editor } from 'tldraw'
import { docxType, mixedWordPages, wordDocument } from './docx-fixture'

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

test('a reload during upload leaves a recoverable card, not a false save', async ({ page }) => {
 await holdUpload(page)
 await page.waitForTimeout(1800)
 await page.reload()
 await selectFileCard(page)
 await expect(page.locator('.board-status')).toHaveText('Не все файлы загружены')
 await expect(page.getByTitle('Поделиться')).toBeDisabled()
 const picker = page.waitForEvent('filechooser')
 await page.getByRole('button', { name: 'Выбрать файл заново' }).click()
 await (await picker).setFiles({ name: 'опыт.csv', mimeType: 'text/csv', buffer: Buffer.from('t,v\n1,2') })
 await expect(page.locator('.board-status')).toHaveText('Сохранено на устройстве')
 await expect(page.getByTitle('Поделиться')).toBeEnabled()
 await expect(page.getByTitle('Скачать файл')).toBeEnabled()
})

test('a failed PDF can be reattached and rendered without replacing its shape', async ({ page }) => {
 await page.setContent('<p>PDF recovery</p>')
 const file = { name: 'test.pdf', mimeType: 'application/pdf', buffer: await page.pdf() }
 await holdUpload(page, file)
 await page.evaluate(() => (window as unknown as UploadWindow).finishUpload(true))
 const card = page.locator('[data-shape-type=pdf]')
 await expect(card).toContainText('Не удалось загрузить файл')
 const id = await card.getAttribute('data-shape-id')
 await page.getByRole('link', { name: 'Мои доски' }).click()
 await page.getByRole('button', { name: 'Выйти без этих файлов' }).click()
 await expect(page).toHaveURL(/\/$/)
 await page.goBack()
 await selectFileCard(page, file.name)
 const picker = page.waitForEvent('filechooser')
 await page.getByRole('button', { name: 'Выбрать файл заново' }).click()
 await (await picker).setFiles(file)
 await expect(card.locator('canvas')).toBeVisible()
 await expect(card).toHaveAttribute('data-shape-id', id!)
 await expect(page.getByTitle('Поделиться')).toBeEnabled()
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
 const card = page.locator('.board-pdf[aria-label="' + name + '"] canvas')
 await expect(card).toBeVisible()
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
 await expect(card.locator('canvas')).toBeVisible()
 await expect(page.getByTitle('Поделиться')).toBeEnabled()
 await page.getByTitle('Открыть документ').click()
 const frame = page.getByRole('dialog', { name: doc.name }).frameLocator('iframe')
 await expect(frame.locator('body')).toContainText('Закон Гука')
})

test('Word opens as a page on the board and other files stay cards', async ({ page }) => {
 await page.goto('/board')
 await expect(page.locator('.tl-canvas')).toBeVisible()
 const input = page.locator('input[type=file]')

 await input.setInputFiles({ name: 'Задачи.docx', mimeType: docxType, buffer: await wordDocument('Второй закон Ньютона') })
 const word = page.locator('.board-pdf[aria-label="Задачи.docx"] canvas')
 await expect(word).toBeVisible()
 await expect(page.getByRole('dialog')).toHaveCount(0)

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
 await expect(word).toBeVisible()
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
 await expect(page.locator('.board-pdf[aria-label="Отчёт.docx"] canvas')).toBeVisible()
})

test('a damaged Word file shows an explanation and a download button', async ({ page }) => {
 await page.goto('/board')
 await expect(page.locator('.tl-canvas')).toBeVisible()
 await page.locator('input[type=file]').setInputFiles({ name: 'Сломанный.docx', mimeType: docxType, buffer: Buffer.from('not a zip file') })
 await expect(page.locator('[data-shape-type=pdf]', { hasText: 'Сломанный.docx' })).toContainText('Не удалось открыть Word')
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
 await a.locator('input[type=file]').setInputFiles({ name: 'Общий.docx', mimeType: docxType, buffer: await wordDocument({text:'Текст от преподавателя',nextPage:'Второй лист'}) })
 await expect(a.locator('.board-pdf[aria-label="Общий.docx"] canvas')).toBeVisible()
 await a.getByTitle('Следующая страница').click()
 await expect(a.locator('.board-pdf canvas')).toHaveAttribute('aria-label', 'Общий.docx, страница 2')
 await a.getByRole('button', { name: 'Локальная комната' }).click()
 await expect(a.getByText('Комната на этом компьютере')).toBeVisible()
 await b.goto(a.url())
 await expect(b.locator('.board-pdf[aria-label="Общий.docx"] canvas')).toBeVisible()
 await expect(b.locator('.board-pdf canvas')).toHaveAttribute('aria-label', 'Общий.docx, страница 2')
 const { content } = await openPreview(b, 'Общий.docx')
 await expect(content.locator('body')).toContainText('Текст от преподавателя')
 await b.getByTitle('Закрыть', {exact:true}).click()
 await b.getByTitle('Предыдущая страница').click()
 await expect(a.locator('.board-pdf:visible canvas')).toHaveAttribute('aria-label', 'Общий.docx, страница 1')
 await first.close()
 await second.close()
})

test('Word pages render text and images and support paging, cropping, cards and original download', async ({page}) => {
 await page.addInitScript(() => { if (window === top) localStorage.setItem('physics-board-initialized-v1', '1') })
 await page.goto('/board')
 await expect(page.locator('.tl-canvas')).toBeVisible()
 const buffer = await wordDocument({ text: 'Измерения', picture: true, table: [['Масса', '2 кг']], nextPage: 'Ускорение' })
 await page.locator('input[type=file]').setInputFiles({ name: 'Опыт.docx', mimeType: docxType, buffer })
 const toolbar = page.getByRole('toolbar', { name: 'Действия с Опыт.docx' })
 const canvas = page.locator('.board-pdf canvas')
 const ink = () => canvas.evaluate((el:HTMLCanvasElement) => {
  const pixels = el.getContext('2d')!.getImageData(0,0,el.width,el.height).data
  let dark = 0, red = 0
  for(let i=0; i<pixels.length; i+=4) {
   if (pixels[i+3] && pixels[i]<100) dark++
   if (pixels[i]>200 && pixels[i+1]<50) red++
  }
  return {dark,red}
 })
 await expect(canvas).toBeVisible()
 await expect(toolbar).toContainText('1 / 2')
 expect((await ink()).red).toBeGreaterThan(500)
 expect((await ink()).dark).toBeGreaterThan(300)
 await toolbar.getByTitle('Следующая страница').click()
 await expect(canvas).toBeVisible()
 await expect(toolbar).toContainText('2 / 2')
 expect((await ink()).red).toBe(0)
 expect((await ink()).dark).toBeGreaterThan(100)
 await toolbar.getByTitle('Показать карточку Word').click()
 await expect(page.locator('.board-pdf-card')).toContainText('DOCX')
 await expect(canvas).toBeHidden()
 await toolbar.getByTitle('Показать страницу Word').click()
 await expect(canvas).toBeVisible()
 const download = page.waitForEvent('download')
 await toolbar.getByTitle('Скачать Word').click()
 expect((await download).suggestedFilename()).toBe('Опыт.docx')
 await toolbar.getByTitle('Вырезать фрагмент').click()
 const box = (await canvas.boundingBox())!
 await page.mouse.move(box.x+20,box.y+40)
 await page.mouse.down()
 await page.mouse.move(box.x+box.width*0.8,box.y+200,{steps:5})
 await page.mouse.up()
 await page.getByRole('button', {name:'На доску',exact:true}).click()
 await expect(page.locator('img.tl-image')).toHaveCount(1)
})

test('Word keeps standalone layout breaks and merges duplicates without losing text', async ({page}) => {
 await page.goto('/board')
 await expect(page.locator('.tl-canvas')).toBeVisible()
 await page.locator('input[type=file]').setInputFiles({ name: 'Главы.docx', mimeType: docxType, buffer: await mixedWordPages() })
 const toolbar = page.getByRole('toolbar', { name: 'Действия с Главы.docx' })
 const canvas = page.locator('.board-pdf canvas')
 for (let i = 1; i <= 5; i++) {
  if (i > 1) await toolbar.getByTitle('Следующая страница').click()
  await expect(toolbar).toContainText(i + ' / 5')
  await expect(canvas).toHaveAttribute('aria-label', 'Главы.docx, страница ' + i)
  await expect(canvas).toBeVisible()
 }
 const blue = await canvas.evaluate((el: HTMLCanvasElement) => {
  const pixels = el.getContext('2d')!.getImageData(0, 0, el.width, el.height).data
  let count = 0
  for (let i = 0; i < pixels.length; i += 4) if (pixels[i + 2] - pixels[i] > 90) count++
  return count
 })
 expect(blue).toBeGreaterThan(1000)
 const { content } = await openPreview(page, 'Главы.docx')
 const sheets = content.locator('section.docx')
 await expect(sheets).toHaveCount(5)
 await expect(sheets.locator('header')).toHaveText(['1', '2', '3', '4', '5'])
 await expect(sheets.locator('article')).toHaveText(['Первый лист', 'Второй лист', 'Третий лист', 'Четвёртый лист', /Пятый лист/])
 await expect(sheets.last().locator('.word-leader')).toHaveCount(1)
 await expect(sheets.last().locator('svg text')).toContainText(['75%', '25%'])
})

test('long Word text without hard page breaks flows onto multiple pages', async ({page}) => {
 await page.goto('/board')
 await expect(page.locator('.tl-canvas')).toBeVisible()
 const buffer = await wordDocument({ text: 'Условия', paragraphs: Array.from({length:130}, (_, i) => 'Задача ' + (i+1)) })
 await page.locator('input[type=file]').setInputFiles({ name:'Сборник.docx', mimeType: docxType, buffer })
 const toolbar = page.getByRole('toolbar', {name: 'Действия с Сборник.docx'})
 await expect(toolbar.getByTitle('Следующая страница')).toBeEnabled()
 await toolbar.getByTitle('Следующая страница').click()
 await expect(page.locator('.board-pdf canvas')).toBeVisible()
 await expect(toolbar).toContainText('2 / ')
 await page.getByRole('link', {name:'Мои доски'}).click()
 await expect(page).toHaveURL(/\/$/)
 await page.goBack()
 await expect(page.locator('.board-pdf canvas')).toHaveAttribute('aria-label', 'Сборник.docx, страница 2')
 await expect(page.locator('.board-pdf canvas')).toBeVisible()
})

test('a legacy compact Word card expands to a resizable page on double click', async ({page}) => {
 await page.goto('/board')
 await expect(page.locator('.tl-canvas')).toBeVisible()
 const buffer = await wordDocument('Сохранённая карточка')
 await page.locator('input[type=file]').setInputFiles({ name:'Урок.docx', mimeType: docxType, buffer })
 const canvas = page.locator('.board-pdf canvas')
 await expect(canvas).toBeVisible()
 await page.evaluate(() => {
  const editor = (window as unknown as UploadWindow).testEditor
  editor.updateShape({ id:editor.getOnlySelectedShapeId()!, type:'pdf', props:{compact:true,h:66} })
 })
 const card = page.locator('.board-pdf-card')
 await expect(card).toBeVisible()
 const rect = (await card.boundingBox())!
 await page.mouse.dblclick(rect.x+rect.width/2, rect.y+rect.height/2)
 await expect(canvas).toBeVisible()
 const box = (await canvas.boundingBox())!
 expect(box.height).toBeGreaterThan(box.width)
 const handle = (await page.getByTestId('selection.resize.bottom-right').boundingBox())!
 await page.mouse.move(handle.x + handle.width/2, handle.y + handle.height/2)
 await page.mouse.down()
 await page.mouse.move(handle.x + 52, handle.y + 72, {steps:6})
 await page.mouse.up()
 await expect.poll(async () => (await canvas.boundingBox())!.width).toBeGreaterThan(box.width+20)
 await expect(page.getByRole('dialog')).toHaveCount(0)
})
