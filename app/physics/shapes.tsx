'use client'
import 'katex/dist/katex.min.css'
import { useMemo } from 'react'
import {
 BaseBoxShapeUtil, Circle2d, Edge2d, getColorValue, Group2d, HTMLContainer, Mat, Polygon2d, Rectangle2d, resizeScaled, ShapeUtil, SVGContainer,
 getDefaultColorTheme, useDefaultColorTheme, useEditor, useValue, Vec, type Editor, type IndexKey, type SvgExportContext, type TLDefaultColorTheme,
 type TLHandle, type TLHandleDragInfo, type TLResizeInfo, type TLShape, type TLShapePartial,
} from 'tldraw'
import {
 formulaShapeMigrations, formulaShapeProps, graphShapeMigrations, graphShapeProps, vectorShapeMigrations, vectorShapeProps,
} from '../pdf-schema.mjs'
import { ExpressionError, parseExpression, sampleExpression } from './expression'
import { formatAmount, formatNumber, renderFormula, rotateVector, vectorCaption, vectorValues } from './values'

type Props<T extends Record<string, { validate: (value: unknown) => unknown }>> = { [K in keyof T]: ReturnType<T[K]['validate']> }
declare module '@tldraw/tlschema' {
 interface TLGlobalShapePropsMap {
  formula: Props<typeof formulaShapeProps>
  vector: Props<typeof vectorShapeProps>
  graph: Props<typeof graphShapeProps>
 }
}
export type FormulaShape = Extract<TLShape, { type: 'formula' }>
export type VectorShape = Extract<TLShape, { type: 'vector' }>
export type GraphShape = Extract<TLShape, { type: 'graph' }>
export type PhysicsShape = FormulaShape | VectorShape | GraphShape

/** Double-clicking a physics object asks the board to open its editor. */
export const physicsEditEvent = 'board-physics-edit'
/**
 * Returns a change that changes nothing: tldraw then treats the double-click as handled
 * instead of creating a text shape under the dialog that takes the keyboard focus.
 * An update without new values writes no record and adds no undo step.
 */
function requestEdit<T extends PhysicsShape>(shape: T): TLShapePartial<T> {
 window.dispatchEvent(new CustomEvent(physicsEditEvent, { detail: { id: shape.id } }))
 return { id: shape.id, type: shape.type } as TLShapePartial<T>
}

/* Formula ----------------------------------------------------------------- */

export class FormulaShapeUtil extends BaseBoxShapeUtil<FormulaShape> {
 static override type = 'formula' as const
 static override props = formulaShapeProps
 static override migrations = formulaShapeMigrations

 getDefaultProps(): FormulaShape['props'] {
  return { latex: '', color: 'black', w: 160, h: 56, scale: 1 }
 }
 override isAspectRatioLocked() { return true }
 override getGeometry(shape: FormulaShape) {
  return new Rectangle2d({ width: shape.props.w * shape.props.scale, height: shape.props.h * shape.props.scale, isFilled: true })
 }
 override onResize(shape: FormulaShape, info: TLResizeInfo<FormulaShape>) { return resizeScaled(shape, info) }
 override getText(shape: FormulaShape) { return shape.props.latex }
 override onDoubleClick(shape: FormulaShape) { return requestEdit(shape) }
 component(shape: FormulaShape) { return <FormulaView shape={shape}/> }
 /** Exports use the light or dark colours of the export, not of the screen. The export applies the scale itself. */
 override toSvg(shape: FormulaShape, ctx: SvgExportContext) {
  const theme = getDefaultColorTheme({ isDarkMode: ctx.isDarkMode })
  const { w, h, color } = shape.props
  return <foreignObject width={w} height={h} className="tl-export-embed-styles" overflow="visible">
   <div style={{ color: getColorValue(theme, color, 'solid') }}><FormulaBody latex={shape.props.latex} w={w} h={h}/></div>
  </foreignObject>
 }
 indicator(shape: FormulaShape) { return <rect width={shape.props.w * shape.props.scale} height={shape.props.h * shape.props.scale} rx={4}/> }
}

