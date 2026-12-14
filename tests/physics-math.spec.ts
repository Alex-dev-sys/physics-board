import { expect, test } from '@playwright/test'
import { createShapeId, PageRecordType, type IndexKey } from 'tldraw'
import { evaluate, ExpressionError, parseExpression, sampleExpression } from '../app/physics/expression'
import { formatNumber, renderFormula, rotateVector, vectorCaption, vectorValues } from '../app/physics/values'
import { createBoardSchema } from '../app/pdf-schema.mjs'

test('a vector 3 cells right and 4 up at 1 N per cell is 5 N at about 53.13°', () => {
 const grid = 10
 const values = vectorValues(3 * grid, -4 * grid, grid, 1)
 expect(values.fx).toBeCloseTo(3)
 expect(values.fy).toBeCloseTo(4)
 expect(values.magnitude).toBeCloseTo(5)
 expect(values.angle).toBeCloseTo(53.13, 2)
 expect(vectorCaption('F', 'Н', values)).toBe('F = 5 Н, 53,13°')
 // The physical value depends on cells, not on how far the camera is zoomed.
 expect(vectorValues(60, -80, 20, 1).magnitude).toBeCloseTo(5)
 expect(vectorValues(30, -40, 10, 2).magnitude).toBeCloseTo(10)
 // Pointing down and to the left.
 expect(vectorValues(-30, 0, 10, 1).angle).toBeCloseTo(180)
 expect(vectorValues(0, 40, 10, 1).angle).toBeCloseTo(-90)
})

test('a vector turned a quarter clockwise on the page is measured along the page axes', () => {
 const values = vectorValues(30, -40, 10, 1, Math.PI / 2)
 expect(values.fx).toBe(4)
 expect(values.fy).toBe(-3)
 expect(values.magnitude).toBeCloseTo(5)
 expect(values.angle).toBeCloseTo(-36.87, 2)
 expect(vectorCaption('F', 'Н', values)).toBe('F = 5 Н, −36,87°')
 // Going back with the opposite angle restores the vector's own offset.
 expect(rotateVector(40, 30, -Math.PI / 2)).toEqual({ x: 30, y: -40 })
 // Own rotation and that of a group add up.
 const turned = vectorValues(30, -40, 10, 1, Math.PI / 4 + Math.PI / 4)
 expect(turned.fx).toBeCloseTo(4)
 expect(turned.fy).toBeCloseTo(-3)
 const any = rotateVector(12, -7, 0.3), back = rotateVector(any.x, any.y, -0.3)
 expect(back.x).toBeCloseTo(12, 9)
 expect(back.y).toBeCloseTo(-7, 9)
})

test('the angle of a zero vector is undefined', () => {
 const values = vectorValues(0, 0, 10, 1)
 expect(values.magnitude).toBe(0)
 expect(values.angle).toBeNull()
 expect(vectorCaption('v', 'м/с', values)).toBe('v = 0 м/с, угол не определён')
 expect(formatNumber(-0.0001)).toBe('0')
})

test('the point (2, 4) lies on the curve of x^2', () => {
 const square = parseExpression('x^2')
 expect(evaluate(square, 2)).toBe(4)
 const [curve] = sampleExpression(square, { xMin: -5, xMax: 5, yMin: -2, yMax: 10 }, 600)
 const after = curve.findIndex(point => point.x >= 2)
 const a = curve[after - 1], b = curve[after]
 const y = a.y + (b.y - a.y) * (2 - a.x) / (b.x - a.x)
 expect(y).toBeCloseTo(4, 2)
})

test('the branches of 1/x are not joined across zero', () => {
 const inverse = parseExpression('1/x')
 for (const points of [600, 601, 97]) {
  const segments = sampleExpression(inverse, { xMin: -5, xMax: 5, yMin: -5, yMax: 5 }, points)
  expect(segments.length).toBeGreaterThanOrEqual(2)
  for (const segment of segments) {
   const left = segment.some(point => point.x < 0), right = segment.some(point => point.x > 0)
   expect(left && right).toBe(false)
  }
 }
 // tan has many asymptotes in this range.
 expect(sampleExpression(parseExpression('tan(x)'), { xMin: -5, xMax: 5, yMin: -5, yMax: 5 }, 800).length).toBeGreaterThanOrEqual(4)
 // An undefined part leaves a gap: sqrt is not defined for negative x.
 const root = sampleExpression(parseExpression('sqrt(x)'), { xMin: -4, xMax: 4, yMin: -1, yMax: 3 }, 80)
 expect(root.every(segment => segment.every(point => point.x >= 0))).toBe(true)
})

test('checks between samples split a pole the samples miss and keep a steep line whole', () => {
 const range = { xMin: -4, xMax: 5, yMin: -1, yMax: 1 }
 // 0.001/x: the samples next to zero give about −0.1 and 0.2, a small change, yet the branches must not be joined.
 const pole = sampleExpression(parseExpression('0.001/x'), range, 636)
 expect(pole.length).toBe(2)
 for (const segment of pole) {
  const left = segment.some(point => point.x < 0), right = segment.some(point => point.x > 0)
  expect(left && right).toBe(false)
 }
 // 1000x jumps from one sign to the other across the plot between samples, but is continuous.
 const steep = sampleExpression(parseExpression('1000*x'), range, 636)
 expect(steep.length).toBe(1)
 expect(steep[0].length).toBe(637)
 expect(steep[0][0].x).toBe(-4)
 expect(steep[0][636].x).toBe(5)
})

