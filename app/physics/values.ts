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
 */
export function vectorValues(dx: number, dy: number, gridSize: number, perCell: number): VectorValues {
 const fx = dx / gridSize * perCell
 // Adding zero turns −0 into 0, so a vector pointing left has an angle of 180°, not −180°.
 const fy = -dy / gridSize * perCell + 0
 const magnitude = Math.hypot(fx, fy)
 return { fx, fy, magnitude, angle: magnitude < 1e-9 ? null : Math.atan2(fy, fx) * 180 / Math.PI }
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
