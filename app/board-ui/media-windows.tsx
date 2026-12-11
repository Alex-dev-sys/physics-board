'use client'
import { FileText, Minus, Pin, PinOff, X } from 'lucide-react'

export type Media = { id:string; scope?:string; name:string; url:string; type:string; minimized:boolean; pinned?:boolean; x:number; y:number; shared?:boolean; path?:string; refreshAt?:number; upload?:'uploading'|'failed' }

/** Floating picture windows and the dock of minimized ones. */
export function MediaWindows({ readonly, media, patch, focus, close, retry, insert }: {
 readonly: boolean
 media: Media[]; patch: (id: string, changes: Partial<Media>) => void; focus: (id: string) => void
 close: (id: string) => void; retry: (item: Media) => void; insert: (item: Media) => void
}) {
 const move = (event: React.PointerEvent<HTMLDivElement>, id: string) => {
  if (event.button !== 0 || (event.target as Element).closest('button')) return
  const header = event.currentTarget
  const bounds = header.parentElement!.getBoundingClientRect()
  const startX = event.clientX, startY = event.clientY
  const pointer = event.pointerId
  header.setPointerCapture(pointer)
  const onMove = (next: PointerEvent) => {
   if (next.pointerId !== pointer) return
   patch(id, {
    x: Math.max(0, Math.min(window.innerWidth - bounds.width, bounds.left + next.clientX - startX)),
    y: Math.max(0, Math.min(window.innerHeight - bounds.height, bounds.top + next.clientY - startY)),
   })
  }
  const end = () => {
   header.removeEventListener('pointermove', onMove)
   header.removeEventListener('lostpointercapture', end)
  }
  header.addEventListener('pointermove', onMove)
  header.addEventListener('lostpointercapture', end)
 }
 return <>
  {media.map(m => <div className="media-window glass" key={m.id}
   onPointerDownCapture={e => { if (!(e.target as HTMLElement).closest('button')) focus(m.id) }}
   onClickCapture={e => { if ((e.target as HTMLElement).closest('button')) focus(m.id) }}
   style={{ '--media-x': m.x + 'px', '--media-y': m.y + 'px', zIndex: m.pinned ? 32 : 30, display: m.minimized ? 'none' : undefined } as React.CSSProperties}>
   <div className="media-header" onPointerDown={e => move(e, m.id)}>
    <FileText size={16}/><strong>{m.name}</strong>
    {m.upload === 'uploading' && <span className="media-upload">Загрузка…</span>}
    {!readonly && m.upload === 'failed' && <button className="retry-upload" onClick={() => retry(m)}>Повторить загрузку</button>}
    <button title={m.pinned ? 'Открепить окно' : 'Закрепить поверх окон'} aria-label={m.pinned ? 'Открепить окно' : 'Закрепить поверх окон'} aria-pressed={!!m.pinned} onClick={() => patch(m.id, { pinned: !m.pinned })}>{m.pinned ? <PinOff size={16}/> : <Pin size={16}/>}</button>
    <button title="Свернуть" onClick={() => patch(m.id, { minimized: true })}><Minus size={16}/></button>
    {!readonly && <button title={m.shared ? 'Закрыть для всех' : 'Закрыть'} onClick={() => close(m.id)}><X size={16}/></button>}
   </div>
   <div className="image-preview"><img src={m.url} alt={m.name}/></div>
   <div className="media-footer">Изображение {!readonly && <button onClick={() => insert(m)}>На доску</button>}</div>
  </div>)}
  {media.some(m => m.minimized) && <div className="dock glass">{media.filter(m => m.minimized).map(m => <button key={m.id} onClick={() => { patch(m.id, { minimized: false }); focus(m.id) }}><FileText size={15}/>{m.name}</button>)}</div>}
 </>
}
