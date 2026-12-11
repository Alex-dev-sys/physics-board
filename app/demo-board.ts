import { createShapeId, getIndices, toRichText, type TLShapePartial } from 'tldraw'

type Point = { x: number; y: number }

function linePoints(points: Point[]) {
 const indices = getIndices(points.length)
 return Object.fromEntries(points.map((point, i) => [indices[i], { id: indices[i], index: indices[i], ...point }]))
}

/**
 * The example task: a block on an inclined plane. The plane, the block, the
 * normal force and the angle mark are all derived from one angle, so the
 * block lies on the surface and N is perpendicular to it.
 */
export function demoBoardShapes(angleDegrees = 30): TLShapePartial[] {
 const alpha = angleDegrees * Math.PI / 180
 const cos = Math.cos(alpha), sin = Math.sin(alpha)
 // The angle vertex at the bottom left; the slope rises to the right.
 const base = { x: 160, y: 560 }, length = 380, rise = length * Math.tan(alpha)
 // Unit vectors along the surface (up the slope) and away from it, with y pointing down.
 const along = { x: cos, y: -sin }, normal = { x: -sin, y: -cos }
 const at = (p: Point, v: Point, k: number) => ({ x: p.x + v.x * k, y: p.y + v.y * k })

 // The block's bottom-left corner lies on the slope; tldraw rotates a box around its top-left corner.
 const block = { w: 96, h: 64 }
 const contact = at(base, along, 150)
 const origin = { x: contact.x - block.h * sin, y: contact.y - block.h * cos }
 const center = at(at(contact, along, block.w / 2), normal, block.h / 2)
 const weight = 130
 const normalForce = weight * cos
 const normalTip = at(center, normal, normalForce)
 const arc = Array.from({ length: 7 }, (_, i) => {
  const phi = alpha * i / 6
  return { x: 58 * Math.cos(phi), y: -58 * Math.sin(phi) }
 })

 return [
  { id: createShapeId(), type: 'text', x: 150, y: 150, props: { richText: toRichText('Движение по наклонной плоскости'), size: 'l', color: 'black' } },
  { id: createShapeId(), type: 'text', x: 152, y: 210, props: { richText: toRichText('Разложим силы, действующие на тело'), size: 'm', color: 'grey' } },
  { id: createShapeId(), type: 'line', x: base.x, y: base.y, props: { points: linePoints([{ x: 0, y: 0 }, { x: length, y: -rise }, { x: length, y: 0 }, { x: 0, y: 0 }]), color: 'grey', dash: 'solid', size: 'm' } },
  { id: createShapeId(), type: 'geo', x: origin.x, y: origin.y, rotation: -alpha, props: { geo: 'rectangle', w: block.w, h: block.h, color: 'blue', dash: 'solid', fill: 'semi' } },
  { id: createShapeId(), type: 'arrow', x: center.x, y: center.y, props: { start: { x: 0, y: 0 }, end: { x: 0, y: weight }, color: 'red', size: 'm', dash: 'solid' } },
  { id: createShapeId(), type: 'arrow', x: center.x, y: center.y, props: { start: { x: 0, y: 0 }, end: { x: normalTip.x - center.x, y: normalTip.y - center.y }, color: 'green', size: 'm', dash: 'solid' } },
  { id: createShapeId(), type: 'line', x: base.x, y: base.y, props: { points: linePoints(arc), color: 'yellow', dash: 'solid', size: 's' } },
  // Labels sit beside the arrow tips and inside the angle, clear of the lines.
  { id: createShapeId(), type: 'text', x: center.x + 14, y: center.y + weight - 34, props: { richText: toRichText('mg'), color: 'red', size: 'm' } },
  { id: createShapeId(), type: 'text', x: normalTip.x - 44, y: normalTip.y - 30, props: { richText: toRichText('N'), color: 'green', size: 'm' } },
  { id: createShapeId(), type: 'text', x: base.x + 66, y: base.y - 36, props: { richText: toRichText('α'), color: 'yellow', size: 'm' } },
  { id: createShapeId(), type: 'text', x: base.x + length + 90, y: base.y - rise - 10, props: { richText: toRichText('ΣF = ma\n\nN = mg cos α\n\nFₓ = mg sin α'), color: 'black', size: 'l' } },
 ]
}
