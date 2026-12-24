'use client'
import { useCallback, useEffect, useState } from 'react'
import { X } from 'lucide-react'
import { TldrawImage } from 'tldraw'
import { boardShapeUtils } from '../board-shapes'
import { getRoomMaterialUrl } from '../cloud/rooms'
import { nameLimit, saveBoard } from '../workspace-data'
import {
 deleteVersion, lessonVersionNames, listVersions, moveContents, readVersion, restoreVersion, restoreVersionAsCopy, saveVersion,
 versionContents, type BoardVersion,
} from '../cloud/versions'

type Preview = { version: BoardVersion; snapshot: ReturnType<typeof moveContents>['snapshot']; objects: number }
const time = (value: string) => new Date(value).toLocaleString('ru-RU', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' })

/** The owner's lesson history: save «До урока» / «После урока», preview, restore as a new board or over this one. */
export function VersionsDialog({ room, title, editorPath, close, notify }: { room: string; title: string; editorPath: string; close: () => void; notify: (message: string) => void }) {
 const [versions, setVersions] = useState<BoardVersion[] | null>(null)
 const [revision, setRevision] = useState(0)
 const [preview, setPreview] = useState<Preview | null>(null)
 const [confirming, setConfirming] = useState(false)
 const [busy, setBusy] = useState('')
 const [problem, setProblem] = useState('')
 const [copyLink, setCopyLink] = useState('')

 const load = useCallback(async () => {
  const result = await listVersions(room)
  setVersions(result.versions)
  setRevision(result.revision)
  return result
 }, [room])
 useEffect(() => { void load().catch(error => setProblem(error.message)) }, [load])

 const run = async (label: string, action: () => Promise<void>) => {
  setBusy(label)
  setProblem('')
  try { await action() } catch (error) { setProblem(error instanceof Error ? error.message : 'Не получилось') } finally { setBusy('') }
 }
 const open = (version: BoardVersion) => run('preview', async () => {
  setCopyLink('')
  const { payload } = await readVersion(room, version.id)
  const contents = versionContents(payload, room)
  const snapshot = moveContents(contents, new Map(contents.files.map(path => [path, path]))).snapshot
  // The preview has no room of its own to look the files up in.
  await Promise.all(Object.values(snapshot.store).map(async record => {
   if (record.typeName !== 'asset' || !record.props.src?.startsWith('asset:cloud/')) return
   const url = await getRoomMaterialUrl(room, record.props.src.slice('asset:cloud/'.length)).catch(() => null)
   if (url) record.props.src = url
  }))
  setConfirming(false)
  setPreview({ version, snapshot, objects: Object.values(contents.records).filter(record => record.typeName === 'shape').length })
 })

 return <div className="modal-backdrop" onClick={close}>
  <section className="share-dialog versions-dialog" role="dialog" aria-modal="true" aria-label="История доски" onClick={e => e.stopPropagation()}>
   <div className="formula-heading"><h2>История доски</h2><button aria-label="Закрыть" onClick={close}><X size={18}/></button></div>
   <p>Версия сохраняет доску в том виде, в каком её подтвердило облако. Файлы из сохранённых версий нельзя удалить.</p>
   <div className="formula-actions version-save">
    {lessonVersionNames.map(name => <button key={name} disabled={!!busy} onClick={() => void run('save', async () => {
     await saveVersion(room, name)
     await load()
     notify(`Версия «${name}» сохранена`)
    })}>Сохранить «{name}»</button>)}
   </div>
   {versions === null ? <p role="status">Загрузка…</p> : versions.length === 0 ? <p>Сохранённых версий пока нет.</p> :
    <ul className="version-list">{versions.map(version => <li key={version.id} aria-current={preview?.version.id === version.id}>
     <button className="version-open" disabled={!!busy} onClick={() => void open(version)}>
      <strong>{version.name}</strong>
      <span>{time(version.createdAt)} · {version.byYou ? 'вы' : 'участник'}</span>
     </button>
     <button aria-label={`Удалить версию «${version.name}»`} disabled={!!busy} onClick={() => void run('delete', async () => {
      await deleteVersion(room, version.id)
      if (preview?.version.id === version.id) setPreview(null)
      await load()
     })}>Удалить</button>
    </li>)}</ul>}
   {preview && <div className="version-preview">
    <div className="version-preview-image" aria-label={`Предпросмотр версии «${preview.version.name}»`}>
     <TldrawImage snapshot={preview.snapshot} shapeUtils={boardShapeUtils} background padding={24} darkMode={false}/>
    </div>
    <p>{preview.objects} объектов.</p>
    {copyLink && <p role="status">Новая доска готова: <a href={copyLink} target="_blank" rel="noreferrer">открыть в новой вкладке</a></p>}
    {confirming
     ? <div className="version-confirm" role="alertdialog" aria-label="Восстановить поверх текущей доски">
      <p>Текущая доска заменится этой версией у всех участников. Перед этим она сохранится как «Перед восстановлением». Правки, которые участники ещё не отправили, будут объединены с восстановленной доской.</p>
      <div className="formula-actions">
       <button onClick={() => setConfirming(false)}>Отмена</button>
       <button className="primary" disabled={!!busy} onClick={() => void run('restore', async () => {
        try {
         await restoreVersion(room, preview.version.id, revision)
         notify(`Доска восстановлена из версии «${preview.version.name}»`)
         close()
        } catch (error) {
         // New edits arrived: show the fresh list and keep the preview for another look.
         await load().catch(() => {})
         setConfirming(false)
         throw error
        }
       })}>Восстановить здесь</button>
      </div>
     </div>
     : <div className="formula-actions">
      <button disabled={!!busy} onClick={() => setConfirming(true)}>Восстановить поверх…</button>
      <button className="primary" disabled={!!busy} onClick={() => void run('copy', async () => {
       const { token, missing } = await restoreVersionAsCopy(room, preview.version.id)
       // The list of boards keeps the new room even if this dialog was closed meanwhile.
       saveBoard({ id: token, kind: 'cloud', title: `${title} — ${preview.version.name}`.slice(0, nameLimit), openedAt: Date.now() })
       setCopyLink(`${location.origin}${editorPath}#cloud=${token}`)
       notify(missing.length ? 'Новая доска создана без файлов: ' + missing.join(', ') : 'Версия восстановлена в новую доску')
      })}>{busy === 'copy' ? 'Копирование…' : 'Восстановить в новую доску'}</button>
     </div>}
   </div>}
   {busy && busy !== 'copy' && <p role="status">Подождите…</p>}
   {problem && <p role="alert">{problem}</p>}
  </section>
 </div>
}
