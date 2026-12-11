'use client'
import { useState } from 'react'
import { DefaultColorStyle, DefaultDashStyle, DefaultSizeStyle, GeoShapeGeoStyle, type Editor } from 'tldraw'
import { Check, Circle, Eraser, Hand, Highlighter, LineChart, MousePointer2, MoveUpRight, Paperclip, Pen, Settings2, Shapes, Sigma, Square, Type, X } from 'lucide-react'
import { physicsCreationEnabled, type PhysicsKind } from '../physics/editors'

export const tools = [
 {id:'select', label:'Выбор', icon:MousePointer2, key:'V'}, {id:'hand', label:'Перемещение', icon:Hand, key:'H'},
 {id:'draw', label:'Карандаш', icon:Pen, key:'P'}, {id:'highlight', label:'Маркер', icon:Highlighter, key:'B'},
 {id:'eraser', label:'Ластик', icon:Eraser, key:'E'}, {id:'arrow', label:'Стрелка', icon:MoveUpRight, key:'A'},
 {id:'geo', label:'Фигуры', icon:Square, key:'R'}, {id:'text', label:'Текст', icon:Type, key:'T'},
]
/** Tools with a settings menu. */
export const toolsWithMenu = ['draw','highlight','eraser','arrow','geo','text']
const colors = [{id:'black',hex:'#f1f2f4'},{id:'grey',hex:'#8e9aa9'},{id:'red',hex:'#f17c83'},{id:'orange',hex:'#efb46d'},{id:'yellow',hex:'#e7d580'},{id:'green',hex:'#84c7aa'},{id:'blue',hex:'#8aaaf4'},{id:'violet',hex:'#bd9df2'}] as const
const backgrounds = [{id:'white',name:'Белый',hex:'#ffffff'},{id:'cream',name:'Бумажный',hex:'#f7f1e4'},{id:'blue',name:'Голубой',hex:'#e8f1f7'},{id:'dark',name:'Тёмный',hex:'#171a22'}]

export type BoardSettings = {
 background: string; setBackground: (value: string) => void
 grid: boolean; setGrid: (visible: boolean) => void
 gridStyle: 'notebook' | 'graph'; setGridStyle: (value: 'notebook' | 'graph') => void
 snap: boolean; setSnap: (on: boolean) => void
 eraserMode: 'stroke' | 'partial'; setEraserMode: (value: 'stroke' | 'partial') => void
}

function Choice({ current, onClick, children }: { current: boolean; onClick: () => void; children: React.ReactNode }) {
 return <button aria-pressed={current} className={current ? 'current' : ''} onClick={onClick}>{children}</button>
}

const physicsItems: { kind: PhysicsKind; name: string; icon: typeof Sigma; hint: string }[] = [
 { kind: 'formula', name: 'Формула', icon: Sigma, hint: 'LaTeX с предпросмотром' },
 { kind: 'vector', name: 'Вектор', icon: MoveUpRight, hint: 'Длина, угол и проекции' },
 { kind: 'graph', name: 'График', icon: LineChart, hint: 'Функция от x' },
]