function FormulaView({ shape }: { shape: FormulaShape }) {
 const theme = useDefaultColorTheme()
 const { latex, w, h, scale, color } = shape.props
 return <HTMLContainer className="board-formula" style={{ width: w * scale, height: h * scale, color: getColorValue(theme, color, 'solid') }}>
  <FormulaBody latex={latex} w={w} h={h} scale={scale}/>
 </HTMLContainer>
}

function FormulaBody({ latex, w, h, scale = 1 }: { latex: string; w: number; h: number; scale?: number }) {
 const rendered = useMemo(() => renderFormula(latex), [latex])
 return <div className="board-formula-body" style={{ width: w, height: h, transform: scale === 1 ? undefined : `scale(${scale})` }}>
  {rendered.html !== null
   ? <div className="board-formula-math" dangerouslySetInnerHTML={{ __html: rendered.html }}/>
   : <div className="board-formula-draft" title={rendered.error}><span>Черновик</span><code>{latex || 'Пустая формула'}</code></div>}
 </div>
}

// A plain font list: CSS variables do not resolve inside an exported SVG.
const sansFont = "system-ui, 'Segoe UI', Roboto, Arial, sans-serif"

/* Vector ------------------------------------------------------------------ */

export class VectorShapeUtil extends ShapeUtil<VectorShape> {
 static override type = 'vector' as const
 static override props = vectorShapeProps
 static override migrations = vectorShapeMigrations

 getDefaultProps(): VectorShape['props'] {
  return { dx: 30, dy: -40, label: 'F', unit: 'Н', perCell: 1, projections: true, color: 'red' }
 }
 override canResize() { return false }
 override hideResizeHandles() { return true }
 override hideRotateHandle() { return true }
 override hideSelectionBoundsBg() { return true }
 override hideSelectionBoundsFg() { return true }
 override getGeometry(shape: VectorShape) {
  const { dx, dy, label, unit, perCell, projections } = shape.props
  // Geometry is cached by shape content. Read the page transform reactively
  // so the label hit area follows an edit that changes only rotation.
  const rotation = this.editor.getShape(shape.id)
   ? this.editor.getShapePageTransform(shape.id).rotation()
   : vectorRotation(this.editor, shape)
  const values = vectorValues(dx, dy, this.editor.getDocumentSettings().gridSize, perCell, rotation)
  const caption = vectorCaption(label, unit, values)
  // The caption is drawn upright on the page, so its box is placed in page directions and turned back into the shape's own.
  const page = rotateVector(dx, dy, rotation)
  const place = captionPlace(page.x, page.y)
  // The caption can be clicked too, so a double-click on it opens the editor.
  const width = caption.length * 9.5, height = 24
  const left = place.anchor === 'end' ? place.x - width : place.x, top = place.y - height / 2
  const box = (x0: number, y0: number, w: number, h: number) => new Polygon2d({ isFilled: true, points: [[x0, y0], [x0 + w, y0], [x0 + w, y0 + h], [x0, y0 + h]]
   .map(([x, y]) => { const local = rotateVector(x, y, -rotation); return new Vec(local.x, local.y) }) })
  const label2d = box(left, top, width, height)
  // The projection captions belong to the bounds too, or an export would cut them off.
  const captions = projections ? projectionCaptions(label, page.x, page.y, values).map(item => {
   const size = item.text.length * 8.5
   return box(item.anchor === 'middle' ? item.x - size / 2 : item.anchor === 'end' ? item.x - size : item.x, item.y - 12, size, 20)
  }) : []
  const line = Math.hypot(dx, dy) < 1 ? new Circle2d({ x: -6, y: -6, radius: 6, isFilled: true }) : new Edge2d({ start: new Vec(0, 0), end: new Vec(dx, dy) })
  // tldraw uses the first child's fill for hit priority over a filled shape below.
  return new Group2d({ children: [label2d, line, ...captions] })
 }
 override getHandles(shape: VectorShape): TLHandle[] {
  return [
   { id: 'start', type: 'vertex', index: 'a1' as IndexKey, x: 0, y: 0, canSnap: true },
   { id: 'end', type: 'vertex', index: 'a2' as IndexKey, x: shape.props.dx, y: shape.props.dy, canSnap: true },
  ]
 }
 /** Handles move in the shape's own coordinates; the grid lines they snap to run along the page. */
 override onHandleDrag(shape: VectorShape, { handle, initial = shape }: TLHandleDragInfo<VectorShape>) {
  const grid = this.editor.getInstanceState().isGridMode ? this.editor.getDocumentSettings().gridSize : 0
  const snap = (value: number) => grid ? Math.round(value / grid) * grid : value
  const rotation = vectorRotation(this.editor, shape)
  if (handle.id === 'end') {
   const page = rotateVector(handle.x, handle.y, rotation)
   const local = rotateVector(snap(page.x), snap(page.y), -rotation)
   return { ...shape, props: { ...shape.props, dx: local.x, dy: local.y } }
  }
  // Moving the start keeps the end where it is on the page. The handle is given in the
  // coordinates the shape had when the drag began, and the shape has moved since.
  const parent = this.editor.getShapeParentTransform(shape)
  const toPage = Mat.Compose(parent, Mat.Translate(shape.x, shape.y), Mat.Rotate(shape.rotation))
  const end = Mat.applyToPoint(toPage, { x: shape.props.dx, y: shape.props.dy })
  const along = rotateVector(initial.props.dx - handle.x, initial.props.dy - handle.y, rotation)
  const start = { x: end.x - along.x, y: end.y - along.y }
  const snapped = { x: snap(start.x), y: snap(start.y) }
  const origin = Mat.applyToPoint(Mat.Inverse(parent), snapped)
  const local = rotateVector(end.x - snapped.x, end.y - snapped.y, -rotation)
  return { ...shape, x: origin.x, y: origin.y, props: { ...shape.props, dx: local.x, dy: local.y } }
 }
 override getText(shape: VectorShape) {
  const { dx, dy, label, unit, perCell } = shape.props
  return vectorCaption(label, unit, vectorValues(dx, dy, this.editor.getDocumentSettings().gridSize, perCell, vectorRotation(this.editor, shape)))
 }
 override onDoubleClick(shape: VectorShape) { return requestEdit(shape) }
 component(shape: VectorShape) { return <VectorView shape={shape}/> }
 override toSvg(shape: VectorShape, ctx: SvgExportContext) {
  return <VectorDrawing shape={shape} theme={getDefaultColorTheme({ isDarkMode: ctx.isDarkMode })}
   gridSize={this.editor.getDocumentSettings().gridSize} rotation={vectorRotation(this.editor, shape)}/>
 }
 indicator(shape: VectorShape) { return <line x1={0} y1={0} x2={shape.props.dx} y2={shape.props.dy}/> }
}

