import { expect, test, type Locator, type Page } from '@playwright/test'
import type { Editor } from 'tldraw'

async function insert(page: Page, name: 'Формула' | 'Вектор' | 'График') {
 await page.getByRole('button', { name: 'Физика' }).click()
 await page.getByRole('dialog', { name: 'Физика' }).getByRole('button', { name: new RegExp(name) }).click()
}

async function center(target: Locator) {
 const box = (await target.boundingBox())!
 return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
}

async function doubleClick(page: Page, target: Locator) {
 const point = await center(target)
 await page.mouse.dblclick(point.x, point.y)
}

/** No text shape exists: a double-click on a physics object must not fall through to tldraw's text tool. */
async function expectNoTextShape(page: Page) {
 expect(await page.locator('[data-shape-type=text]').count()).toBe(0)
}

/**
 * The dialog opened by a double-click owns the keyboard: the field has focus without being clicked,
 * and replacing its content by typing reaches that field and creates no text shape on the board.
 */
async function typeIntoOpenedField(page: Page, field: Locator, text: string) {
 await expect(field).toBeFocused()
 await expectNoTextShape(page)
 await page.keyboard.press('ControlOrMeta+a')
 await page.keyboard.type(text)
 await expect(field).toHaveValue(text)
 await expect(field).toBeFocused()
 await expectNoTextShape(page)
}

const undo = (page: Page) => page.getByTitle('Отменить').click()
const redo = (page: Page) => page.getByTitle('Повторить').click()

test.beforeEach(async ({ page }) => {
 await page.addInitScript(() => localStorage.setItem('physics-board-initialized-v1', '1'))
 await page.goto('/board')
 await expect(page.locator('.tl-canvas')).toBeVisible()
})

test('a formula is typed with buttons, edited, undone and kept after reload', async ({ page }) => {
 const errors: string[] = []
 page.on('pageerror', error => errors.push(error.message))
 await insert(page, 'Формула')
 const dialog = page.getByRole('dialog', { name: 'Новая формула' })
 const source = dialog.getByLabel('Формула в LaTeX')
 await source.fill('T=2')
 await dialog.getByRole('button', { name: 'Буква π' }).click()
 await dialog.getByRole('button', { name: 'Корень' }).click()
 await dialog.getByRole('button', { name: 'Дробь' }).click()
 await page.keyboard.type('l')
 await page.keyboard.press('ArrowRight')
 await page.keyboard.press('ArrowRight')
 await page.keyboard.type('g')
 await expect(source).toHaveValue('T=2\\pi \\sqrt{\\frac{l}{g}}')
 await expect(dialog.locator('.formula-preview .katex')).toBeVisible()
 await dialog.getByRole('button', { name: 'Сохранить' }).click()
 const formula = page.locator('[data-shape-type=formula]')
 await expect(formula).toHaveCount(1)
 await expect(formula.locator('.katex')).toBeVisible()
 await expect(formula).toContainText('l')

 // Fix the variable by double-clicking the formula.
 await doubleClick(page, formula)
 const edit = page.getByRole('dialog', { name: 'Изменить формулу' })
 await typeIntoOpenedField(page, edit.getByLabel('Формула в LaTeX'), 'T=2\\pi\\sqrt{\\frac{L}{g}}')
 await edit.getByRole('button', { name: 'Сохранить' }).click()
 await expect(edit).toBeHidden()
 await expect(formula).toContainText('L')
 await expectNoTextShape(page)
 await undo(page)
 await expect(formula).not.toContainText('L')
 await expect(formula).toHaveCount(1)
 await expectNoTextShape(page)
 await redo(page)
 await expect(formula).toContainText('L')
 await expectNoTextShape(page)
 await undo(page)
 await expect(formula).not.toContainText('L')

 // Move and copy.
 const before = await center(formula)
 await page.mouse.move(before.x, before.y)
 await page.mouse.down()
 await page.mouse.move(before.x + 120, before.y + 60, { steps: 8 })
 await page.mouse.up()
 expect((await center(formula)).x).toBeGreaterThan(before.x + 60)
 await page.keyboard.press('Control+d')
 await expect(formula).toHaveCount(2)
 await undo(page)
 await expect(formula).toHaveCount(1)

 await page.waitForTimeout(1500)
 await page.reload()
 await expect(formula).toHaveCount(1)
 await expect(formula.locator('.katex')).toBeVisible()
 await expect(formula).toContainText('g')
 expect(errors).toEqual([])
})

test('an incorrect formula is kept as a draft', async ({ page }) => {
 await insert(page, 'Формула')
 const dialog = page.getByRole('dialog', { name: 'Новая формула' })
 await dialog.getByLabel('Формула в LaTeX').fill('\\frac{1}{')
 await expect(dialog.locator('.formula-preview')).toContainText('Ошибка в формуле')
 await dialog.getByRole('button', { name: 'Сохранить черновик' }).click()
 const draft = page.locator('[data-shape-type=formula]')
 await expect(draft).toContainText('Черновик')
 await expect(draft).toContainText('\\frac{1}{')
 await page.waitForTimeout(1500)
 await page.reload()
 await expect(draft).toContainText('\\frac{1}{')
})

