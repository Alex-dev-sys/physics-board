'use client'

import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type PointerEvent } from 'react'
import { createPortal } from 'react-dom'
import { ChevronLeft, ChevronRight, Copy, Download, Eye, File as FileIcon, FileText, Link2, LoaderCircle, MoreHorizontal, PanelTop, Scan, Trash2, X } from 'lucide-react'
import type { PDFDocumentProxy, RenderTask } from 'pdfjs-dist'
import { AssetRecordType, BaseBoxShapeUtil, createShapeId, HTMLContainer, Rectangle2d, useEditor, useValue, type Editor, type SvgExportContext, type VecLike } from 'tldraw'
import { createFileAsset, isDocxAsset, isFileAsset, isPdfAsset, isPdfFile, pdfMimeType, pdfWidth, type PdfShape } from './pdf-assets'
import { pdfCardHeight, pdfShapeProps } from './pdf-schema.mjs'
import { fileBookmark, memberRoom, roomToken } from './workspace-data'
import { pendingUploads, subscribeUploads, trackUpload } from './pending-uploads'
import { WordPages, maxWordBytes, wordTimeout, wordViewerPath } from './word-pages'
import { freeScreenArea } from './board-ui/free-area'

function displayHeight({ h, compact }: PdfShape['props']) {
 return compact || !h ? pdfCardHeight : h
}

export class PdfShapeUtil extends BaseBoxShapeUtil<PdfShape> {
 static override type = 'pdf' as const
 static override props = pdfShapeProps

 getDefaultProps(): PdfShape['props'] {
  return { w: pdfWidth, h: 0, assetId: AssetRecordType.createId('pdf'), page: 1, compact: false }
 }

 override isAspectRatioLocked() { return true }
 override canResize(shape: PdfShape) { return !shape.props.compact && shape.props.h > 0 }
 override hideSelectionBoundsBg(shape: PdfShape) { return !shape.props.h }
 override hideSelectionBoundsFg(shape: PdfShape) { return !shape.props.h }
 override getGeometry(shape: PdfShape) {
  return new Rectangle2d({ width: shape.props.w, height: displayHeight(shape.props), isFilled: true })
 }
 override getText(shape: PdfShape) {
  const asset = this.editor.getAsset(shape.props.assetId)
  return isFileAsset(asset) ? asset.props.title : ''
 }
 override onDoubleClick(shape: PdfShape) {
  const asset = this.editor.getAsset(shape.props.assetId)
  if (!isPdfAsset(asset) && !(isDocxAsset(asset) && asset?.props.src)) {
   window.dispatchEvent(new CustomEvent(openFileEvent, { detail: shape.id }))
   return { id: shape.id, type: 'pdf' as const }
  }
  if (this.editor.getIsReadonly()) return { id: shape.id, type: 'pdf' as const }
  return { id: shape.id, type: 'pdf' as const, props: viewMode(shape, !shape.props.compact, isDocxAsset(asset)) }
 }
 override indicator(shape: PdfShape) {
  return shape.props.h ? <rect width={shape.props.w} height={displayHeight(shape.props)} rx={shape.props.compact ? 14 : 0}/> : null
 }
 component(shape: PdfShape) { return <FileOnBoard shape={shape}/> }

 /** Expanded documents export the current page, collapsed files export as cards. */
 override async toSvg(shape: PdfShape, ctx: SvgExportContext) {
  const asset = this.editor.getAsset(shape.props.assetId)
  const { w, compact, h } = shape.props
  const name = isFileAsset(asset) ? asset.props.title : 'Файл'
  const missing = (note: string) => { exportProblems?.push(name); return <FileCardSvg w={w} h={displayHeight(shape.props)} name={name} note={note}/> }
  if (!asset || asset.meta.uploadFailed || !asset.props.src) return missing('Файл недоступен')
  const word = isDocxAsset(asset)
  if ((!isPdfAsset(asset) && !word) || compact || !h) return <FileCardSvg w={w} h={displayHeight(shape.props)} name={name}/>
  try {
   if (word) {
    const doc = await new WordPages().open(await readAsset(this.editor, asset.id))
    try {
     const canvas = document.createElement('canvas')
     const ratio = drawWordPage(canvas, await doc.page(Math.max(1, Math.min(shape.props.page, doc.numPages))))
     const width = Math.min(w, h / ratio), height = width * ratio
     return <image href={canvas.toDataURL('image/png')} x={(w-width)/2} y={(h-height)/2} width={width} height={height}/>
    } finally { doc.destroy() }
   }
   let task: { destroy: () => Promise<void> } | undefined
   const doc = await openPdf(this.editor, asset.id, loading => { task = loading })
   try {
    const page = await doc.getPage(Math.max(1, Math.min(shape.props.page, doc.numPages)))
    const original = page.getViewport({ scale: 1 })
    const ratio = original.height / original.width
    const pageWidth = Math.min(w, h / ratio), pageHeight = pageWidth * ratio
    const scale = Math.min(4096 / Math.max(original.width, original.height), pageWidth * 2.5 * Math.max(1, ctx.scale) / original.width)
    const viewport = page.getViewport({ scale })
    const canvas = document.createElement('canvas')
    canvas.width = Math.ceil(viewport.width)
    canvas.height = Math.ceil(viewport.height)
    await page.render({ canvas, viewport }).promise
    const href = canvas.toDataURL('image/png')
    const x = (w - pageWidth) / 2, y = (h - pageHeight) / 2
    return <g>
     <rect x={x} y={y} width={pageWidth} height={pageHeight} fill="#ffffff"/>
     <image href={href} x={x} y={y} width={pageWidth} height={pageHeight} preserveAspectRatio="none"/>
    </g>
   } finally {
    void task?.destroy().catch(() => {})
   }
  } catch {
   return missing(word ? 'Не удалось открыть Word' : 'Не удалось открыть PDF')
  }
 }
}