function arrowHead(x1: number, y1: number, x2: number, y2: number, size: number) {
 const angle = Math.atan2(y2 - y1, x2 - x1)
 const point = (offset: number) => `${x2 - size * Math.cos(angle + offset)},${y2 - size * Math.sin(angle + offset)}`
 return `${x2},${y2} ${point(0.42)} ${point(-0.42)}`
}

/** Where the caption goes: beside the middle of the arrow, on the side away from it. */
function captionPlace(dx: number, dy: number): { x: number; y: number; anchor: 'start' | 'end' } {
 const length = Math.hypot(dx, dy)
 if (!length) return { x: 10, y: -10, anchor: 'start' }
 const nx = -dy / length, ny = dx / length
 const side = ny > 0 ? -1 : 1
 return { x: dx / 2 + nx * 22 * side, y: dy / 2 + ny * 22 * side, anchor: nx * side >= 0 ? 'start' : 'end' }
}

/** Captions of the projections, in page directions from the vector's start. */
function projectionCaptions(label: string, dx: number, dy: number, values: { fx: number; fy: number }) {
 const name = label || 'F'
 const captions: { key: string; text: string; x: number; y: number; anchor: 'start' | 'middle' | 'end' }[] = []
 if (Math.abs(dx) > 1) captions.push({ key: 'x', text: `${name}ₓ = ${formatAmount(values.fx)}`, x: dx / 2, y: dy < 0 ? 18 : -8, anchor: 'middle' })
 if (Math.abs(dy) > 1) captions.push({ key: 'y', text: `${name}ᵧ = ${formatAmount(values.fy)}`, x: dx < 0 ? 8 : -8, y: dy / 2, anchor: dx < 0 ? 'start' : 'end' })
 return captions
}

