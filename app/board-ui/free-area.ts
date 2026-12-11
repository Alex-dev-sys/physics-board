import type { Box, Editor, VecLike } from 'tldraw'

type Rect = { left: number; top: number; right: number; bottom: number }

/** Board controls drawn over the canvas. Hidden ones have no size and are skipped. */
const overlaySelector = '.topbar, .left-tools, .sidepanel, .open-panel, .bottom-left, .bottom-center, .bottom-hint, .dock'
const margin = 12

const area = (r: Rect) => Math.max(0, r.right - r.left) * Math.max(0, r.bottom - r.top)

/**
 * The largest part of the viewport not covered by the header, tool bar,
 * materials panel and bottom buttons, in client coordinates. Each control cuts
 * away the side of the remaining area that keeps the most room.
 */
export function freeScreenArea(editor: Editor): Rect {
 const viewport = editor.getViewportScreenBounds()
 let free: Rect = { left: viewport.x, top: viewport.y, right: viewport.x + viewport.w, bottom: viewport.y + viewport.h }
 const root = editor.getContainer().closest('.workspace') ?? document
 const overlays = Array.from(root.querySelectorAll<HTMLElement>(overlaySelector))
  .map(element => element.getBoundingClientRect())
  .filter(rect => rect.width > 0 && rect.height > 0)
  .map(rect => ({ left: rect.left - margin, top: rect.top - margin, right: rect.right + margin, bottom: rect.bottom + margin }))
  .sort((a, b) => area(b) - area(a))
 for (const box of overlays) {
  if (box.right <= free.left || box.left >= free.right || box.bottom <= free.top || box.top >= free.bottom) continue
  const options: Rect[] = [
   { ...free, left: Math.max(free.left, box.right) },
   { ...free, right: Math.min(free.right, box.left) },
   { ...free, top: Math.max(free.top, box.bottom) },
   { ...free, bottom: Math.min(free.bottom, box.top) },
  ]
  const best = options.reduce((a, b) => area(b) > area(a) ? b : a)
  // A control that cannot be avoided (a very small window) leaves the area as it is.
  if (area(best) > 0) free = best
 }
 return free
}

/** The centre of the free area as a point on the page, for inserting objects. */
export function freeAreaCenter(editor: Editor): VecLike {
 const free = freeScreenArea(editor)
 return editor.screenToPage({ x: (free.left + free.right) / 2, y: (free.top + free.bottom) / 2 })
}

/** Move the camera so the given page bounds (by default every object) fit in the free area. */
export function fitToFreeArea(editor: Editor, { bounds, animate = true, padding = 24 }: { bounds?: Box; animate?: boolean; padding?: number } = {}) {
 const target = bounds ?? editor.getCurrentPageBounds()
 if (!target) return
 const free = freeScreenArea(editor)
 const viewport = editor.getViewportScreenBounds()
 const width = Math.max(1, free.right - free.left - padding * 2)
 const height = Math.max(1, free.bottom - free.top - padding * 2)
 const { zoomSteps } = editor.getCameraOptions()
 const zoom = Math.max(zoomSteps[0], Math.min(2, width / Math.max(1, target.w), height / Math.max(1, target.h)))
 const centerX = (free.left + free.right) / 2 - viewport.x
 const centerY = (free.top + free.bottom) / 2 - viewport.y
 editor.setCamera({ x: centerX / zoom - target.center.x, y: centerY / zoom - target.center.y, z: zoom }, animate ? { animation: { duration: 220 } } : undefined)
}