export const pdfShapeUtils = [PdfShapeUtil]
const openFileEvent = 'board-file-open'
export const FileUploadScope = createContext('board')

function viewMode(shape: PdfShape, compact: boolean, word: boolean) {
 // Old Word cards persisted only the height of their title bar.
 return word && !compact && shape.props.h === pdfCardHeight ? { compact, h: 0 } : { compact }
}

function drawWordPage(canvas: HTMLCanvasElement, bitmap: ImageBitmap) {
 try {
  canvas.width = bitmap.width
  canvas.height = bitmap.height
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0)
  return bitmap.height / bitmap.width
 } finally { bitmap.close() }
}

/** PDFs and Word documents open as pages. Other files are download cards. */
export async function addFileToBoard(editor: Editor, file: File, center: VecLike, scope = 'board') {
 const pdf = isPdfFile(file)
 const asset = createFileAsset(file)
 const id = createShapeId()
 let w = Math.min(pdfWidth, editor.getViewportPageBounds().width * 0.72)
 if (isDocxAsset(asset)) {
  const free = freeScreenArea(editor)
  // Fit an A4 page and leave room for the page controls at the current zoom.
  w = Math.max(100, Math.min(600, free.right - free.left - 20, (free.bottom - free.top - 56) / Math.SQRT2)) / editor.getZoomLevel()
 }
 editor.markHistoryStoppingPoint(pdf ? 'Добавить PDF' : isDocxAsset(asset) ? 'Добавить Word' : 'Добавить файл')
 editor.run(() => {
  editor.createAssets([asset])
  editor.createShape<PdfShape>({
   id, type: 'pdf', x: center.x - w / 2, y: center.y - pdfCardHeight / 2,
   props: pdf || isDocxAsset(asset) ? { w, assetId: asset.id } : { w, assetId: asset.id, h: pdfCardHeight, compact: true },
  })
  editor.setCurrentTool('select').select(id)
 })
 if (!editor.getShape(id)) return
 await uploadCard(editor, asset, file, scope)
}

async function uploadCard(editor: Editor, asset: ReturnType<typeof createFileAsset>, file: File, scope: string) {
 // Another participant may have attached the file again while this upload was running.
 const needsFile = () => !editor.isDisposed && !!editor.getAsset(asset.id) && !editor.getAsset(asset.id)!.props.src
 // The upload counts as pending until the file's address is on the board.
 const upload = (async () => {
  try {
   const source = !isPdfAsset(asset) || file.type === pdfMimeType ? file : new File([file], file.name, { type: pdfMimeType })
   const { src } = await editor.uploadAsset(asset, source)
   if (needsFile()) editor.updateAssets([{ ...asset, props: { ...asset.props, src } }])
  } catch {
   if (needsFile()) editor.updateAssets([{ ...asset, meta: { ...asset.meta, uploadFailed: true } }])
   throw new Error(`Не удалось загрузить «${file.name}»`)
  }
 })()
 trackUpload({ id: asset.id, name: file.name, scope }, upload)
 await upload
}

type Area = { x: number; y: number; w: number; h: number }

async function readAsset(editor: Editor, assetId: PdfShape['props']['assetId']): Promise<Blob> {
 const url = await editor.resolveAssetUrl(assetId, { shouldResolveToOriginal: true })
 const response = url && await fetch(url)
 if (!response || !response.ok) throw new Error()
 return response.blob()
}

async function downloadAsset(editor: Editor, assetId: PdfShape['props']['assetId'], name: string) {
 const objectUrl = URL.createObjectURL(await readAsset(editor, assetId))
 const link = document.createElement('a')
 link.href = objectUrl
 link.download = name
 link.click()
 setTimeout(() => URL.revokeObjectURL(objectUrl), 1000)
}

function bookmarkTitle(kind: string) {
 const membersOnly = typeof location !== 'undefined' && (roomToken(location.hash) || memberRoom(location.hash))
 return 'Копировать ссылку на ' + kind + (membersOnly ? ' для участников доски' : '')
}

