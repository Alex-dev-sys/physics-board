import { expect, type Locator, type Page } from '@playwright/test'

/** The materials panel starts closed; open it when a test needs its buttons. */
export async function openMaterials(page: Page) {
 const panel = page.locator('.sidepanel')
 if (await panel.isVisible()) return panel
 await page.locator('.open-panel').click()
 await expect(panel).toBeVisible()
 return panel
}

type Box = { x: number; y: number; width: number; height: number }
export function overlaps(a: Box, b: Box) {
 return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height
}

/** Boxes of the board controls drawn over the canvas. */
export async function overlayBoxes(page: Page): Promise<Box[]> {
 return page.locator('.topbar, .left-tools, .sidepanel, .open-panel, .bottom-left, .bottom-center, .dock').evaluateAll(elements =>
  elements.map(element => element.getBoundingClientRect()).filter(rect => rect.width > 0 && rect.height > 0)
   .map(({ x, y, width, height }) => ({ x, y, width, height })))
}

/** The element is fully inside the window and no board control covers it. */
export async function expectUncovered(page: Page, target: Locator) {
 // A shape's container may be smaller or larger than what it draws; measure the drawing.
 const box = await target.evaluate(element => {
  const parts = Array.from(element.querySelectorAll('path, line, polyline, .tl-rich-text, .tl-text-content, img, canvas'))
   .map(part => part.getBoundingClientRect()).filter(rect => rect.width > 0 || rect.height > 0)
  const rects = parts.length ? parts : [element.getBoundingClientRect()]
  const left = Math.min(...rects.map(r => r.left)), top = Math.min(...rects.map(r => r.top))
  const right = Math.max(...rects.map(r => r.right)), bottom = Math.max(...rects.map(r => r.bottom))
  return { x: left, y: top, width: right - left, height: bottom - top }
 })
 const viewport = page.viewportSize()!
 expect(box, 'inside the window').toBeTruthy()
 expect(box.x >= 0 && box.y >= 0 && box.x + box.width <= viewport.width && box.y + box.height <= viewport.height, 'inside the window').toBe(true)
 for (const overlay of await overlayBoxes(page)) expect(overlaps(box, overlay), `covered by a control at ${JSON.stringify(overlay)}`).toBe(false)
}
