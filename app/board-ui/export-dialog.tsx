'use client'
import { useEffect, useState } from 'react'
import { X } from 'lucide-react'
import type { Editor } from 'tldraw'
import { renderSheet, sheetToPdf, suggestedOrientation, type ExportOrientation, type ExportScope, type ExportSheet } from './export-pdf'

/** Choose what goes on the sheet, see the result, then download it as PDF. */
export function ExportDialog({ editor, title, close }: { editor: Editor; title: string; close: () => void }) {
 const hasSelection = editor.getSelectedShapeIds().length > 0
 const [scope, setScope] = useState<ExportScope>(hasSelection ? 'selection' : 'page')
 const [orientation, setOrientation] = useState<ExportOrientation>(() => suggestedOrientation(editor, hasSelection ? 'selection' : 'page'))
 const [grid, setGrid] = useState(false)
 const [attempt, setAttempt] = useState(0)
 const [sheet, setSheet] = useState<{ value: ExportSheet; preview: string } | null>(null)
 const [state, setState] = useState<'rendering' | 'ready' | 'empty' | 'failed' | 'saving'>('rendering')

 useEffect(() => {
  let cancelled = false
  setState('rendering')
  // A resource that never answers must not keep the dialog waiting forever.
  const timeout = new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timeout')), 30_000))
  void Promise.race([renderSheet(editor, { scope, orientation, grid }), timeout]).then(value => {
   if (cancelled) return
   if (!value) { setSheet(null); setState('empty'); return }
   setSheet({ value, preview: value.canvas.toDataURL('image/jpeg', 0.8) })
   setState('ready')
  }).catch(() => { if (!cancelled) { setSheet(null); setState('failed') } })
  return () => { cancelled = true }
 }, [editor, scope, orientation, grid, attempt])

 useEffect(() => {
  const key = (event: KeyboardEvent) => { if (event.key === 'Escape') close() }
  window.addEventListener('keydown', key)
  return () => window.removeEventListener('keydown', key)
 }, [close])

 const download = async () => {
  if (!sheet) return
  setState('saving')
  try {
   const blob = await sheetToPdf(sheet.value)
   const url = URL.createObjectURL(blob)
   const link = document.createElement('a')
   link.href = url
   link.download = `${title.replace(/[\\/:*?"<>|]+/g, ' ').trim() || 'Доска'}.pdf`
   link.click()
   setTimeout(() => URL.revokeObjectURL(url), 10_000)
   close()
  } catch {
   setState('failed')
  }
 }

 return <div className="modal-backdrop" onClick={close}>
  <section className="share-dialog export-dialog" role="dialog" aria-modal="true" aria-label="Экспорт в PDF" onClick={e => e.stopPropagation()}>
   <div className="formula-heading"><h2>Экспорт в PDF</h2><button aria-label="Закрыть" onClick={close}><X size={18}/></button></div>
   <div className="export-layout">
    <div className="export-options">
     <fieldset>
      <legend>Что сохранить</legend>
      <label><input type="radio" name="export-scope" checked={scope === 'selection'} disabled={!hasSelection} onChange={() => setScope('selection')}/> Выделенное</label>
      <label><input type="radio" name="export-scope" checked={scope === 'page'} onChange={() => setScope('page')}/> Всю страницу доски</label>
     </fieldset>
     <fieldset>
      <legend>Лист A4</legend>
      <label><input type="radio" name="export-orientation" checked={orientation === 'portrait'} onChange={() => setOrientation('portrait')}/> Книжный</label>
      <label><input type="radio" name="export-orientation" checked={orientation === 'landscape'} onChange={() => setOrientation('landscape')}/> Альбомный</label>
     </fieldset>
     <fieldset>
      <legend>Фон</legend>
      <label><input type="checkbox" checked={grid} onChange={event => setGrid(event.target.checked)}/> Сетка в клетку</label>
     </fieldset>
    </div>
    <figure className="export-preview" data-orientation={orientation} aria-busy={state === 'rendering'}>
     {sheet && <img src={sheet.preview} alt="Так будет выглядеть лист PDF"/>}
     {state === 'rendering' && <figcaption role="status">Готовим лист…</figcaption>}
     {state === 'empty' && <figcaption>На доске нет объектов</figcaption>}
    </figure>
   </div>
   {state === 'failed' && <p role="alert">Не удалось подготовить лист. Попробуйте ещё раз.</p>}
   {sheet && sheet.value.missing.length > 0 && state !== 'rendering' && <div role="alert" className="export-missing">
    <p>Не удалось добавить на лист:</p>
    <ul className="leave-files">{sheet.value.missing.map((name, index) => <li key={index}>{name}</li>)}</ul>
   </div>}
   <div className="formula-actions">
    <button onClick={close}>Отмена</button>
    {(state === 'failed' || !!sheet?.value.missing.length) && <button onClick={() => setAttempt(value => value + 1)}>Повторить</button>}
    <button className="primary" disabled={state !== 'ready'} onClick={() => void download()}>{state === 'saving' ? 'Сохранение…' : 'Скачать PDF'}</button>
   </div>
  </section>
 </div>
}
