'use client'
import { useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { createShapeId, type Editor, type TLPageId, type TLShapeId, type TLShapePartial, type VecLike } from 'tldraw'
import { X } from 'lucide-react'
import { physicsLimits } from '../pdf-schema.mjs'
import { ExpressionError, parseExpression } from './expression'
import { renderFormula, rotateVector, vectorCaption, vectorValues } from './values'
import { physicsEditEvent, vectorRotation, type FormulaShape, type GraphShape, type VectorShape } from './shapes'

export type PhysicsKind = 'formula' | 'vector' | 'graph'
type Target = { kind: 'formula'; shape?: FormulaShape; at: VecLike } | { kind: 'vector'; shape: VectorShape } | { kind: 'graph'; shape: GraphShape }

/** Objects can be read by every version that knows the schema; creating them can be switched off for a rollout. */
export const physicsCreationEnabled = process.env.NEXT_PUBLIC_PHYSICS_TOOLS !== 'off'

const newFormulaEvent = 'board-physics-new-formula'

/** Add a physics object at a point. A formula opens its editor first and is created on saving. */
export function createPhysicsObject(editor: Editor, kind: PhysicsKind, at: VecLike) {
 if (kind === 'formula') {
  window.dispatchEvent(new CustomEvent(newFormulaEvent, { detail: { at } }))
  return
 }
 const id = createShapeId()
 const grid = editor.getDocumentSettings().gridSize
 const snap = (value: number) => Math.round(value / grid) * grid
 editor.markHistoryStoppingPoint(kind === 'vector' ? 'Добавить вектор' : 'Добавить график')
 if (kind === 'vector') editor.createShape<VectorShape>({ id, type: 'vector', x: snap(at.x - 15), y: snap(at.y + 20), props: { dx: 3 * grid, dy: -4 * grid } })
 else editor.createShape<GraphShape>({ id, type: 'graph', x: at.x - 190, y: at.y - 140 })
 editor.setCurrentTool('select').select(id)
}

/** Measure rendered KaTeX at scale 1 so the shape's frame matches its content. */
async function measureFormula(html: string | null, latex: string): Promise<{ w: number; h: number }> {
 const probe = document.createElement('div')
 probe.className = 'board-formula-body board-formula-probe'
 if (html !== null) probe.innerHTML = `<div class="board-formula-math">${html}</div>`
 else probe.innerHTML = '<div class="board-formula-draft"><span>Черновик</span><code></code></div>'
 if (html === null) probe.querySelector('code')!.textContent = latex || 'Пустая формула'
 document.body.append(probe)
 try {
  await document.fonts?.ready
  const content = probe.firstElementChild as HTMLElement
  const rect = content.getBoundingClientRect()
  return { w: Math.max(24, Math.ceil(rect.width) + 12), h: Math.max(24, Math.ceil(rect.height) + 8) }
 } finally {
  probe.remove()
 }
}

/** Listens for edit requests from physics objects and shows the matching editor. */
export function PhysicsEditors({ editor }: { editor: Editor | null }) {
 const [target, setTarget] = useState<Target | null>(null)
 useEffect(() => {
  if (!editor) return
  const onEdit = (event: Event) => {
   const shape = editor.getShape((event as CustomEvent<{ id: TLShapeId }>).detail.id)
   if (!shape || editor.getIsReadonly()) return
   if (shape.type === 'formula') setTarget({ kind: 'formula', shape: shape as FormulaShape, at: { x: shape.x, y: shape.y } })
   else if (shape.type === 'vector') setTarget({ kind: 'vector', shape: shape as VectorShape })
   else if (shape.type === 'graph') setTarget({ kind: 'graph', shape: shape as GraphShape })
  }
  const onNewFormula = (event: Event) => setTarget({ kind: 'formula', at: (event as CustomEvent<{ at: VecLike }>).detail.at })
  window.addEventListener(physicsEditEvent, onEdit)
  window.addEventListener(newFormulaEvent, onNewFormula)
  return () => {
   window.removeEventListener(physicsEditEvent, onEdit)
   window.removeEventListener(newFormulaEvent, onNewFormula)
  }
 }, [editor])
 if (!editor || !target) return null
 const close = () => setTarget(null)
 if (target.kind === 'formula') return <FormulaEditor editor={editor} shape={target.shape} at={target.at} close={close}/>
 if (target.kind === 'vector') return <VectorEditor editor={editor} shape={target.shape} close={close}/>
 return <GraphEditor editor={editor} shape={target.shape} close={close}/>
}

function Dialog({ title, close, save, saveLabel, children }: { title: string; close: () => void; save: () => void; saveLabel: string; children: React.ReactNode }) {
 return <div className="modal-backdrop" onPointerDown={event => { if (event.target === event.currentTarget) close() }}>
  <section className="formula-dialog physics-dialog" role="dialog" aria-modal="true" aria-label={title}
   onKeyDown={event => {
    event.stopPropagation()
    if (event.key === 'Escape') close()
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) save()
   }}>
   <div className="formula-heading"><h2>{title}</h2><button aria-label="Закрыть" onClick={close}><X size={18}/></button></div>
   {children}
   <div className="formula-actions"><button onClick={close}>Отмена</button><button className="primary" onClick={save}>{saveLabel}</button></div>
  </section>
 </div>
}