test('expressions follow the usual precedence and allowed names only', () => {
 const at = (source: string, x: number) => evaluate(parseExpression(source), x)
 expect(at('-x^2', 3)).toBe(-9)
 expect(at('2x', 3)).toBe(6)
 expect(at('3(x+1)', 1)).toBe(6)
 expect(at('2^3^2', 0)).toBe(512)
 expect(at('sin(x)^2 + cos(x)^2', 0.7)).toBeCloseTo(1)
 expect(at('sin x^2', 2)).toBeCloseTo(Math.sin(4))
 expect(at('0,5x', 4)).toBe(2)
 expect(at('2 pi', 0)).toBeCloseTo(2 * Math.PI)
 expect(at('ln(e)', 0)).toBeCloseTo(1)
 for (const source of ['alert(1)', 'x.constructor', 'constructor', 'x; 1', 'Math.max(x)', '(x', 'x)', '', '[x]', 'process']) {
  expect(() => parseExpression(source), source).toThrow(ExpressionError)
 }
 expect(() => parseExpression('x+'.repeat(100))).toThrow(ExpressionError)
 expect(() => parseExpression('('.repeat(40) + 'x' + ')'.repeat(40))).toThrow(ExpressionError)
})

test('formulas render without links or external resources and invalid input is reported', () => {
 const period = renderFormula('T=2\\pi\\sqrt{\\frac{l}{g}}')
 expect(period.error).toBeNull()
 expect(period.html).toContain('katex')
 for (const source of ['\\href{https://example.org}{x}', '\\url{https://example.org}', '\\includegraphics{https://example.org/a.png}', '\\htmlClass{x}{y}']) {
  const result = renderFormula(source)
  expect(result.html ?? '').not.toMatch(/href=|src=|https:/)
 }
 expect(renderFormula('\\frac{1}{').error).toMatch(/Ошибка в формуле/)
 expect(renderFormula('x'.repeat(500)).error).toMatch(/длиннее/)
 expect(renderFormula('{'.repeat(30) + 'x' + '}'.repeat(30)).error).toMatch(/вложенных/)
})

test('the shared schema validates physics objects and rejects oversized input', () => {
 const schema = createBoardSchema()
 const page = PageRecordType.createId('page')
 const shape = (type: string, props: Record<string, unknown>) => ({
  id: createShapeId(), typeName: 'shape', type, x: 0, y: 0, rotation: 0, index: 'a1' as IndexKey, parentId: page,
  isLocked: false, opacity: 1, meta: {}, props,
 })
 const formula = shape('formula', { latex: 'E = mc^2', color: 'black', w: 120, h: 40, scale: 1 })
 const vector = shape('vector', { dx: 30, dy: -40, label: 'F', unit: 'Н', perCell: 1, projections: true, color: 'red' })
 const graph = shape('graph', { w: 300, h: 200, expression: 'x^2', xMin: -5, xMax: 5, yMin: 0, yMax: 25, step: 1, xLabel: 'x', yLabel: 'y', color: 'blue' })
 for (const record of [formula, vector, graph]) expect(() => schema.types.shape.validate(record)).not.toThrow()
 expect(() => schema.types.shape.validate({ ...formula, props: { ...formula.props, latex: 'x'.repeat(401) } })).toThrow()
 expect(() => schema.types.shape.validate({ ...graph, props: { ...graph.props, expression: 'x'.repeat(161) } })).toThrow()
 expect(() => schema.types.shape.validate({ ...vector, props: { ...vector.props, dx: Number.NaN } })).toThrow()
 expect(() => schema.types.shape.validate({ ...vector, props: { ...vector.props, perCell: 0 } })).toThrow()
})

test('a board with objects from a newer version is reported as such, not as damage', async () => {
 const Y = await import('yjs')
 const { NewerBoardVersionError, validateCloudDocument } = await import('../app/cloud/store-binding')
 const doc = new Y.Doc()
 const base = doc.getMap('tl_base')
 const page = PageRecordType.create({ id: PageRecordType.createId('page'), name: 'Page 1', index: 'a1' as IndexKey })
 base.set('document:document', { id: 'document:document', typeName: 'document', gridSize: 10, name: '', meta: {} })
 base.set(page.id, page)
 const id = createShapeId()
 base.set(id, { id, typeName: 'shape', type: 'circuit-simulator', x: 0, y: 0, rotation: 0, index: 'a1', parentId: page.id, isLocked: false, opacity: 1, meta: {}, props: {} })
 expect(() => validateCloudDocument(doc)).toThrow(NewerBoardVersionError)
 base.delete(id)
 expect(() => validateCloudDocument(doc)).not.toThrow()
 doc.destroy()
})