/**
 * The total rotation of a vector on the page in radians: its own and that of the
 * groups and frames it is in. Works for a record that is not in the store yet.
 */
export function vectorRotation(editor: Editor, shape: VectorShape): number {
 return editor.getShapeParentTransform(shape).rotation() + shape.rotation
}

function VectorView({ shape }: { shape: VectorShape }) {
 const editor = useEditor()
 const theme = useDefaultColorTheme()
 const gridSize = useValue('grid size', () => editor.getDocumentSettings().gridSize, [editor])
 // tldraw memoizes the inner component by props and meta, so a rotation
 // alone must be observed through the live page transform.
 const rotation = useValue('vector rotation', () => editor.getShapePageTransform(shape.id).rotation(), [editor, shape.id])
 return <SVGContainer className="board-vector" style={{ overflow: 'visible' }}><VectorDrawing shape={shape} theme={theme} gridSize={gridSize} rotation={rotation}/></SVGContainer>
}

/**
 * Drawn in page directions inside a group that undoes the shape's total rotation,
 * so projections run along the page axes and the text stays upright.
 */
function VectorDrawing({ shape, theme, gridSize, rotation }: { shape: VectorShape; theme: TLDefaultColorTheme; gridSize: number; rotation: number }) {
 const { label, unit, perCell, projections, color } = shape.props
 const { x: dx, y: dy } = rotateVector(shape.props.dx, shape.props.dy, rotation)
 const values = vectorValues(dx, dy, gridSize, perCell)
 const stroke = getColorValue(theme, color, 'solid')
 const muted = getColorValue(theme, 'grey', 'solid')
 const length = Math.hypot(dx, dy)
 const place = captionPlace(dx, dy)
 return <g transform={rotation ? `rotate(${-rotation * 180 / Math.PI})` : undefined}>
  {projections && length > 0 && <g stroke={muted} strokeWidth={1.5} fill="none">
   <line x1={dx} y1={dy} x2={dx} y2={0} strokeDasharray="5 5"/>
   <line x1={dx} y1={dy} x2={0} y2={dy} strokeDasharray="5 5"/>
   {Math.abs(dx) > 1 && <><line x1={0} y1={0} x2={dx} y2={0} strokeWidth={2}/><polygon points={arrowHead(0, 0, dx, 0, 9)} fill={muted} stroke="none"/></>}
   {Math.abs(dy) > 1 && <><line x1={0} y1={0} x2={0} y2={dy} strokeWidth={2}/><polygon points={arrowHead(0, 0, 0, dy, 9)} fill={muted} stroke="none"/></>}
  </g>}
  {projections && length > 0 && <g fill={muted} fontSize={14} fontFamily={sansFont}>
   {projectionCaptions(label, dx, dy, values).map(item => <text key={item.key} x={item.x} y={item.y} textAnchor={item.anchor} dominantBaseline={item.key === 'y' ? 'middle' : undefined}>{item.text}</text>)}
  </g>}
  {length > 0
   ? <><line x1={0} y1={0} x2={dx} y2={dy} stroke={stroke} strokeWidth={3} strokeLinecap="round"/><polygon points={arrowHead(0, 0, dx, dy, 16)} fill={stroke}/></>
   : <circle cx={0} cy={0} r={4} fill={stroke}/>}
  <text x={place.x} y={place.y} fill={stroke} fontSize={17} fontWeight={600} fontFamily={sansFont}
   textAnchor={place.anchor} dominantBaseline="middle" className="board-vector-caption">
   {vectorCaption(label, unit, values)}
  </text>
 </g>
}

/* Graph ------------------------------------------------------------------- */

export class GraphShapeUtil extends BaseBoxShapeUtil<GraphShape> {
 static override type = 'graph' as const
 static override props = graphShapeProps
 static override migrations = graphShapeMigrations

