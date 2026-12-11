import { test, expect, type Page } from '@playwright/test'
import { expectUncovered, openMaterials, overlaps } from './board-helpers'

const presets = ['Плоскость', 'Тело', 'Оси X / Y', 'Пружина', 'Резистор', 'Конденсатор', 'Линза', 'Тело на плоскости', 'Маятник', 'Последовательная цепь', 'Линза с лучами', 'Поршень']
const shapeIds = (page: Page) => page.locator('[data-shape-id]').evaluateAll(elements => Array.from(new Set(elements.map(element => element.getAttribute('data-shape-id')!))))

test('physics presets create editable board objects that survive reload', async ({ page }) => {
 const errors: string[] = []
 page.on('pageerror', error => errors.push(error.message))
 await page.goto('/board')
 await expect(page.locator('.tl-canvas')).toBeVisible()
 await openMaterials(page)
 const before = await page.locator('[data-shape-id]').count()
 for (const name of presets) await page.getByRole('button', { name, exact: true }).click()
 const after = await page.locator('[data-shape-id]').count()
 expect(after).toBeGreaterThan(before)
 await page.waitForTimeout(1500) // tldraw persists asynchronously to IndexedDB
 await page.reload()
 await expect(page.locator('.tl-canvas')).toBeVisible()
 await expect.poll(() => page.locator('[data-shape-id]').count()).toBe(after)
 expect(errors).toEqual([])
})

test('the materials panel starts closed and a wide screen remembers the choice', async ({ page }) => {
 await page.setViewportSize({ width: 1366, height: 768 })
 await page.goto('/board')
 await expect(page.locator('.tl-canvas')).toBeVisible()
 await expect(page.locator('.sidepanel')).toHaveCount(0)
 await expect(page.locator('.open-panel')).toBeVisible()
 await openMaterials(page)
 await page.reload()
 await expect(page.locator('.sidepanel')).toBeVisible()
 await page.getByRole('button', { name: 'Закрыть панель' }).click()
 await page.reload()
 await expect(page.locator('.open-panel')).toBeVisible()
 await expect(page.locator('.sidepanel')).toHaveCount(0)
})

test('section examples are editable groups: ungroup, change one element and undo', async ({ page }) => {
 await page.addInitScript(() => localStorage.setItem('physics-board-initialized-v1', '1'))
 await page.goto('/board')
 await expect(page.locator('.tl-canvas')).toBeVisible()
 const panel = await openMaterials(page)
 for (const section of ['Механика', 'Электричество', 'Оптика', 'Термодинамика']) await expect(panel.getByRole('region', { name: section })).toBeVisible()
 const groups = page.locator('[data-shape-type=group]')
 for (const name of ['Тело на плоскости', 'Последовательная цепь', 'Линза с лучами', 'Поршень']) await page.getByRole('button', { name }).click()
 await expect(groups).toHaveCount(4)
 await expect(page.locator('[data-shape-type=text]', { hasText: 'R₁' })).toHaveCount(1)
 // The piston is selected; ungroup it and move its parts.
 await page.locator('.tl-canvas').focus()
 await page.keyboard.press('Control+Shift+g')
 await expect(groups).toHaveCount(3)
 const label = page.locator('[data-shape-type=text]', { hasText: 'газ' })
 const before = (await label.boundingBox())!
 // Drag the ungrouped parts by one of them.
 await page.mouse.move(before.x + before.width / 2, before.y + before.height / 2)
 await page.mouse.down()
 await page.mouse.move(before.x + before.width / 2 + 90, before.y + before.height / 2, { steps: 6 })
 await page.mouse.up()
 await expect.poll(async () => (await label.boundingBox())!.x).toBeGreaterThan(before.x + 5)
 await page.getByTitle('Отменить').click()
 await expect.poll(async () => (await label.boundingBox())!.x).toBeCloseTo(before.x, 0)
 await page.getByTitle('Отменить').click()
 await expect(groups).toHaveCount(4)
})

for (const panelOpen of [false, true]) {
 test(`at 1366×768 the example task fits beside the controls with the panel ${panelOpen ? 'open' : 'closed'}`, async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 768 })
  await page.goto('/board')
  await expect.poll(() => page.locator('[data-shape-id]').count()).toBeGreaterThanOrEqual(10)
  if (panelOpen) await openMaterials(page)
  await page.getByRole('button', { name: 'Вписать' }).click()
  await page.waitForTimeout(400) // the camera animates
  await expectUncovered(page, page.locator('[data-shape-type=text]', { hasText: 'Движение по наклонной плоскости' }))
  await expectUncovered(page, page.locator('[data-shape-type=text]', { hasText: 'ΣF = ma' }))
  for (const shape of await page.locator('[data-shape-type=line], [data-shape-type=geo], [data-shape-type=arrow]').all()) await expectUncovered(page, shape)
 })
}

test('at 1100×700 the last preset is reachable and the bottom buttons stay clear', async ({ page }) => {
 await page.setViewportSize({ width: 1100, height: 700 })
 await page.goto('/board')
 await expect(page.locator('.tl-canvas')).toBeVisible()
 const panel = await openMaterials(page)
 const lens = page.getByRole('button', { name: 'Поршень' })
 await lens.scrollIntoViewIfNeeded()
 const panelBox = (await panel.boundingBox())!
 const lensBox = (await lens.boundingBox())!
 expect(lensBox.y + lensBox.height).toBeLessThanOrEqual(panelBox.y + panelBox.height + 1)
 for (const bottom of await page.locator('.bottom-left, .bottom-center').all()) {
  expect(overlaps(panelBox, (await bottom.boundingBox())!)).toBe(false)
  await expect(bottom.getByRole('button').first()).toBeEnabled()
 }
 const before = await shapeIds(page)
 await lens.click()
 await expect(page.getByText('Объект добавлен на доску')).toBeVisible()
 const added = (await shapeIds(page)).filter(id => !before.includes(id))
 expect(added.length).toBeGreaterThan(0)
 await expectUncovered(page, page.locator(`[data-shape-id="${added[0]}"]`))
})

test('on a phone the canvas is visible, the panel closes after inserting and the object is in view', async ({ page }) => {
 await page.setViewportSize({ width: 390, height: 844 })
 await page.goto('/board')
 await expect(page.locator('.tl-canvas')).toBeVisible()
 await expect(page.locator('.sidepanel')).toHaveCount(0)
 await openMaterials(page)
 // One tap closes it again.
 await page.getByRole('button', { name: 'Закрыть панель' }).click()
 await expect(page.locator('.sidepanel')).toHaveCount(0)
 await openMaterials(page)
 const before = await shapeIds(page)
 await page.getByRole('button', { name: 'Пружина' }).click()
 await expect(page.locator('.sidepanel')).toHaveCount(0)
 const added = (await shapeIds(page)).filter(id => !before.includes(id))
 expect(added.length).toBeGreaterThan(0)
 const shape = page.locator(`[data-shape-id="${added[0]}"]`)
 await expectUncovered(page, shape)
 // The choice is not remembered on a narrow screen.
 await openMaterials(page)
 await page.reload()
 await expect(page.locator('.tl-canvas')).toBeVisible()
 await expect(page.locator('.sidepanel')).toHaveCount(0)
})