export function BoardToolbar({ editor, active, choose, menu, setMenu, addFile, insertPhysics, settings }: {
 editor: Editor | null; active: string; choose: (id: string) => void; menu: string | null; setMenu: (menu: string | null) => void
 addFile: () => void; insertPhysics: (kind: PhysicsKind) => void; settings: BoardSettings
}) {
 const [color, setColor] = useState('black'), [size, setSize] = useState('m')
 const [dashStyle, setDashStyle] = useState<'draw' | 'solid' | 'dashed'>('draw')
 const s = settings
 return <nav className="left-tools glass" aria-label="Инструменты доски">
  <div className="tool-group">{tools.map((t, i) => <div key={t.id} className={i === 2 || i === 5 ? 'tool-separator' : ''}>
   <button className={'tool ' + (active === t.id ? 'selected' : '')} title={`${t.label} (${t.key})`} aria-label={t.label} aria-pressed={active === t.id}
    onClick={() => { if (active === t.id && menu === t.id) setMenu(null); else choose(t.id) }}>
    <t.icon size={19} strokeWidth={1.7}/>{toolsWithMenu.includes(t.id) && <span className="tool-corner"/>}
   </button>
  </div>)}</div>
  <div className="tool-separator">
   {physicsCreationEnabled && <button className={'tool ' + (menu === 'physics' ? 'selected' : '')} title="Формулы, векторы и графики" aria-label="Физика" aria-expanded={menu === 'physics'} onClick={() => setMenu(menu === 'physics' ? null : 'physics')}><Sigma size={19}/></button>}
   <button className="tool" title="Добавить файл" aria-label="Добавить файл" onClick={() => { setMenu(null); addFile() }}><Paperclip size={19}/></button>
   <button className={'tool ' + (menu === 'background' ? 'selected' : '')} title="Фон и сетка" aria-label="Фон и сетка" aria-expanded={menu === 'background'} onClick={() => setMenu(menu === 'background' ? null : 'background')}><Settings2 size={19}/></button>
  </div>
  {menu && <div className="tool-popover" role="dialog" aria-label={menu === 'background' ? 'Фон и сетка' : menu === 'physics' ? 'Физика' : 'Настройки инструмента'}>
   <div className="popover-title"><strong>{menu === 'background' ? 'Фон и сетка' : menu === 'physics' ? 'Физика' : tools.find(t => t.id === menu)?.label}</strong><button aria-label="Закрыть" onClick={() => setMenu(null)}><X size={15}/></button></div>
   {menu === 'physics' ? <div className="physics-menu">
    {physicsItems.map(item => <button key={item.kind} onClick={() => insertPhysics(item.kind)}><item.icon size={18}/><span><strong>{item.name}</strong><small>{item.hint}</small></span></button>)}
   </div> : menu === 'background' ? <>
    <span className="popover-label">Цвет фона</span>
    <div className="background-swatches">{backgrounds.map(c => <button key={c.id} title={c.name} aria-label={c.name} aria-pressed={s.background === c.id} className={'background-swatch ' + (s.background === c.id ? 'current' : '')} style={{ background: c.hex }} onClick={() => s.setBackground(c.id)}>{s.background === c.id && <Check size={16} color={c.id === 'dark' ? 'white' : '#242833'}/>}</button>)}</div>
    <span className="popover-label">Разметка</span>
    <div className="grid-options"><button className={!s.grid ? 'current' : ''} onClick={() => s.setGrid(false)}>Без сетки</button><button className={s.grid ? 'current' : ''} onClick={() => s.setGrid(true)}>Сетка</button></div>
    <span className="popover-label">Вид сетки</span>
    <div className="grid-options"><Choice current={s.gridStyle === 'notebook'} onClick={() => s.setGridStyle('notebook')}>Тетрадь</Choice><Choice current={s.gridStyle === 'graph'} onClick={() => s.setGridStyle('graph')}>Миллиметровка</Choice></div>
    <span className="popover-label">Привязка к клеткам</span>
    <div className="grid-options"><Choice current={!s.snap} onClick={() => s.setSnap(false)}>Выключена</Choice><Choice current={s.snap} onClick={() => s.setSnap(true)}>Включена</Choice></div>
   </> : menu === 'eraser' ? <>
    <span className="popover-label">Режим ластика</span>
    <div className="grid-options eraser-options">
     <Choice current={s.eraserMode === 'stroke'} onClick={() => { s.setEraserMode('stroke'); editor?.setCurrentTool('eraser') }}>Весь штрих</Choice>
     <Choice current={s.eraserMode === 'partial'} onClick={() => { s.setEraserMode('partial'); editor?.setCurrentTool('pixel-eraser') }}>Часть штриха</Choice>
    </div>
    <p className="eraser-description">{s.eraserMode === 'partial' ? 'Стирает части карандаша и маркера.' : 'Удаляет объект целиком.'}</p>
   </> : <>
    {menu === 'geo' && <><span className="popover-label">Фигура</span><div className="shape-options">{([{id:'rectangle',name:'Прямоугольник',icon:Square},{id:'ellipse',name:'Круг',icon:Circle},{id:'triangle',name:'Треугольник',icon:Shapes}] as const).map(shape => <button key={shape.id} title={shape.name} aria-label={shape.name} onClick={() => { editor?.setStyleForNextShapes(GeoShapeGeoStyle, shape.id); editor?.setCurrentTool('geo') }}><shape.icon size={19}/></button>)}</div></>}
    {(menu === 'geo' || menu === 'arrow') && <><span className="popover-label">Линия</span><div className="grid-options dash-options">{([{id:'draw',name:'От руки'},{id:'solid',name:'Сплошная'},{id:'dashed',name:'Пунктирная'}] as const).map(item => <Choice key={item.id} current={dashStyle === item.id} onClick={() => { setDashStyle(item.id); editor?.setStyleForNextShapes(DefaultDashStyle, item.id) }}>{item.name}</Choice>)}</div></>}
    <span className="popover-label">Цвет</span>
    <div className="popover-swatches">{colors.map(c => <button key={c.id} title={c.id} aria-label={`Цвет ${c.id}`} aria-pressed={color === c.id} className={'swatch ' + (color === c.id ? 'chosen' : '')} style={{ '--swatch': c.hex } as React.CSSProperties} onClick={() => { setColor(c.id); editor?.setStyleForNextShapes(DefaultColorStyle, c.id) }}/>)}</div>
    <span className="popover-label">Толщина</span>
    <div className="size-options">{([{id:'s',name:'Тонкая',dot:4},{id:'m',name:'Средняя',dot:7},{id:'l',name:'Толстая',dot:10}] as const).map(item => <button key={item.id} title={item.name} aria-label={item.name} aria-pressed={size === item.id} className={size === item.id ? 'current' : ''} onClick={() => { setSize(item.id); editor?.setStyleForNextShapes(DefaultSizeStyle, item.id) }}><span style={{ width: item.dot, height: item.dot }}/></button>)}</div>
   </>}
  </div>}
 </nav>
}
