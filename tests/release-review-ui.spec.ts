import { expect, test, type Page } from '@playwright/test'
import type { Editor, TLDrawShape, TLShapeId } from 'tldraw'
import type { VectorShape } from '../app/physics/shapes'
import { openMaterials } from './board-helpers'

declare const window: Window & { testEditor: Editor }

test.beforeEach(async ({ page }) => {
 await page.addInitScript(() => localStorage.setItem('physics-board-initialized-v1', '1'))
 await page.goto('/board')
 await expect(page.locator('.tl-canvas')).toBeVisible()
 await page.waitForFunction(() => !!window.testEditor)
})

const draw = async (page: Page, y: number) => {
 await page.getByRole('button', { name: 'Карандаш' }).click()
 await page.mouse.move(400, y)
 await page.mouse.down()
 await page.mouse.move(850, y, { steps: 30 })
 await page.mouse.up()
}
const erase = async (page: Page, y: number) => {
 await page.getByRole('button', { name: 'Ластик' }).click()
 await page.getByRole('dialog', { name: 'Настройки инструмента' }).getByRole('button', { name: 'Часть штриха' }).click()
 await page.mouse.move(620, y - 20)
 await page.mouse.down()
 await page.mouse.move(620, y + 20, { steps: 6 })
 await page.mouse.up()
}

test('a preset inserted while drawing is one group', async ({ page }) => {
 await openMaterials(page)
 await page.getByRole('button', { name: 'Карандаш' }).click()
 await page.getByRole('button', { name: 'Последовательная цепь' }).click()
 await expect.poll(() => page.evaluate(() => window.testEditor.getOnlySelectedShape()?.type)).toBe('group')
})

test('dragging the start of a vector follows the pointer and keeps its end', async ({ page }) => {
 const result = await page.evaluate(() => {
  const editor = window.testEditor
  editor.updateInstanceState({ isGridMode: false })
  const id = 'shape:vector' as TLShapeId
  editor.createShape<VectorShape>({ id, type: 'vector', x: 0, y: 0, props: { dx: 100, dy: 0 } })
  const initial = editor.getShape<VectorShape>(id)!
  const util = editor.getShapeUtil<VectorShape>('vector')
  const handle = util.getHandles!(initial)[0]
  for (const x of [10, 20, 35]) {
   editor.updateShape(util.onHandleDrag!(editor.getShape<VectorShape>(id)!, { handle: { ...handle, x, y: 0 }, isPrecise: false, isCreatingShape: false, initial }) as VectorShape)
  }
  const { x, y, props } = editor.getShape<VectorShape>(id)!
  return { x, y, dx: props.dx, dy: props.dy }
 })
 expect(result.x).toBeCloseTo(35)
 expect(result.dx).toBeCloseTo(65)
 expect(result.y).toBeCloseTo(0)
 expect(result.dy).toBeCloseTo(0)
})

test('pieces of an erased line stay on its layer, and a full page keeps the line whole', async ({ page }) => {
 await draw(page, 500)
 await page.evaluate(() => { window.testEditor.createShape({ id: 'shape:cover' as TLShapeId, type: 'geo', x: 5000, y: 5000 }) })
 await erase(page, 500)
 const types = () => page.evaluate(() => window.testEditor.getCurrentPageShapesSorted().map(shape => shape.type))
 await expect.poll(types).toEqual(['draw', 'draw', 'geo'])
 await page.evaluate(() => { window.testEditor.deleteShapes([...window.testEditor.getCurrentPageShapeIds()]) })
 await draw(page, 600)
 const before = await page.evaluate(() => {
  const editor = window.testEditor
  Object.defineProperty(editor.options, 'maxShapesPerPage', { value: 1, configurable: true })
  return JSON.stringify((editor.getCurrentPageShapes()[0] as TLDrawShape).props.segments)
 })
 await erase(page, 600)
 expect(await page.evaluate(() => JSON.stringify((window.testEditor.getCurrentPageShapes()[0] as TLDrawShape).props.segments))).toBe(before)
})