const snippets: { label: string; title: string; before: string; after?: string }[] = [
 { label: 'a⁄b', title: 'Дробь', before: '\\frac{', after: '}{}' },
 { label: '√', title: 'Корень', before: '\\sqrt{', after: '}' },
 { label: 'xⁿ', title: 'Степень', before: '^{', after: '}' },
 { label: 'xᵢ', title: 'Индекс', before: '_{', after: '}' },
 { label: '·', title: 'Умножение', before: '\\cdot ' },
 { label: 'Δ', title: 'Дельта', before: '\\Delta ' },
]
const greek = ['alpha', 'beta', 'gamma', 'delta', 'varepsilon', 'theta', 'lambda', 'mu', 'nu', 'pi', 'rho', 'sigma', 'tau', 'varphi', 'omega', 'Omega']
const greekSymbols: Record<string, string> = { alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', varepsilon: 'ε', theta: 'θ', lambda: 'λ', mu: 'μ', nu: 'ν', pi: 'π', rho: 'ρ', sigma: 'σ', tau: 'τ', varphi: 'φ', omega: 'ω', Omega: 'Ω' }

function FormulaEditor({ editor, shape, at, close }: { editor: Editor; shape?: FormulaShape; at: VecLike; close: () => void }) {
 const [latex, setLatex] = useState(shape?.props.latex ?? '')
 const field = useRef<HTMLTextAreaElement>(null)
 const rendered = renderFormula(latex)
 useEffect(() => { field.current?.focus() }, [])
 const insert = (before: string, after = '') => {
  const element = field.current
  if (!element) return
  const start = element.selectionStart, end = element.selectionEnd
  const next = latex.slice(0, start) + before + latex.slice(start, end) + after + latex.slice(end)
  // Cutting the result to the limit would silently drop the end of the formula.
  if (next.length > physicsLimits.formula) return
  // Update the field now, so the caret lands inside the inserted brackets before the next key.
  flushSync(() => setLatex(next))
  element.focus()
  const caret = start + before.length + (end - start)
  element.setSelectionRange(caret, caret)
 }
 const save = async () => {
  const size = await measureFormula(rendered.html, latex)
  if (editor.isDisposed) return
  // If another participant deleted the formula meanwhile, the text is saved as a new one.
  if (shape && editor.getShape(shape.id)) {
   editor.markHistoryStoppingPoint('Изменить формулу')
   editor.updateShape<FormulaShape>({ id: shape.id, type: 'formula', props: { latex, ...size } })
  } else {
   if (!latex.trim()) return close()
   const id = createShapeId()
   editor.markHistoryStoppingPoint('Добавить формулу')
   editor.createShape<FormulaShape>({ id, type: 'formula', x: at.x - size.w / 2, y: at.y - size.h / 2, props: { latex, ...size } })
   editor.setCurrentTool('select').select(id)
  }
  close()
 }
 return <Dialog title={shape ? 'Изменить формулу' : 'Новая формула'} close={close} save={() => void save()} saveLabel={rendered.error && latex.trim() ? 'Сохранить черновик' : 'Сохранить'}>
  <label htmlFor="formula-source">Формула в LaTeX</label>
  <div className="formula-snippets" role="toolbar" aria-label="Вставить">
   {snippets.map(item => <button key={item.title} type="button" title={item.title} aria-label={item.title} onClick={() => insert(item.before, item.after)}>{item.label}</button>)}
  </div>
  <div className="formula-snippets formula-greek" role="toolbar" aria-label="Греческие буквы">
   {greek.map(name => <button key={name} type="button" title={'\\' + name} aria-label={`Буква ${greekSymbols[name]}`} onClick={() => insert(`\\${name} `)}>{greekSymbols[name]}</button>)}
  </div>
  <textarea id="formula-source" ref={field} value={latex} maxLength={physicsLimits.formula} spellCheck={false} onChange={event => setLatex(event.target.value)}/>
  <p className="formula-example">{'Например: T = 2\\pi\\sqrt{\\frac{l}{g}} · Ctrl+Enter — сохранить'}</p>
  <div className="formula-preview" aria-live="polite">
   {rendered.html !== null ? <div dangerouslySetInnerHTML={{ __html: rendered.html }}/> : <span>{rendered.error}</span>}
  </div>
  {rendered.error && latex.trim() && <p className="formula-error">Формулу можно сохранить как черновик и исправить позже.</p>}
 </Dialog>
}

function NumberField({ label, value, onChange, step = 'any' }: { label: string; value: string; onChange: (value: string) => void; step?: string }) {
 return <label className="physics-field"><span>{label}</span><input inputMode="decimal" value={value} step={step} onChange={event => onChange(event.target.value)}/></label>
}
const parseNumber = (value: string) => Number(value.trim().replace(',', '.').replace('−', '-'))
/** Exact enough to be written back: 12 significant digits hide only floating-point noise. */
const toText = (value: number) => Number(value.toPrecision(12)).toString().replace('.', ',')
/** Projections are shown rounded; an untouched field keeps its exact value. */
const toShortText = (value: number) => Number(value.toPrecision(5)).toString().replace('.', ',')

/** Save a dialog's changes, or bring the object back if another participant deleted it meanwhile. */
function saveObject<T extends VectorShape | GraphShape>(editor: Editor, shape: T, props: Partial<T['props']>) {
 if (editor.getShape(shape.id)) {
  editor.updateShape({ id: shape.id, type: shape.type, props } as TLShapePartial)
  return
 }
 const onPage = editor.getShape(shape.parentId as TLShapeId) || editor.getPage(shape.parentId as TLPageId)
 editor.createShape({ type: shape.type, x: shape.x, y: shape.y, rotation: shape.rotation, ...(onPage ? { parentId: shape.parentId } : {}), props: { ...shape.props, ...props } } as TLShapePartial)
}

/** The projections are on the page axes, so a rotated vector shows and takes the values it has as drawn. */
function VectorEditor({ editor, shape, close }: { editor: Editor; shape: VectorShape; close: () => void }) {
 const grid = editor.getDocumentSettings().gridSize
 const initial = vectorValues(shape.props.dx, shape.props.dy, grid, shape.props.perCell, vectorRotation(editor, shape))
 const [label, setLabel] = useState(shape.props.label)
 const [unit, setUnit] = useState(shape.props.unit)
 const [perCell, setPerCell] = useState(toText(shape.props.perCell))
 const [fx, setFx] = useState(toShortText(initial.fx))
 const [fy, setFy] = useState(toShortText(initial.fy))
 const [projections, setProjections] = useState(shape.props.projections)
 const read = (text: string, value: number, format = toText) => text === format(value) ? value : parseNumber(text)
 const scale = read(perCell, shape.props.perCell), x = read(fx, initial.fx, toShortText), y = read(fy, initial.fy, toShortText)
 const error = !(scale > 0) ? 'Масштаб должен быть больше нуля' : !Number.isFinite(x) || !Number.isFinite(y) ? 'Проекции должны быть числами' :
  Math.abs(x / scale) > 500 || Math.abs(y / scale) > 500 ? 'Вектор не помещается на доске: увеличьте масштаб' : ''
 const preview = error ? '' : vectorCaption(label, unit, vectorValues(x / scale * grid, -y / scale * grid, grid, scale))
 const save = () => {
  if (error) return
  const current = editor.getShape<VectorShape>(shape.id) ?? shape
  // Only what was edited here is written, so changes others made meanwhile stay.
  const props: Partial<VectorShape['props']> = {}
  if (label !== shape.props.label) props.label = label.slice(0, physicsLimits.label)
  if (unit !== shape.props.unit) props.unit = unit.slice(0, physicsLimits.unit)
  if (projections !== shape.props.projections) props.projections = projections
  // Back from page directions into the vector's own, using its rotation now.
  if (scale !== shape.props.perCell || x !== initial.fx || y !== initial.fy) {
   const rotation = editor.getShape(shape.id) ? vectorRotation(editor, current) : shape.rotation
   const local = rotateVector(x / scale * grid, -y / scale * grid, -rotation)
   Object.assign(props, { perCell: scale, dx: local.x, dy: local.y })
  }
  editor.markHistoryStoppingPoint('Изменить вектор')
  saveObject(editor, shape, props)
  close()
 }
 return <Dialog title="Вектор" close={close} save={save} saveLabel="Сохранить">
  <div className="physics-grid">
   <label className="physics-field"><span>Обозначение</span><input value={label} maxLength={physicsLimits.label} onChange={event => setLabel(event.target.value)} autoFocus/></label>
   <label className="physics-field"><span>Единицы</span><input value={unit} maxLength={physicsLimits.unit} onChange={event => setUnit(event.target.value)}/></label>
   <NumberField label="Единиц на клетку" value={perCell} onChange={setPerCell}/>
   <span/>
   <NumberField label="Проекция на X" value={fx} onChange={setFx}/>
   <NumberField label="Проекция на Y (вверх)" value={fy} onChange={setFy}/>
  </div>
  <label className="physics-check"><input type="checkbox" checked={projections} onChange={event => setProjections(event.target.checked)}/> Показывать проекции</label>
  <p className={error ? 'formula-error' : 'formula-example'} role="status">{error || preview}</p>
 </Dialog>
}

function GraphEditor({ editor, shape, close }: { editor: Editor; shape: GraphShape; close: () => void }) {
 const p = shape.props
 const [expression, setExpression] = useState(p.expression)
 const [range, setRange] = useState({ xMin: toText(p.xMin), xMax: toText(p.xMax), yMin: toText(p.yMin), yMax: toText(p.yMax), step: toText(p.step) })
 const [xLabel, setXLabel] = useState(p.xLabel), [yLabel, setYLabel] = useState(p.yLabel)
 const read = (key: keyof typeof range) => range[key] === toText(p[key]) ? p[key] : parseNumber(range[key])
 const numbers = { xMin: read('xMin'), xMax: read('xMax'), yMin: read('yMin'), yMax: read('yMax'), step: read('step') }
 let error = ''
 try { parseExpression(expression) } catch (cause) { error = cause instanceof ExpressionError ? cause.message : 'Ошибка в выражении' }
 if (!error) {
  if (Object.values(numbers).some(value => !Number.isFinite(value) || Math.abs(value) > 1e6)) error = 'Границы и шаг должны быть числами'
  else if (numbers.xMin >= numbers.xMax) error = 'Левая граница x должна быть меньше правой'
  else if (numbers.yMin >= numbers.yMax) error = 'Нижняя граница y должна быть меньше верхней'
  else if (!(numbers.step > 0) || Math.max(numbers.xMax - numbers.xMin, numbers.yMax - numbers.yMin) / numbers.step > 400) error = 'Шаг сетки слишком мал для этого диапазона'
 }
 const set = (key: keyof typeof range) => (value: string) => setRange(current => ({ ...current, [key]: value }))
 const save = () => {
  if (error) return
  // Only what was edited here is written, so changes others made meanwhile stay.
  const edited = { expression, ...numbers, xLabel: xLabel.slice(0, physicsLimits.axisLabel), yLabel: yLabel.slice(0, physicsLimits.axisLabel) }
  const props = Object.fromEntries(Object.entries(edited).filter(([key, value]) => value !== p[key as keyof typeof edited])) as Partial<GraphShape['props']>
  editor.markHistoryStoppingPoint('Изменить график')
  saveObject(editor, shape, props)
  close()
 }
 return <Dialog title="График" close={close} save={save} saveLabel="Сохранить">
  <label className="physics-field physics-wide"><span>y =</span><input value={expression} maxLength={physicsLimits.expression} spellCheck={false} onChange={event => setExpression(event.target.value)} autoFocus/></label>
  <p className="formula-example">Можно: + − * / ^, скобки, sin, cos, tg, sqrt, abs, ln, lg, exp, pi, e. Например: 2*sin(x) или x^2 − 3x</p>
  <div className="physics-grid">
   <NumberField label="x от" value={range.xMin} onChange={set('xMin')}/>
   <NumberField label="x до" value={range.xMax} onChange={set('xMax')}/>
   <NumberField label="y от" value={range.yMin} onChange={set('yMin')}/>
   <NumberField label="y до" value={range.yMax} onChange={set('yMax')}/>
   <NumberField label="Шаг сетки" value={range.step} onChange={set('step')}/>
   <span/>
   <label className="physics-field"><span>Подпись оси x (единицы)</span><input value={xLabel} maxLength={physicsLimits.axisLabel} onChange={event => setXLabel(event.target.value)}/></label>
   <label className="physics-field"><span>Подпись оси y (единицы)</span><input value={yLabel} maxLength={physicsLimits.axisLabel} onChange={event => setYLabel(event.target.value)}/></label>
  </div>
  {error && <p className="formula-error" role="alert">{error}</p>}
 </Dialog>
}