 getDefaultProps(): GraphShape['props'] {
  return { w: 380, h: 280, expression: 'x^2', xMin: -5, xMax: 5, yMin: -2, yMax: 10, step: 1, xLabel: 'x', yLabel: 'y', color: 'blue' }
 }
 override getText(shape: GraphShape) { return `y = ${shape.props.expression}` }
 override onDoubleClick(shape: GraphShape) { return requestEdit(shape) }
 component(shape: GraphShape) { return <GraphView shape={shape}/> }
 override toSvg(shape: GraphShape, ctx: SvgExportContext) {
  return <GraphDrawing shape={shape} theme={getDefaultColorTheme({ isDarkMode: ctx.isDarkMode })} clipSuffix="export"/>
 }
 indicator(shape: GraphShape) { return <rect width={shape.props.w} height={shape.props.h} rx={6}/> }
}

const plotPadding = { left: 46, right: 16, top: 26, bottom: 30 }
const maxGridLines = 64

/** Layout of a graph in its own coordinates: grid, axes, ticks and the sampled curve. */
export function layoutGraph(props: GraphShape['props']) {
 const { w, h, expression, step } = props
 const xMin = Math.min(props.xMin, props.xMax), xMax = Math.max(props.xMin, props.xMax)
 const yMin = Math.min(props.yMin, props.yMax), yMax = Math.max(props.yMin, props.yMax)
 const left = plotPadding.left, top = plotPadding.top
 const width = Math.max(10, w - plotPadding.left - plotPadding.right), height = Math.max(10, h - plotPadding.top - plotPadding.bottom)
 const spanX = xMax - xMin || 1, spanY = yMax - yMin || 1
 const px = (x: number) => left + (x - xMin) / spanX * width
 const py = (y: number) => top + (yMax - y) / spanY * height
 const lines = (min: number, max: number) => {
  const span = max - min
  if (!Number.isFinite(span) || span <= 0) return []
  let gap = Number.isFinite(step) && step > 0 ? step : span / 10
  // At most 40 lines; the number of doublings is bounded as well.
  for (let i = 0; i < 1100 && span / gap > 40; i++) gap *= 2
  if (!(gap > 0) || !Number.isFinite(gap) || span / gap > 40) return []
  // Lines are counted, not accumulated, so a step lost in floating point cannot stall the loop.
  const first = Math.ceil(min / gap - 1e-9)
  const total = Math.min(maxGridLines, Math.floor(max / gap + 1e-9) - first + 1)
  const values: number[] = []
  for (let i = 0; i < total; i++) {
   const value = (first + i) * gap
   const tidy = Math.abs(value) < gap * 1e-6 ? 0 : Number(value.toPrecision(12))
   if (values[values.length - 1] !== tidy) values.push(tidy)
  }
  return values
 }
 const xs = lines(xMin, xMax), ys = lines(yMin, yMax)
 // Enough decimals to tell neighbouring lines apart: a step of 0.001 needs three.
 const digits = (values: number[]) => {
  const gap = values.length > 1 ? Math.abs(values[1] - values[0]) : Math.abs(values[0] ?? 1)
  return gap > 0 ? Math.max(2, Math.min(12, 1 - Math.floor(Math.log10(gap)))) : 2
 }
 const every = (values: number[]) => Math.max(1, Math.ceil(values.length / 10))
 let segments: { x: number; y: number }[][] = []
 let error = ''
 try {
  // Two people can each move one bound; together the range may become empty.
  if (xMin === xMax || yMin === yMax) throw new ExpressionError('Границы графика совпадают')
  const parsed = parseExpression(expression)
  // Keep far-away values finite in screen space; the plot is clipped to its frame.
  const limit = spanY * 20
  segments = sampleExpression(parsed, { xMin, xMax, yMin, yMax }, Math.min(800, Math.max(100, width * 2)))
   .map(segment => segment.map(point => ({ x: px(point.x), y: py(Math.max(yMin - limit, Math.min(yMax + limit, point.y))) })))
 } catch (cause) {
  error = cause instanceof ExpressionError ? cause.message : 'Не удалось построить график'
 }
 return {
  frame: { left, top, width, height },
  xAxis: py(Math.max(yMin, Math.min(yMax, 0))), yAxis: px(Math.max(xMin, Math.min(xMax, 0))),
  xs: xs.map((value, i) => ({ value, at: px(value), label: i % every(xs) === 0, text: formatNumber(value, digits(xs)) })),
  ys: ys.map((value, i) => ({ value, at: py(value), label: i % every(ys) === 0, text: formatNumber(value, digits(ys)) })),
  segments, error,
 }
}

