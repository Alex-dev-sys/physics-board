import katex from 'katex'
import { physicsLimits } from '../pdf-schema.mjs'

/** Numbers as Russian text: decimal comma, at most `digits` decimals, no trailing zeros. */
export function formatNumber(value: number, digits = 2): string {
 const rounded = Number(value.toFixed(digits))
 return (Object.is(rounded, -0) ? 0 : rounded).toString().replace('.', ',').replace('-', '−')
}

export type VectorValues = { fx: number; fy: number; magnitude: number; angle: number | null }

/**
 * Physical components of a vector drawn on the board. The y axis points up;
 * the camera zoom has no effect because everything is measured in grid cells.
 * The angle is measured from the x axis, counter-clockwise, and is undefined
 * for a zero vector.
 *
 * `dx` and `dy` are in the shape's own coordinates; `rotation` is the shape's
 * total rotation on the page, its own and that of its groups and frames, in
 * radians, clockwise on screen. The values are those of the vector as drawn
 * on the page.
 */
export function vectorValues(dx: number, dy: number, gridSize: number, perCell: number, rotation = 0): VectorValues {
 const page = rotateVector(dx, dy, rotation)
 const fx = page.x / gridSize * perCell + 0
 // Adding zero turns −0 into 0, so a vector pointing left has an angle of 180°, not −180°.
 const fy = -page.y / gridSize * perCell + 0
 const magnitude = Math.hypot(fx, fy)
 return { fx, fy, magnitude, angle: magnitude < 1e-9 ? null : Math.atan2(fy, fx) * 180 / Math.PI }
}

/**
 * Rotate an offset by an angle in radians, clockwise on screen (y points down),
 * as tldraw rotates shapes. Multiples of a quarter turn give exact results.
 * Use the negative angle to go from page directions back to a shape's own.
 */
export function rotateVector(x: number, y: number, rotation: number): { x: number; y: number } {
 if (!rotation) return { x, y }
 const quarter = rotation / (Math.PI / 2)
 let cos = Math.cos(rotation), sin = Math.sin(rotation)
 if (Math.abs(quarter - Math.round(quarter)) < 1e-9) {
  const turn = ((Math.round(quarter) % 4) + 4) % 4
  cos = [1, 0, -1, 0][turn]
  sin = [0, 1, 0, -1][turn]
 }
 return { x: x * cos - y * sin + 0, y: x * sin + y * cos + 0 }
}

export function vectorCaption(label: string, unit: string, values: VectorValues): string {
 const name = label || 'F'
 const amount = `${formatNumber(values.magnitude)}${unit ? ' ' + unit : ''}`
 return values.angle === null ? `${name} = ${amount}, угол не определён` : `${name} = ${amount}, ${formatNumber(values.angle)}°`
}

export type FormulaRender = { html: string; error: null } | { html: null; error: string }

/**
 * Render LaTeX with KaTeX. Commands that could load resources or produce
 * links (\href, \url, \includegraphics, HTML extensions) stay disabled, and
 * macro expansion and nesting are bounded.
 */
export function renderFormula(latex: string): FormulaRender {
 if (!latex.trim()) return { html: null, error: 'Введите формулу' }
 if (latex.length > physicsLimits.formula) return { html: null, error: `Формула длиннее ${physicsLimits.formula} символов` }
 let depth = 0
 for (const char of latex) {
  if (char === '{') depth++
  else if (char === '}') depth--
  if (depth > 16) return { html: null, error: 'Слишком много вложенных скобок' }
 }
 try {
  const html = katex.renderToString(latex, {
   displayMode: true, output: 'html', throwOnError: true, trust: false, strict: 'ignore', maxSize: 20, maxExpand: 300,
  })
  return { html, error: null }
 } catch (error) {
  const message = error instanceof Error ? error.message.replace(/^KaTeX parse error:\s*/, '') : ''
  return { html: null, error: message ? `Ошибка в формуле: ${message}` : 'Ошибка в формуле' }
 }
}