test('a vector shows its length, angle and projections in grid units', async ({ page }) => {
 await insert(page, 'Вектор')
 const vector = page.locator('[data-shape-type=vector]')
 await expect(vector).toHaveCount(1)
 await expect(vector).toContainText('F = 5 Н, 53,13°')
 await expect(vector).toContainText('Fₓ = 3')
 await expect(vector).toContainText('Fᵧ = 4')
 // Zooming the camera does not change the values.
 await page.getByTitle('Увеличить').click()
 await expect(vector).toContainText('F = 5 Н, 53,13°')

 await doubleClick(page, vector.locator('.board-vector-caption'))
 const dialog = page.getByRole('dialog', { name: 'Вектор' })
 await expect(dialog.getByLabel('Обозначение')).toBeFocused()
 await expectNoTextShape(page)
 await dialog.getByLabel('Проекция на X').fill('0')
 await dialog.getByLabel('Проекция на Y (вверх)').fill('0')
 await expect(dialog.getByRole('status')).toHaveText('F = 0 Н, угол не определён')
 await dialog.getByRole('button', { name: 'Сохранить' }).click()
 await expect(vector).toContainText('угол не определён')
 await undo(page)
 await expect(vector).toContainText('F = 5 Н, 53,13°')
 await expect(vector).toHaveCount(1)
 await expectNoTextShape(page)
 await redo(page)
 await expect(vector).toContainText('угол не определён')
 await undo(page)
 await expect(vector).toContainText('F = 5 Н, 53,13°')

 await doubleClick(page, vector.locator('.board-vector-caption'))
 await typeIntoOpenedField(page, dialog.getByLabel('Обозначение'), 'v')
 await dialog.getByLabel('Единиц на клетку').fill('2')
 await dialog.getByLabel('Единицы').fill('м/с')
 await dialog.getByLabel('Проекция на X').fill('6')
 await dialog.getByLabel('Проекция на Y (вверх)').fill('8')
 await dialog.getByRole('button', { name: 'Сохранить' }).click()
 await expect(vector).toContainText('v = 10 м/с, 53,13°')
 await page.waitForTimeout(1500)
 await page.reload()
 await expect(vector).toContainText('v = 10 м/с, 53,13°')
})

/** A graph and, above it, the default vector, both selected and turned a quarter clockwise; optionally grouped first. */
async function rotateVectorWithGraph(page: Page, group: boolean) {
 await insert(page, 'График')
 await insert(page, 'Вектор')
 const vector = page.locator('[data-shape-type=vector]')
 await expect(vector).toContainText('F = 5 Н, 53,13°')
 await page.evaluate(grouped => {
  const editor = (window as unknown as { testEditor: Editor }).testEditor
  const ids = editor.getCurrentPageShapes().map(s => s.id)
  editor.select(...ids)
  if (grouped) editor.groupShapes(ids)
  editor.rotateShapesBy(editor.getSelectedShapeIds(), Math.PI / 2)
  editor.selectNone()
 }, group)
 return vector
}

async function expectQuarterTurn(vector: Locator) {
 await expect(vector).toContainText('F = 5 Н, −36,87°')
 await expect(vector).toContainText('Fₓ = 4')
 await expect(vector).toContainText('Fᵧ = −3')
 // The caption stays upright on the page.
 const caption = (await vector.locator('.board-vector-caption').boundingBox())!
 expect(caption.width).toBeGreaterThan(caption.height * 3)
}

test('a vector turned with another shape is measured along the page axes and edited there', async ({ page }) => {
 const errors: string[] = []
 page.on('pageerror', error => errors.push(error.message))
 const vector = await rotateVectorWithGraph(page, false)
 await expectQuarterTurn(vector)

 await doubleClick(page, vector.locator('.board-vector-caption'))
 const dialog = page.getByRole('dialog', { name: 'Вектор' })
 await expect(dialog.getByLabel('Проекция на X')).toHaveValue('4')
 await expect(dialog.getByLabel('Проекция на Y (вверх)')).toHaveValue('-3')
 // The values typed are those on the page; the shape stores them in its own turned coordinates.
 await dialog.getByLabel('Проекция на X').fill('0')
 await dialog.getByLabel('Проекция на Y (вверх)').fill('5')
 await expect(dialog.getByRole('status')).toHaveText('F = 5 Н, 90°')
 await dialog.getByRole('button', { name: 'Сохранить' }).click()
 await expect(vector).toContainText('F = 5 Н, 90°')
 await expect(vector).toContainText('Fᵧ = 5')
 await expect(vector).not.toContainText('Fₓ')
 // The arrow on screen points straight up.
 const arrow = (await vector.locator('line[stroke-linecap=round]').boundingBox())!
 expect(arrow.height).toBeGreaterThan(arrow.width * 4)

 await doubleClick(page, vector.locator('.board-vector-caption'))
 await expect(dialog.getByLabel('Проекция на X')).toHaveValue('0')
 await expect(dialog.getByLabel('Проекция на Y (вверх)')).toHaveValue('5')
 await dialog.getByRole('button', { name: 'Отмена' }).click()
 await undo(page)
 await expectQuarterTurn(vector)
 await page.waitForTimeout(1500)
 await page.reload()
 await expectQuarterTurn(vector)
 expect(errors).toEqual([])
})