function GraphView({ shape }: { shape: GraphShape }) {
 const theme = useDefaultColorTheme()
 return <SVGContainer className="board-graph"><GraphDrawing shape={shape} theme={theme}/></SVGContainer>
}

function GraphDrawing({ shape, theme, clipSuffix = '' }: { shape: GraphShape; theme: TLDefaultColorTheme; clipSuffix?: string }) {
 const layout = useMemo(() => layoutGraph(shape.props), [shape.props])
 const { frame, xAxis, yAxis } = layout
 const stroke = getColorValue(theme, shape.props.color, 'solid')
 const ink = getColorValue(theme, 'black', 'solid'), muted = getColorValue(theme, 'grey', 'solid')
 const clip = `graph-clip-${shape.id.replace(/[^a-z0-9]/gi, '')}${clipSuffix}`
 return <g>
  <defs><clipPath id={clip}><rect x={frame.left} y={frame.top} width={frame.width} height={frame.height}/></clipPath></defs>
  <rect x={0} y={0} width={shape.props.w} height={shape.props.h} rx={6} fill={theme.background} fillOpacity={0.6} stroke={muted} strokeOpacity={0.4}/>
  <g stroke={muted} strokeOpacity={0.35} strokeWidth={1}>
   {layout.xs.map(tick => <line key={'x' + tick.value} x1={tick.at} y1={frame.top} x2={tick.at} y2={frame.top + frame.height}/>)}
   {layout.ys.map(tick => <line key={'y' + tick.value} x1={frame.left} y1={tick.at} x2={frame.left + frame.width} y2={tick.at}/>)}
  </g>
  <g stroke={ink} strokeWidth={1.5}>
   <line x1={frame.left} y1={xAxis} x2={frame.left + frame.width + 8} y2={xAxis}/>
   <line x1={yAxis} y1={frame.top + frame.height} x2={yAxis} y2={frame.top - 8}/>
  </g>
  <polygon points={arrowHead(frame.left, xAxis, frame.left + frame.width + 10, xAxis, 8)} fill={ink}/>
  <polygon points={arrowHead(yAxis, frame.top + frame.height, yAxis, frame.top - 10, 8)} fill={ink}/>
  <g fill={muted} fontSize={11} fontFamily={sansFont}>
   {layout.xs.filter(tick => tick.label && tick.value !== 0).map(tick => <text key={'xl' + tick.value} x={tick.at} y={Math.min(frame.top + frame.height, xAxis) + 14} textAnchor="middle">{tick.text}</text>)}
   {layout.ys.filter(tick => tick.label && tick.value !== 0).map(tick => <text key={'yl' + tick.value} x={Math.max(frame.left, yAxis) - 5} y={tick.at} textAnchor="end" dominantBaseline="middle">{tick.text}</text>)}
  </g>
  <g fill={ink} fontSize={13} fontWeight={600} fontFamily={sansFont}>
   <text x={frame.left + frame.width} y={xAxis - 8} textAnchor="end">{shape.props.xLabel}</text>
   <text x={yAxis + 8} y={frame.top - 10}>{shape.props.yLabel}</text>
  </g>
  <g clipPath={`url(#${clip})`} fill="none" stroke={stroke} strokeWidth={2.5} strokeLinejoin="round" strokeLinecap="round">
   {layout.segments.map((segment, i) => <polyline key={i} className="board-graph-curve" points={segment.map(p => `${p.x.toFixed(2)},${p.y.toFixed(2)}`).join(' ')}/>)}
  </g>
  {layout.error && <text x={frame.left + frame.width / 2} y={frame.top + frame.height / 2} textAnchor="middle" fill={getColorValue(theme, 'red', 'solid')} fontSize={13}>{layout.error}</text>}
  <text x={frame.left} y={16} fill={stroke} fontSize={13} fontWeight={600} fontFamily={sansFont}>{`y = ${shape.props.expression}`}</text>
 </g>
}

export const physicsShapeUtils = [FormulaShapeUtil, VectorShapeUtil, GraphShapeUtil]