async function copyShapeLink(editor: Editor, id: PdfShape['id'], scope: string) {
 const url = editor.createDeepLink({ to: { type: 'shapes', shapeIds: [id] }, param: 'pdf' })
 const link = fileBookmark(url, scope)
 await navigator.clipboard.writeText(link)
 return link.includes('#member=') ? 'Ссылка скопирована. Доступна только участникам доски.' : 'Ссылка скопирована'
}

function FileOnBoard({ shape }: { shape: PdfShape }) {
 const editor = useEditor()
 const other = useValue('board file kind', () => {
  const asset = editor.getAsset(shape.props.assetId)
  return isFileAsset(asset) && (!asset.props.src || !!asset.meta.uploadFailed || (!isDocxAsset(asset) && !isPdfAsset(asset)))
 }, [editor, shape.props.assetId])
 return other ? <OtherFileOnBoard shape={shape}/> : <DocumentOnBoard shape={shape}/>
}

function formatSize(bytes: unknown) {
 if (typeof bytes !== 'number' || !Number.isFinite(bytes)) return ''
 if (bytes < 1024) return `${bytes} Б`
 if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} КБ`
 return `${(bytes / 1024 / 1024).toFixed(1).replace('.', ',')} МБ`
}

function OtherFileOnBoard({ shape }: { shape: PdfShape }) {
 const editor = useEditor()
 const scope = useContext(FileUploadScope)
 const { id, props: { assetId, w } } = shape
 const asset = useValue('file asset', () => editor.getAsset(assetId), [editor, assetId])
 const selected = useValue('file selection', () => editor.getOnlySelectedShapeId() === id && editor.getCurrentToolId() === 'select', [editor, id])
 const [message, setMessage] = useState('')
 const file = isFileAsset(asset) ? asset : null
 const name = file?.props.title || 'Файл'
 const extension = (/\.([a-z0-9]{1,5})$/i.exec(name)?.[1] ?? 'файл').toUpperCase()
 const canPreview = isDocxAsset(asset)
 const pending = useSyncExternalStore(subscribeUploads, () => pendingUploads().some(item => item.id === assetId), () => false)
 const failed = !!file && (!!file.meta.uploadFailed || (!file.props.src && !pending))
 const status = !file ? 'Файл недоступен' : failed ? 'Не удалось загрузить файл' : !file.props.src ? 'Загружается…' : ''
 const retry = async (source: File) => {
  if (editor.isDisposed || editor.getIsReadonly() || !failed || editor.getAsset(assetId)?.props.src || pendingUploads().some(item => item.id === assetId)) return
  if (isPdfFile(source) !== isPdfAsset(file) || source.type.startsWith('image/') || (canPreview && !/\.docx$/i.test(source.name))) {
   setMessage(canPreview ? 'Выберите документ DOCX' : 'Выберите файл того же типа')
   return
  }
  setMessage('')
  const replacement = { ...createFileAsset(source), id: assetId }
  editor.updateAssets([replacement])
  try {
   await uploadCard(editor, replacement, source, scope)
   if (!editor.isDisposed && (isDocxAsset(replacement) || isPdfAsset(replacement)) && editor.getShape(id)) {
    editor.updateShape<PdfShape>({ id, type: 'pdf', props: viewMode(shape, false, isDocxAsset(replacement)) })
   }
  }
  catch { setMessage('Загрузка не удалась. Проверьте соединение и размер файла.') }
 }
 const open = () => { if (file?.props.src) void download() }
 const download = async () => {
  try {
   await downloadAsset(editor, assetId, name)
  } catch {
   setMessage('Не удалось скачать файл')
  }
 }
 const openRef = useRef(open)
 openRef.current = open
 useEffect(() => {
  const onOpen = (event: Event) => { if ((event as CustomEvent).detail === id) openRef.current() }
  window.addEventListener(openFileEvent, onOpen)
  return () => window.removeEventListener(openFileEvent, onOpen)
 }, [id])
 useEffect(() => setMessage(''), [selected])

 return <HTMLContainer className="board-pdf" aria-label={name} style={{ width: w, height: pdfCardHeight }}>
  <div className="board-pdf-card" role={status ? 'status' : undefined}>
   <span className="board-pdf-file" aria-hidden="true"><FileIcon size={35}/><b className={canPreview ? 'is-word' : 'is-other'}>{extension}</b></span>
   <div className="board-pdf-card-copy"><strong title={name}>{name}</strong><span>{status || [formatSize(file?.meta.size), 'Дважды нажмите, чтобы скачать'].filter(Boolean).join(' · ')}</span></div>
   {status === 'Загружается…' && <LoaderCircle className="board-pdf-spinner" size={20} aria-hidden="true"/>}
  </div>
  {selected && <FileToolbar shapeId={id} name={name} canDownload={!!file?.props.src} message={message}
   retry={failed ? retry : undefined}
   download={() => void download()}
   copyLink={() => void copyShapeLink(editor, id, scope).then(setMessage, () => setMessage('Не удалось скопировать ссылку'))}
   duplicate={() => editor.duplicateShapes([id], { x: 24, y: 24 })} remove={() => editor.deleteShapes([id])}/>}
 </HTMLContainer>
}

function useToolbarPosition(shapeId: PdfShape['id'], compact: boolean, word = false) {
 const editor = useEditor()
 return useValue('board file toolbar position', () => {
  const bounds = editor.getShapePageBounds(shapeId)
  if (!bounds || !bounds.collides(editor.getViewportPageBounds())) return null
  const point = editor.pageToViewport({ x: bounds.center.x, y: bounds.minY })
  const viewport = editor.getViewportScreenBounds()
  const margin = Math.min(566, viewport.w - 24) / 2 + 12
  const above = viewport.w <= 580 ? 78 : 50
  const offset = compact || (word && point.y >= 78 + above) ? -above : 10
  return {
   left: Math.max(margin, Math.min(viewport.w - margin, point.x)),
   top: Math.max(78, Math.min(viewport.h - 90, point.y + offset)),
  }
 }, [editor, shapeId, compact, word])
}

function FileToolbar({ shapeId, name, canDownload, message, download, copyLink, duplicate, remove, retry }: {
 shapeId: PdfShape['id']; name: string; canDownload: boolean; message: string;
 download: () => void; copyLink: () => void; duplicate: () => void; remove: () => void;
 retry?: (source: File) => Promise<void>
}) {
 const editor = useEditor()
 const picker = useRef<HTMLInputElement>(null)
 const readonly = useValue('file read only', () => editor.getIsReadonly(), [editor])
 const position = useToolbarPosition(shapeId, true)
 if (!position) return null
 return createPortal(<div className="board-pdf-controls" style={position} onPointerDown={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()}>
  <div className="board-pdf-toolbar" role="toolbar" aria-label={`Действия с ${name}`}>
   <span className="board-pdf-title" title={name}>{name}</span>
   <div className="board-pdf-tools">
    <button title="Скачать файл" disabled={!canDownload} onClick={download}><Download size={18}/></button>
    <button title={bookmarkTitle('файл')} disabled={!canDownload} onClick={copyLink}><Link2 size={18}/></button>
    <button title="Дублировать" disabled={readonly} onClick={duplicate}><Copy size={17}/></button>
    <button title="Удалить файл" disabled={readonly} onClick={remove}><Trash2 size={17}/></button>
   </div>
  </div>
  {retry && !readonly && <div className="board-pdf-action">
   <input type="file" hidden ref={picker} accept={/\.docx$/i.test(name) ? '.docx' : undefined} onChange={event => {
    const source = event.target.files?.[0]
    event.target.value = ''
    if (source) void retry(source)
   }}/>
   <button onClick={() => picker.current?.click()}>Выбрать файл заново</button>
  </div>}
  {message && <span className="board-pdf-action" role="status">{message}</span>}
 </div>, editor.getContainer())
}

type PreviewFailure = 'invalid' | 'too-large' | 'timeout' | 'read'
const previewMessages: Record<PreviewFailure, string> = {
 invalid: 'Не удалось открыть документ. Скачайте файл, чтобы посмотреть его.',
 'too-large': 'Документ слишком большой для просмотра на доске. Скачайте файл.',
 timeout: 'Документ открывается слишком долго. Скачайте файл, чтобы посмотреть его.',
 read: 'Не удалось прочитать файл. Скачайте его или повторите позже.',
}

/**
 * Word documents are rendered in a sandboxed frame on an opaque origin. The
 * frame gets only the file's bytes; downloading and closing stay on the board.
 */
function DocxPreview({ editor, assetId, name, download, close }: {
 editor: Editor; assetId: PdfShape['props']['assetId']; name: string; download: () => void; close: () => void;
}) {
 const dialog = useRef<HTMLDivElement>(null)
 const frame = useRef<HTMLIFrameElement>(null)
 const frameReady = useRef<() => void>(() => {})
 const [state, setState] = useState<'loading' | 'ready' | PreviewFailure>('loading')
 const closeRef = useRef(close)
 closeRef.current = close
 useEffect(() => {
  const element = dialog.current
  if (!element) return
  element.focus()
  // The board's shortcuts listen on the document; keep keys such as Delete inside the dialog.
  const onKey = (event: KeyboardEvent) => {
   event.stopPropagation()
   if (event.key === 'Escape') closeRef.current()
  }
  element.addEventListener('keydown', onKey)
  return () => element.removeEventListener('keydown', onKey)
 }, [])
 useEffect(() => {
  let settled = false
  let bytes: ArrayBuffer | null = null
  let ready = false
  let delivered = false
  const finish = (next: 'ready' | PreviewFailure) => {
   if (settled) return
   settled = true
   clearTimeout(timer)
   setState(next)
  }
  const timer = setTimeout(() => finish('timeout'), wordTimeout)
  const deliver = () => {
   const target = frame.current?.contentWindow
   if (settled || delivered || !ready || !bytes || !target) return
   delivered = true
   // The frame's origin is opaque, so it cannot be named as the target.
   target.postMessage({ type: 'render', bytes }, '*', [bytes])
   bytes = null
  }
  frameReady.current = () => { ready = true; deliver() }
  const onMessage = (event: MessageEvent) => {
   if (!frame.current || event.source !== frame.current.contentWindow) return
   const data = event.data as { type?: unknown; reason?: unknown } | null
   if (data?.type === 'ready') frameReady.current()
   else if (data?.type === 'close') closeRef.current()
   else if (data?.type === 'rendered') finish('ready')
   else if (data?.type === 'failed') finish(data.reason === 'too-large' ? 'too-large' : 'invalid')
  }
  window.addEventListener('message', onMessage)
  void (async () => {
   try {
    const blob = await readAsset(editor, assetId)
    if (blob.size > maxWordBytes) return finish('too-large')
    bytes = await blob.arrayBuffer()
    deliver()
   } catch {
    finish('read')
   }
  })()
  return () => {
   settled = true
   clearTimeout(timer)
   frameReady.current = () => {}
   window.removeEventListener('message', onMessage)
  }
 }, [editor, assetId])
 const failed = state !== 'loading' && state !== 'ready'
 return createPortal(<div className="board-file-preview" onPointerDown={event => { event.stopPropagation(); if (event.target === event.currentTarget) close() }} onWheel={event => event.stopPropagation()}>
  <div className="board-file-preview-window" role="dialog" aria-modal="true" aria-label={name} tabIndex={-1} ref={dialog}>
   <header>
    <strong title={name}>{name}</strong>
    <button title="Скачать файл" onClick={download}><Download size={18}/></button>
    <button title="Закрыть" onClick={close}><X size={18}/></button>
   </header>
   {state === 'loading' && <p role="status">Документ открывается…</p>}
   {failed && <div className="board-file-preview-failure" role="alert">
    <p>{previewMessages[state]}</p>
    <button onClick={download}><Download size={16}/> Скачать файл</button>
   </div>}
   {/* Removing the frame on failure or timeout also stops its work. */}
   {!failed && <iframe ref={frame} className="board-file-preview-frame" title={`Содержимое: ${name}`} src={wordViewerPath}
    sandbox="allow-scripts" referrerPolicy="no-referrer" onLoad={() => frameReady.current()} data-state={state}/>}
  </div>
 </div>, document.body)
}

/**
 * Read the whole file once and open it. Room files use signed URLs that expire
 * after an hour, and later pages would otherwise be fetched on demand.
 */
async function openPdf(editor: Editor, assetId: PdfShape['props']['assetId'], started?: (task: { destroy: () => Promise<void> }) => void) {
 const [url, library] = await Promise.all([editor.resolveAssetUrl(assetId, { shouldResolveToOriginal: true }), import('pdfjs-dist')])
 if (!url) throw new Error('Файл недоступен')
 const response = await fetch(url)
 if (!response.ok) throw new Error('Файл недоступен')
 const data = new Uint8Array(await response.arrayBuffer())
 library.GlobalWorkerOptions.workerSrc = '/pdf.worker.min.mjs'
 const assets = (folder: string) => new URL(`/pdfjs/${folder}/`, location.origin).href
 const loading = library.getDocument({
  data,
  wasmUrl: assets('wasm'),
  cMapUrl: assets('cmaps'),
  cMapPacked: true,
  standardFontDataUrl: assets('standard_fonts'),
  iccUrl: assets('iccs'),
 })
 started?.(loading)
 return loading.promise
}

/** Problems met while drawing files for an export; the export collects and lists them. */
let exportProblems: string[] | null = null
export function collectExportProblems<T>(run: () => Promise<T>): Promise<{ result: T; problems: string[] }> {
 const problems: string[] = []
 exportProblems = problems
 return run().then(result => ({ result, problems })).finally(() => { if (exportProblems === problems) exportProblems = null })
}

/** The file card drawn in exports: a rounded frame with the file name. */
function FileCardSvg({ w, h, name, note }: { w: number; h: number; name: string; note?: string }) {
 const shown = name.length > 42 ? name.slice(0, 40) + '…' : name
 return <g>
  <rect width={w} height={h} rx={14} fill="#ffffff" stroke="#c9ced8" strokeWidth={1.5}/>
  <rect x={16} y={h / 2 - 18} width={28} height={36} rx={4} fill="#eef1f6" stroke="#8a93a3"/>
  <text x={58} y={note ? h / 2 - 4 : h / 2} dominantBaseline="middle" fontSize={16} fontWeight={600} fill="#1f2430" fontFamily="sans-serif">{shown}</text>
  {note && <text x={58} y={h / 2 + 16} dominantBaseline="middle" fontSize={12} fill="#b42318" fontFamily="sans-serif">{note}</text>}
 </g>
}

type BoardDocument = PDFDocumentProxy | WordPages

function DocumentOnBoard({ shape }: { shape: PdfShape }) {
 const scope = useContext(FileUploadScope)
 const editor = useEditor()
 const { id, props: { assetId, compact, h, w } } = shape
 const asset = useValue('PDF asset', () => editor.getAsset(assetId), [editor, assetId])
 const selected = useValue('PDF selection', () => editor.getOnlySelectedShapeId() === id && editor.getCurrentToolId() === 'select', [editor, id])
 const [doc, setDoc] = useState<BoardDocument | null>(null)
 const [rendered, setRendered] = useState<{ doc: BoardDocument; page: number; ratio: number } | null>(null)
 const [previewing, setPreviewing] = useState(false)
 const [error, setError] = useState('')
 const [actionMessage, setActionMessage] = useState('')
 const [attempt, setAttempt] = useState(0)
 const [cropping, setCropping] = useState(false)
 const [area, setArea] = useState<Area | null>(null)
 const [busy, setBusy] = useState(false)
 const canvas = useRef<HTMLCanvasElement>(null)
 const currentRender = useRef<RenderTask | null>(null)
 const start = useRef<{ x: number; y: number } | null>(null)
 const word = isDocxAsset(asset)
 const wordSource = useRef<HTMLCanvasElement | null>(null)
 const displayPixels = useValue('Word display pixels', () => word
  ? Math.ceil(w * editor.getZoomLevel() * Math.max(1.5, window.devicePixelRatio) / 64) * 64 : 0, [word, w, editor])
 const file = isFileAsset(asset) ? asset : null
 const kind = word ? 'Word' : 'PDF'
 const name = file?.props.title || kind
 const page = Math.max(1, Math.min(shape.props.page, doc?.numPages ?? shape.props.page))
 const ready = !!doc && rendered?.doc === doc && rendered.page === page
 const readonly = useValue('document read only', () => editor.getIsReadonly(), [editor])
 // A viewer cannot store the page height, so an unmeasured document stays a card that can be downloaded.
 const omitted = doc instanceof WordPages ? doc.omitted : 0
 const status = error || (file?.meta.uploadFailed ? 'Не удалось загрузить ' + kind : !file ? 'Файл недоступен' : !h && !readonly || !doc ? 'Обрабатывается…' : '')

 // A large texture scaled down by the board can lose thin strokes. Filter it
 // at display resolution, keeping the original pixels for crops and zoom.
 useLayoutEffect(() => {
  const target = canvas.current, source = wordSource.current
  if (!word || !target || !source || !ready || compact) return
  target.width = Math.min(source.width, Math.max(64, displayPixels))
  target.height = Math.round(target.width * source.height / source.width)
  const context = target.getContext('2d')!
  context.imageSmoothingQuality = 'high'
  context.drawImage(source, 0, 0, target.width, target.height)
 }, [word, ready, rendered, displayPixels, compact])

 useEffect(() => {
  let disposed = false
  let task: { destroy: () => Promise<void> | void } | undefined
  setDoc(null)
  setRendered(null)
  setError('')
  if (!file?.props.src) return
  void (async () => {
   try {
    if (word) {
     const pages = new WordPages()
     task = pages
     const blob = await readAsset(editor, assetId)
     if (disposed) return
     await pages.open(blob)
     if (!disposed) setDoc(pages)
    } else {
     const pdf = await openPdf(editor, assetId, loading => { task = loading; if (disposed) void loading.destroy().catch(() => {}) })
     if (!disposed) setDoc(pdf)
    }
   } catch {
    if (!disposed) setError('Не удалось открыть ' + kind)
   }
  })()
  return () => { disposed = true; void Promise.resolve(task?.destroy()).catch(() => {}) }
 }, [editor, assetId, file?.props.src, attempt, word, kind])

 useEffect(() => {
  setArea(null)
  setCropping(false)
  setActionMessage('')
 }, [selected, page, compact])

 useEffect(() => {
  if (!error) return
  const retry = () => setAttempt(value => value + 1)
  window.addEventListener('online', retry)
  return () => window.removeEventListener('online', retry)
 }, [error])

 useEffect(() => {
  if (!doc || !canvas.current || (compact && editor.getShape<PdfShape>(id)?.props.h)) return
  let disposed = false
  let render: RenderTask | undefined
  const target = canvas.current
  const previous = currentRender.current
  setRendered(null)
  setError('')
  void (async () => {
   try {
    if (previous) await previous.promise.catch(() => {})
    if (disposed) return
    let ratio: number
    if (doc instanceof WordPages) {
     const bitmap = await doc.page(page)
     if (disposed) { bitmap.close(); return }
     wordSource.current ??= document.createElement('canvas')
     ratio = drawWordPage(wordSource.current, bitmap)
    } else {
     const pdfPage = await doc.getPage(page)
     if (disposed) return
     const original = pdfPage.getViewport({ scale: 1 })
     // Bound both decoded memory and the PNG used by the board's image tool.
     const scale = Math.min(2, Math.sqrt(2_000_000 / (original.width * original.height)), 4096 / Math.max(original.width, original.height))
     const viewport = pdfPage.getViewport({ scale })
     target.width = Math.max(1, Math.ceil(viewport.width))
     target.height = Math.max(1, Math.ceil(viewport.height))
     render = pdfPage.render({ canvas: target, viewport })
     currentRender.current = render
     await render.promise
     if (disposed) return
     ratio = original.height / original.width
    }
    const current = editor.getShape<PdfShape>(id)
    if (current && !current.props.h && !editor.getIsReadonly()) {
     const height = current.props.w * ratio
     editor.run(() => editor.updateShape<PdfShape>({ id, type: 'pdf', y: current.y + (pdfCardHeight - height) / 2, props: { h: height } }), { history: 'ignore' })
    }
    setRendered({ doc, page, ratio })
   } catch {
    if (!disposed) setError('Не удалось отобразить страницу')
   } finally {
    if (currentRender.current === render) currentRender.current = null
   }
  })()
  return () => { disposed = true; render?.cancel() }
 }, [editor, id, doc, page, compact])

 const update = (props: Partial<PdfShape['props']>) => editor.updateShape<PdfShape>({ id, type: 'pdf', props })
 const pageWidth = ready ? Math.min(w, h / rendered.ratio) : w
 const pageHeight = ready ? pageWidth * rendered.ratio : h
 const point = (event: PointerEvent) => {
  const local = editor.getPointInShapeSpace(shape, editor.screenToPage({ x: event.clientX, y: event.clientY }))
  return {
   x: Math.max(0, Math.min(pageWidth, local.x - (w - pageWidth) / 2)),
   y: Math.max(0, Math.min(pageHeight, local.y - (h - pageHeight) / 2)),
  }
 }
 const exportImage = async (crop?: Area) => {
  const source = word ? wordSource.current : canvas.current
  if (!ready || !source || busy) return
  setBusy(true)
  try {
   let image = source
   if (crop) {
    const sx = source.width / pageWidth, sy = source.height / pageHeight
    image = document.createElement('canvas')
    image.width = Math.max(1, Math.round(crop.w * sx))
    image.height = Math.max(1, Math.round(crop.h * sy))
    image.getContext('2d')?.drawImage(source, crop.x * sx, crop.y * sy, crop.w * sx, crop.h * sy, 0, 0, image.width, image.height)
   }
   const blob = await new Promise<Blob | null>(resolve => image.toBlob(resolve, 'image/png'))
   if (!blob) throw new Error()
   const bounds = editor.getShapePageBounds(id)
   const position = bounds ? { x: bounds.maxX + pageWidth / 2 + 24, y: bounds.center.y } : undefined
   await editor.putExternalContent({ type: 'files', files: [new File([blob], 'Страница ' + kind + '.png', { type: 'image/png' })], point: position })
   setCropping(false)
   setArea(null)
  } catch {
   setActionMessage('Не удалось добавить изображение')
  } finally {
   setBusy(false)
  }
 }
 const download = async () => {
  try {
   await downloadAsset(editor, assetId, name)
  } catch {
   setActionMessage('Не удалось скачать ' + kind)
  }
 }
 const copyLink = async () => {
  try {
   setActionMessage(await copyShapeLink(editor, id, scope))
  } catch {
   setActionMessage('Не удалось скопировать ссылку')
  }
 }

 return <HTMLContainer className="board-pdf" aria-label={name} style={{ width: w, height: displayHeight(shape.props) }}>
  {(compact || !h) && <div className="board-pdf-card" role={status ? 'status' : undefined}>
   <span className="board-pdf-file" aria-hidden="true"><FileIcon size={35}/><b className={word ? 'is-word' : undefined}>{word ? 'DOCX' : 'PDF'}</b></span>
   <div className="board-pdf-card-copy"><strong title={name}>{name}</strong><span>{status || (doc ? `${page} / ${doc.numPages}` : 'Обрабатывается…')}</span></div>
   {status === 'Обрабатывается…' || (!status && !doc) ? <LoaderCircle className="board-pdf-spinner" size={20} aria-hidden="true"/> : null}
  </div>}
  <div className="board-pdf-paper" hidden={compact || !h} aria-busy={!ready}>
   {!ready && !compact && h > 0 && <span role="status">{status || 'Страница загружается…'}</span>}
   <div className={`board-pdf-sheet${cropping && ready ? ' is-cropping' : ''}`} style={{ width: pageWidth, height: pageHeight }}
    onPointerDown={event => {
     if (!cropping || !ready || event.button !== 0) return
     event.stopPropagation()
     event.currentTarget.setPointerCapture(event.pointerId)
     start.current = point(event)
     setArea(null)
    }} onPointerMove={event => {
     if (!start.current) return
     event.stopPropagation()
     const p = point(event), origin = start.current
     setArea({ x: Math.min(p.x, origin.x), y: Math.min(p.y, origin.y), w: Math.abs(p.x - origin.x), h: Math.abs(p.y - origin.y) })
    }} onLostPointerCapture={() => { start.current = null }}>
    <canvas ref={canvas} className="board-pdf-canvas" aria-label={`${name}, страница ${page}`}/>
    {cropping && area && <div className="board-pdf-crop" style={{ left: area.x, top: area.y, width: area.w, height: area.h }}/>}
   </div>
  </div>
  {selected && ready && !compact && !shape.isLocked && <div className="board-pdf-handles" aria-hidden="true"><i/><i/><i/><i/></div>}
  {selected && (h > 0 || readonly && !!doc || status !== 'Обрабатывается…' && !!status) && <PdfToolbar shapeId={id} name={name} compact={compact} page={page} pages={doc?.numPages} ready={ready && !compact} busy={busy}
   cropping={cropping} canCrop={!!area && area.w > 5 && area.h > 5} message={actionMessage || (omitted ? `Не показаны рисунки и диаграммы: ${omitted}. Скачайте оригинал, чтобы увидеть их.` : '')}
   canDownload={!!file?.props.src} retry={error ? () => setAttempt(value => value + 1) : undefined}
   openWord={word ? () => setPreviewing(true) : undefined}
   setCompact={value => update(viewMode(shape, value, word))} goToPage={value => update({ page: value })} exportImage={() => void exportImage()}
   toggleCrop={() => { setCropping(!cropping); setArea(null) }} exportCrop={() => { if (area) void exportImage(area) }}
   download={() => void download()} copyLink={() => void copyLink()} duplicate={() => editor.duplicateShapes([id], { x: 24, y: 24 })} remove={() => editor.deleteShapes([id])}/>}
  {word && previewing && <DocxPreview editor={editor} assetId={assetId} name={name} download={() => void download()} close={() => setPreviewing(false)}/>}
 </HTMLContainer>
}

function PdfToolbar({ shapeId, name, compact, page, pages, ready, busy, cropping, canCrop, message, canDownload, retry, openWord, setCompact, goToPage, exportImage, toggleCrop, exportCrop, download, copyLink, duplicate, remove }: {
 openWord?: () => void
 shapeId: PdfShape['id']; name: string; compact: boolean; page: number; pages?: number; ready: boolean; busy: boolean; cropping: boolean; canCrop: boolean; message: string; canDownload: boolean;
 retry?: () => void; setCompact: (value: boolean) => void; goToPage: (value: number) => void; exportImage: () => void; toggleCrop: () => void;
 exportCrop: () => void; download: () => void; copyLink: () => void; duplicate: () => void; remove: () => void;
}) {
 const editor = useEditor()
 const [menu, setMenu] = useState(false)
 const kind = openWord ? 'Word' : 'PDF'
 const readonly = useValue('file read only', () => editor.getIsReadonly(), [editor])
 const position = useToolbarPosition(shapeId, compact, !!openWord)
 if (!position) return null
 return createPortal(<div className="board-pdf-controls" style={position} onPointerDown={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()}>
  <div className="board-pdf-toolbar" role="toolbar" aria-label={`Действия с ${name}`}>
   <span className="board-pdf-title" title={name}>{name}</span>
   <div className="board-pdf-tools">
    <button title={'Показать карточку ' + kind} disabled={readonly} aria-pressed={compact} onClick={() => setCompact(true)}><PanelTop size={18}/></button>
    <button title={'Показать страницу ' + kind} disabled={readonly} aria-pressed={!compact} onClick={() => setCompact(false)}><FileText size={18}/></button>
   </div>
   <div className="board-pdf-tools">
    <button title="Предыдущая страница" disabled={readonly || !pages || page <= 1} onClick={() => goToPage(page - 1)}><ChevronLeft size={18}/></button>
    <span className="board-pdf-count" aria-live="polite">{pages ? `${page} / ${pages}` : '…'}</span>
    <button title="Следующая страница" disabled={readonly || !pages || page >= pages} onClick={() => goToPage(page + 1)}><ChevronRight size={18}/></button>
   </div>
   <div className="board-pdf-tools">
    <button title="Добавить страницу на доску" disabled={readonly || !ready || busy} onClick={exportImage}><Copy size={17}/></button>
    <button title="Вырезать фрагмент" aria-pressed={cropping} disabled={readonly || !ready} onClick={toggleCrop}><Scan size={18}/></button>
    {openWord && <button title="Открыть документ" onClick={openWord}><Eye size={17}/></button>}
    <button title={'Скачать ' + kind} disabled={!canDownload} onClick={download}><Download size={18}/></button>
    <button title={bookmarkTitle(kind)} disabled={!canDownload} onClick={copyLink}><Link2 size={18}/></button>
    <button title={'Действия с ' + kind} disabled={readonly} aria-expanded={menu} onClick={() => setMenu(!menu)}><MoreHorizontal size={18}/></button>
   </div>
  </div>
  {!readonly && menu && <div className="board-pdf-menu">
   <button onClick={() => { duplicate(); setMenu(false) }}><Copy size={15}/> Дублировать</button>
   <button onClick={remove}><Trash2 size={15}/> Удалить {kind}</button>
  </div>}
  {!readonly && cropping && <div className="board-pdf-action"><span>Выделите область на странице</span><button disabled={!canCrop || busy} onClick={exportCrop}>На доску</button></div>}
  {retry && <div className="board-pdf-action"><button onClick={retry}>Открыть повторно</button></div>}
  {message && <span className="board-pdf-action" role="status">{message}</span>}
 </div>, editor.getContainer())
}
