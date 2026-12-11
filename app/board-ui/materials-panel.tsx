'use client'
import { PanelRightClose, Paperclip, Shapes, Upload } from 'lucide-react'
import { presetGroups, type Preset } from '../physics-presets'

const panelKey = 'physics-board-materials-panel'
/** Narrower screens open the panel over the board; there it is never remembered. */
export const widePanelQuery = '(min-width: 901px)'

/** The panel starts closed. On a wide screen the last choice is kept. */
export function initialPanelOpen(): boolean {
 try {
  return matchMedia(widePanelQuery).matches && localStorage.getItem(panelKey) === 'open'
 } catch {
  return false
 }
}

export function rememberPanel(open: boolean) {
 try {
  if (matchMedia(widePanelQuery).matches) localStorage.setItem(panelKey, open ? 'open' : 'closed')
 } catch { /* The choice applies to this visit only. */ }
}

export function MaterialsPanel({ open, setOpen, addFile, insertPreset }: {
 open: boolean; setOpen: (open: boolean) => void; addFile: () => void; insertPreset: (preset: Preset) => void;
}) {
 if (!open) return <button className="open-panel glass" aria-expanded={false} aria-controls="materials-panel" onClick={() => setOpen(true)}>
  <Paperclip size={17}/> Материалы
 </button>
 return <aside id="materials-panel" className="sidepanel glass" aria-label="Материалы">
  <div className="panel-heading">
   <div><span className="overline">ВАША БИБЛИОТЕКА</span><h2>Материалы</h2></div>
   <button className="icon-btn" title="Закрыть панель" aria-label="Закрыть панель" onClick={() => setOpen(false)}><PanelRightClose size={18}/></button>
  </div>
  <p className="panel-copy">Всё необходимое для занятия<br/>под рукой.</p>
  <button className="upload" onClick={addFile}>
   <span className="upload-icon"><Upload size={19}/></span>
   <strong>Добавить файл</strong>
   <small>Перетащите сюда или выберите</small>
   <span className="formats">PDF, Word, изображения и другие файлы</span>
  </button>
  {presetGroups.map(group => <section key={group.id} className="preset-group" aria-label={group.name}>
   <div className="section-heading"><h3>{group.name}</h3>{group.id === 'quick' && <Shapes size={16}/>}</div>
   {group.id === 'quick' && <p className="section-copy">Нажмите, чтобы добавить на доску</p>}
   <div className="presets">{group.items.map(item => <button key={item.id} aria-label={item.name} title={item.name} onClick={() => insertPreset(item.id)}><span aria-hidden="true">{item.symbol}</span><small>{item.name}</small></button>)}</div>
  </section>)}
  <div className="panel-footer"><span className="tiny-dot"/> Ваше пространство для работы</div>
 </aside>
}