test('the board says it is saved only when a reload shows the drawing', async ({ page }) => {
 const status = page.locator('.board-status')
 await expect(status).toHaveText('Сохранено на устройстве')
 await draw(page, 500)
 await expect(status).toHaveText('Сохранение…')
 await expect(status).toHaveText('Сохранено на устройстве')
 await page.reload()
 await expect(page.locator('[data-shape-type=draw]')).toHaveCount(1)
})

test('graph ticks with a small step differ, and editing one field keeps the others', async ({ page }) => {
 await page.evaluate(() => {
  window.testEditor.createShape({ id: 'shape:graph' as TLShapeId, type: 'graph', x: 200, y: 200, props: { expression: 'x', xMin: 0, xMax: 0.004, yMin: 0, yMax: 0.004, step: 0.001 } })
  window.dispatchEvent(new CustomEvent('board-physics-edit', { detail: { id: 'shape:graph' } }))
 })
 const graph = page.locator('[data-shape-type=graph]')
 for (const tick of ['0,001', '0,002', '0,003', '0,004']) await expect(graph.getByText(tick, { exact: true })).toHaveCount(2)
 const dialog = page.getByRole('dialog', { name: 'График' })
 await dialog.getByLabel('Подпись оси x (единицы)').fill('t, с')
 // Another participant changes the function while the dialog is open.
 await page.evaluate(() => { window.testEditor.updateShape({ id: 'shape:graph' as TLShapeId, type: 'graph', props: { expression: 'sin(x)' } }) })
 await dialog.getByRole('button', { name: 'Сохранить' }).click()
 expect(await page.evaluate(() => window.testEditor.getShape('shape:graph' as TLShapeId)!.props)).toMatchObject({ expression: 'sin(x)', xLabel: 't, с', step: 0.001 })
})

test('a single picture keeps its proportions in the export', async ({ page }) => {
 await page.evaluate(async () => {
  const editor = window.testEditor
  const canvas = document.createElement('canvas')
  canvas.width = 400; canvas.height = 100
  const context = canvas.getContext('2d')!
  context.fillStyle = '#000'
  context.fillRect(0, 0, 400, 100)
  const src = canvas.toDataURL()
  editor.createAssets([{ id: 'asset:wide' as never, typeName: 'asset', type: 'image', meta: {}, props: { name: 'wide', src, w: 400, h: 100, mimeType: 'image/png', isAnimated: false } }])
  editor.createShape({ type: 'image', x: 100, y: 100, props: { assetId: 'asset:wide' as never, w: 400, h: 100 } })
 })
 await page.getByTitle('Экспорт в PDF').click()
 await expect(page.getByRole('dialog', { name: 'Экспорт в PDF' }).getByRole('status')).toHaveCount(0)
 const ratio = await page.getByRole('img', { name: 'Так будет выглядеть лист PDF' }).evaluate(async (image: HTMLImageElement) => {
  await image.decode()
  const canvas = document.createElement('canvas')
  canvas.width = image.naturalWidth; canvas.height = image.naturalHeight
  const context = canvas.getContext('2d')!
  context.drawImage(image, 0, 0)
  const { data } = context.getImageData(0, 0, canvas.width, canvas.height)
  let left = Infinity, right = 0, top = Infinity, bottom = 0
  for (let i = 0; i < data.length; i += 4) if (data[i] < 60) {
   const x = i / 4 % canvas.width, y = Math.floor(i / 4 / canvas.width)
   left = Math.min(left, x); right = Math.max(right, x); top = Math.min(top, y); bottom = Math.max(bottom, y)
  }
  return (right - left) / (bottom - top)
 })
 expect(ratio).toBeGreaterThan(3.9)
 expect(ratio).toBeLessThan(4.1)
})
