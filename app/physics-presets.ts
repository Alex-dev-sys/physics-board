import { createShapeId, getIndices, toRichText, type Editor, type TLShapeId, type TLShapePartial, type VecLike } from 'tldraw'

export type Preset =
  | 'slope' | 'block' | 'axes' | 'spring' | 'resistor' | 'capacitor' | 'lens'
  | 'incline' | 'pendulum' | 'series-circuit' | 'lens-rays' | 'piston'
export type PresetGroup = { id: string; name: string; items: { id: Preset; symbol: string; name: string }[] }

/** Quick symbols first, then editable examples by section. Every example is a group that can be ungrouped. */
export const presetGroups: PresetGroup[] = [
  { id: 'quick', name: 'Быстрые фигуры', items: [
    { id: 'slope', symbol: '◩', name: 'Плоскость' }, { id: 'block', symbol: '▱', name: 'Тело' }, { id: 'axes', symbol: '↗', name: 'Оси X / Y' },
    { id: 'spring', symbol: '∿', name: 'Пружина' }, { id: 'resistor', symbol: '▭', name: 'Резистор' }, { id: 'capacitor', symbol: '⊣⊢', name: 'Конденсатор' },
    { id: 'lens', symbol: '⬭', name: 'Линза' },
  ] },
  { id: 'mechanics', name: 'Механика', items: [
    { id: 'incline', symbol: '◢', name: 'Тело на плоскости' }, { id: 'pendulum', symbol: '⊥', name: 'Маятник' },
  ] },
  { id: 'electricity', name: 'Электричество', items: [{ id: 'series-circuit', symbol: '⎓', name: 'Последовательная цепь' }] },
  { id: 'optics', name: 'Оптика', items: [{ id: 'lens-rays', symbol: '⟠', name: 'Линза с лучами' }] },
  { id: 'thermodynamics', name: 'Термодинамика', items: [{ id: 'piston', symbol: '⊔', name: 'Поршень' }] },
]
type Point = [number, number]

/** Insert editable tldraw vectors and group each physics symbol as one object. */
export function insertPhysicsPreset(editor: Editor, kind: Preset, center: VecLike = editor.getViewportPageBounds().center) {
  const x = center.x - 110, y = center.y - 70
  const shapes: TLShapePartial[] = []
  const ids: TLShapeId[] = []
  const add = (shape: TLShapePartial) => { shapes.push(shape); ids.push(shape.id!) }
  const line = (points: Point[], dash: 'solid' | 'dashed' = 'solid') => {
    const indices = getIndices(points.length)
    const indexed = Object.fromEntries(points.map(([px, py], i) => {
      const index = indices[i]
      return [index, { id: index, index, x: px, y: py }]
    }))
    add({ id: createShapeId(), type: 'line', x, y, props: { points: indexed, color: 'black', dash, size: 'm' } })
  }
  const box = (px: number, py: number, w: number, h: number, geo: 'rectangle' | 'ellipse' = 'rectangle', rotation = 0, fill: 'none' | 'semi' = 'none') => {
    add({ id: createShapeId(), type: 'geo', x: x + px, y: y + py, rotation, props: { geo, w, h, color: 'black', dash: 'solid', fill } })
  }
  const arrow = (px: number, py: number, dx: number, dy: number) => {
    add({ id: createShapeId(), type: 'arrow', x: x + px, y: y + py, props: { start: { x: 0, y: 0 }, end: { x: dx, y: dy }, color: 'black', dash: 'solid' } })
  }
  const label = (px: number, py: number, text: string) => {
    add({ id: createShapeId(), type: 'text', x: x + px, y: y + py, props: { richText: toRichText(text), color: 'black', size: 's' } })
  }
  switch (kind) {
    case 'slope':
      line([[10, 125], [205, 15], [205, 125], [10, 125]])
      break
    case 'block':
      box(45, 25, 130, 95)
      break
    case 'axes':
      arrow(10, 110, 200, 0)
      arrow(55, 135, 0, -125)
      break
    case 'spring':
      line([[5, 70], [30, 70], [40, 45], [55, 95], [70, 45], [85, 95], [100, 45], [115, 95], [130, 45], [145, 95], [160, 45], [175, 95], [190, 70], [215, 70]])
      break
    case 'resistor':
      line([[5, 70], [55, 70]])
      box(55, 48, 110, 44)
      line([[165, 70], [215, 70]])
      break
    case 'capacitor':
      line([[5, 70], [95, 70]])
      line([[95, 30], [95, 110]])
      line([[125, 30], [125, 110]])
      line([[125, 70], [215, 70]])
      break
    case 'lens':
      box(75, 5, 70, 130, 'ellipse')
      line([[110, 5], [110, 135]])
      break
    case 'incline': {
      // The block lies on the slope: both follow from the same angle.
      const alpha = Math.atan2(110, 195), cos = Math.cos(alpha), sin = Math.sin(alpha)
      line([[10, 125], [205, 15], [205, 125], [10, 125]])
      const contact: Point = [10 + 70 * cos, 125 - 70 * sin], h = 34
      box(contact[0] - h * sin, contact[1] - h * cos, 52, h, 'rectangle', -alpha, 'semi')
      label(30, 98, 'α')
      break
    }
    case 'pendulum':
      line([[50, 10], [170, 10]])
      line([[110, 10], [110, 130]], 'dashed')
      line([[110, 10], [150, 104]])
      box(138, 100, 26, 26, 'ellipse', 0, 'semi')
      label(114, 38, 'α')
      label(138, 46, 'l')
      break
    case 'series-circuit':
      line([[20, 20], [70, 20]])
      box(70, 10, 50, 20)
      line([[120, 20], [200, 20], [200, 50]])
      box(190, 50, 20, 40)
      line([[200, 90], [200, 120], [20, 120], [20, 82]])
      line([[0, 82], [40, 82]])
      line([[10, 70], [30, 70]])
      line([[20, 70], [20, 20]])
      label(82, -16, 'R₁')
      label(216, 58, 'R₂')
      label(44, 62, 'ε')
      break
    case 'lens-rays':
      line([[0, 70], [220, 70]], 'dashed')
      box(104, 5, 12, 130, 'ellipse')
      line([[0, 30], [110, 30], [220, 103]])
      line([[0, 40], [110, 70], [220, 100]])
      label(164, 74, 'F')
      label(46, 74, 'F')
      break
    case 'piston':
      line([[40, 10], [40, 130], [180, 130], [180, 10]])
      box(40, 52, 140, 16, 'rectangle', 0, 'semi')
      line([[110, 52], [110, 0]])
      arrow(130, -6, 0, 40)
      label(138, -2, 'F')
      label(86, 92, 'газ')
      label(190, 80, 'p, V, T')
      break
  }
  editor.markHistoryStoppingPoint('Добавить заготовку')
  editor.createShapes(shapes)
  // tldraw groups shapes only while the select tool is active.
  editor.setCurrentTool('select')
  if (ids.length > 1) {
    editor.groupShapes(ids)
  } else {
    editor.select(...ids)
  }
}