test('a vector in a turned group is measured along the page axes', async ({ page }) => {
 const vector = await rotateVectorWithGraph(page, true)
 await expectQuarterTurn(vector)
})

test('a graph plots a function, splits it at asymptotes and rejects unknown names', async ({ page }) => {
 await insert(page, 'График')
 const graph = page.locator('[data-shape-type=graph]')
 await expect(graph).toHaveCount(1)
 await expect(graph.locator('.board-graph-curve')).toHaveCount(1)
 await expect(graph).toContainText('y = x^2')

 await doubleClick(page, graph)
 const dialog = page.getByRole('dialog', { name: 'График' })
 await typeIntoOpenedField(page, dialog.getByLabel('y ='), 'alert(1)')
 await expect(dialog.getByRole('alert')).toContainText('Неизвестное имя')
 await dialog.getByRole('button', { name: 'Сохранить' }).click()
 await expect(dialog).toBeVisible()
 await dialog.getByLabel('y =').fill('1/x')
 await dialog.getByLabel('y от').fill('-5')
 await dialog.getByLabel('y до').fill('5')
 await dialog.getByLabel('Подпись оси x (единицы)').fill('t, с')
 await dialog.getByRole('button', { name: 'Сохранить' }).click()
 await expect(graph).toContainText('y = 1/x')
 await expect(graph).toContainText('t, с')
 await expect(graph.locator('.board-graph-curve')).toHaveCount(2)
 await expectNoTextShape(page)
 await undo(page)
 await expect(graph).toContainText('y = x^2')
 await expect(graph).toHaveCount(1)
 await expectNoTextShape(page)
 await redo(page)
 await expect(graph).toContainText('y = 1/x')
 await expectNoTextShape(page)
 await page.waitForTimeout(1500)
 await page.reload()
 await expect(graph.locator('.board-graph-curve')).toHaveCount(2)
})

test('physics objects reach a second browser through a room and old objects stay in place', async ({ page, browser }) => {
 await page.locator('input[type=file]').setInputFiles({ name: 'Условие.pdf', mimeType: 'application/pdf', buffer: await (async () => {
  const generator = await browser.newPage()
  await generator.setContent('<h1>Условие задачи</h1>')
  const pdf = await generator.pdf({ format: 'A5' })
  await generator.close()
  return pdf
 })() })
 await expect(page.locator('[data-shape-type=pdf] canvas')).toBeVisible()
 await insert(page, 'Вектор')
 await insert(page, 'График')
 await insert(page, 'Формула')
 const dialog = page.getByRole('dialog', { name: 'Новая формула' })
 await dialog.getByLabel('Формула в LaTeX').fill('E = mc^2')
 await dialog.getByRole('button', { name: 'Сохранить' }).click()
 await expect(page.locator('[data-shape-type=formula] .katex')).toBeVisible()
 await page.getByRole('button', { name: 'Локальная комната' }).click()
 await expect(page.getByText('Комната на этом компьютере')).toBeVisible()

 const other = await browser.newContext()
 const second = await other.newPage()
 await second.goto(page.url())
 await expect(second.locator('[data-shape-type=formula] .katex')).toBeVisible()
 await expect(second.locator('[data-shape-type=vector]')).toContainText('F = 5 Н, 53,13°')
 await expect(second.locator('[data-shape-type=graph] .board-graph-curve')).toHaveCount(1)
 await expect(second.locator('[data-shape-type=pdf]')).toHaveCount(1)
 // An edit in the second browser reaches the first.
 // Objects inserted one after another overlap at the centre; open the graph by its corner.
 const graphBox = (await second.locator('[data-shape-type=graph]').boundingBox())!
 await second.mouse.dblclick(graphBox.x + 40, graphBox.y + graphBox.height - 40)
 await second.getByRole('dialog', { name: 'График' }).getByLabel('y =').fill('2x')
 await second.getByRole('dialog', { name: 'График' }).getByRole('button', { name: 'Сохранить' }).click()
 await expect(page.locator('[data-shape-type=graph]:visible')).toContainText('y = 2x')
 await other.close()
})
