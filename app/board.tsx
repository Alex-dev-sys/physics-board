'use client'
import Link from 'next/link'
import { useRouter, useSearchParams } from 'next/navigation'
import { useCallback, useEffect, useId, useRef, useState, useSyncExternalStore } from 'react'
import { Tldraw, Editor, createShapesForAssets, DEFAULT_MAX_ASSET_SIZE, react as reactToState, useEditor, useValue, type TLGridProps, type TLRecord } from 'tldraw'
import { addFileToBoard, FileUploadScope } from './pdf-shape'
import { boardEditorOptions, boardShapeUtils } from './board-shapes'
import { isBoardFile, isPdfFile, removeUnusedAssets } from './pdf-assets'
import { PixelEraser } from './pixel-eraser'
import { insertPhysicsPreset, type Preset } from './physics-presets'
import { SyncCanvas, createLocalRoom } from './sync-canvas'
import { CloudCanvas, prepareCloudSnapshot } from './cloud/canvas'
import { createPendingRoom, initializeCloudRoom } from './cloud/rooms'
import { materialTypes } from './cloud/material-data'
import { CloudFlushError, type CloudProblem, type CloudSyncStatus } from './cloud/update-log'
import { failedCards, pendingUploads, settleUploads, subscribeUploads, trackUpload, type PendingUpload } from './pending-uploads'
import { personalPersistenceKey, savePersonalCopy } from './personal-copy'
import type { CloudMaterials, SharedMaterial } from './cloud/materials'
import { boardHref, defaultBoard, defaultBoardId, editorPath, markBoardOpened, memberRoom, memberToken, readBoard, readProfileName, roomToken, saveBoard, sharedBoardTitle, type WorkspaceBoard } from './workspace-data'
import { watchPersonalBoard, type PersonalSaveState } from './personal-board-persistence'
import { ArrowLeft, Eye, FileDown, History, Link2, Minus, Plus, Redo2, Undo2, Upload, Users } from 'lucide-react'
import { ExportDialog } from './board-ui/export-dialog'
import { OwnerShareDialog } from './board-ui/owner-share'
import { VersionsDialog } from './board-ui/versions-dialog'
import { TeacherCamera, type FollowState } from './cloud/camera-follow'
import type { CloudRole } from './cloud/rooms'
import { getCloudClient } from './cloud/client'

const roleLabels: Record<CloudRole, string> = { owner: 'Вы ведёте занятие', editor: 'Редактирование', viewer: 'Просмотр' }
import { BoardToolbar, toolsWithMenu, type BoardSettings } from './board-ui/toolbar'
import { MaterialsPanel, initialPanelOpen, rememberPanel, widePanelQuery } from './board-ui/materials-panel'
import { MediaWindows, type Media } from './board-ui/media-windows'
import { ConflictDialog, LeaveDialog, ShareDialog, type LeaveState, type LeaveTarget } from './board-ui/dialogs'
import { fitToFreeArea, freeAreaCenter } from './board-ui/free-area'
import { demoBoardShapes } from './demo-board'
import { PhysicsEditors, createPhysicsObject, type PhysicsKind } from './physics/editors'
function NotebookGrid({x,y,z,size}:TLGridProps){
 const id=useId().replace(/:/g,''), editor=useEditor()
 return <svg className="tl-grid" aria-hidden="true"><defs>{editor.options.gridSteps.map(({min,mid,step})=>{const spacing=step*size*z;const opacity=z<mid?Math.max(0,Math.min(1,(z-min)/(mid-min))):1;const major=spacing*5;return <g key={step}><pattern id={`${id}-${step}`} x={x*z} y={y*z} width={spacing} height={spacing} patternUnits="userSpaceOnUse"><path d={`M ${spacing} 0 H 0 V ${spacing}`} fill="none" stroke="var(--tl-color-grid)" strokeWidth="1" opacity={opacity}/></pattern><pattern id={`${id}-major-${step}`} x={x*z} y={y*z} width={major} height={major} patternUnits="userSpaceOnUse"><path d={`M ${major} 0 H 0 V ${major}`} fill="none" stroke="var(--tl-color-grid)" strokeWidth="1.8" opacity={opacity}/></pattern></g>})}</defs>{editor.options.gridSteps.map(({step})=><rect key={step} width="100%" height="100%" fill={`url(#${id}-${step})`}/>)}<g className="graph-grid-major">{editor.options.gridSteps.map(({step})=><rect key={step} width="100%" height="100%" fill={`url(#${id}-major-${step})`}/>)}</g></svg>
}
function BoardBackground(){
 const editor=useEditor()
 const camera=useValue('board camera',()=>editor.getCamera(),[editor])
 const size=useValue('board grid size',()=>editor.getDocumentSettings().gridSize,[editor])
 return <><div className="tl-background"/><NotebookGrid {...camera} size={size}/></>
}
const canvasComponents={Background:BoardBackground,Grid:null}
const noUploads:PendingUpload[]=[]
const copyNoticeKey='physics-board-copy-notice'
/** Pasted and cropped images are uploaded by tldraw itself; count them as pending files too. */
function trackImageUploads(editor:Editor,scope:string,failed:(name:string)=>void){
 const upload=editor.getAssetForExternalContent.bind(editor)
 editor.getAssetForExternalContent=info=>{
  const work=upload(info)
  if(info.type!=='file')return work
  // tldraw writes the address to the board right after this promise settles.
  trackUpload({id:crypto.randomUUID(),name:info.file.name,scope},work.then(()=>new Promise(resolve=>setTimeout(resolve,0))))
  work.catch(()=>failed(info.file.name))
  return work
 }
}
export default function BoardRoute(){
 const boardId = useSearchParams().get('id') ?? defaultBoardId
 const board = readBoard(boardId)
 const [fragment, setFragment] = useState(() => location.hash)
 useEffect(() => {
  const followFragment = () => setFragment(location.hash)
  window.addEventListener('hashchange', followFragment)
  return () => window.removeEventListener('hashchange', followFragment)
 }, [])
 const member = memberRoom(fragment)
 if (member) {
  const token = memberToken(member)
  if (!token) return <main className="board-unavailable">
   <h1>Ссылка на файл доступна участникам доски</h1>
   <p>Откройте приглашение от владельца в этом браузере, затем вернитесь к файлу.</p>
   <Link href="/">Мои доски</Link>
  </main>
  return <Board key={fragment} memberInvite={token} personalBoard={readBoard(defaultBoardId) ?? defaultBoard}/>
 }
 if (board?.kind === 'personal') return <Board key={board.id + fragment} personalBoard={board}/>
 if (roomToken(fragment) || process.env.NODE_ENV === 'development' && roomToken(fragment, 'room')) {
  return <Board key={defaultBoardId + fragment} personalBoard={readBoard(defaultBoardId) ?? defaultBoard}/>
 }
 return <main className="board-unavailable">
  <h1>Доска недоступна в этом браузере</h1>
  <Link href="/">Мои доски</Link>
 </main>
}

function Board({personalBoard,memberInvite}:{personalBoard: WorkspaceBoard;memberInvite?:string}){
 const router = useRouter()
 const persistenceKey = personalPersistenceKey(personalBoard.id)
 const [editor,setEditor]=useState<Editor|null>(null), [active,setActive]=useState('select'), [background,setBackground]=useState('dark'), [menu,setMenu]=useState<string|null>(null), [grid,setGrid]=useState(true), [panel,setPanel]=useState(initialPanelOpen), [media,setMedia]=useState<Media[]>([]), [dragging,setDragging]=useState(false), [notice,setNotice]=useState(''), [creatingRoom,setCreatingRoom]=useState(false)
 const [room,setRoom]=useState(()=>process.env.NODE_ENV === 'development' ? roomToken(location.hash, 'room') : null)
 const [cloudToken,setCloudToken]=useState(()=>memberInvite??roomToken(location.hash)), [cloudStatus,setCloudStatus]=useState<CloudSyncStatus|'loading'|'failed'>('loading'), [shareOpen,setShareOpen]=useState(false)
 const [exportOpen,setExportOpen]=useState(false), closeExport=useCallback(()=>setExportOpen(false),[])
 const [historyOpen,setHistoryOpen]=useState(false)
 const [conflicts,setConflicts]=useState<TLRecord[]|null>(null), unresolved=useRef<TLRecord[]|null>(null)
 unresolved.current=conflicts
 // A second clash before the first is settled adds to it; the newer version of an object wins.
 const addConflicts=useCallback((records:TLRecord[])=>{
  const all=new Map([...unresolved.current??[],...records].map(record=>[record.id,record]))
  unresolved.current=[...all.values()]
  setConflicts(unresolved.current)
 },[])
 const [personalSave,setPersonalSave]=useState<PersonalSaveState>('saved')
 const [localFailed,setLocalFailed]=useState(false)
 const localFailure=useCallback(()=>setLocalFailed(true),[])
 const [cloudAccess,setCloudAccess]=useState<{room:string;role:CloudRole}|null>(null), [follow,setFollow]=useState<FollowState>({available:false,following:false})
 const teacherCamera=useRef<TeacherCamera|null>(null)
 // A viewer of a cloud room sees the board and moves its own camera, nothing else.
 const readonly=!!cloudToken&&(!cloudAccess||cloudAccess.role==='viewer')
 const [cloudTitle,setCloudTitle]=useState(()=>cloudToken ? readBoard(cloudToken)?.title ?? sharedBoardTitle : sharedBoardTitle)
 const [snapToGrid,setSnapToGrid]=useState(true),[gridStyle,setGridStyle]=useState<'notebook'|'graph'>('notebook'),[eraserMode,setEraserMode]=useState<'stroke'|'partial'>('stroke'),[licenseBlocked,setLicenseBlocked]=useState(false)
 const personalEditor=useRef<Editor|null>(null)
 const personalPersistence=useRef<ReturnType<typeof watchPersonalBoard> | null>(null)
 const leavingBoard=useRef(false)
 const [leaving,setLeaving]=useState<LeaveState|null>(null)
 const [copying,setCopying]=useState(false)
 const allUploads=useSyncExternalStore(subscribeUploads,()=>pendingUploads(),()=>noUploads)
 const boardScope=cloudToken??room??persistenceKey
 const mountScope=useRef(boardScope)
 mountScope.current=boardScope
 const boardUploads=allUploads.filter(upload=>upload.scope===boardScope)
 const failedFiles=useValue('failed board files',()=>failedCards(editor),[editor,allUploads])
 const hasFailedFiles=failedFiles.length>0||media.some(item=>item.scope===boardScope&&item.upload==='failed')
 const canvasContainer=useRef<HTMLDivElement>(null)
 const retryMissingMaterials=useRef<(()=>void)|null>(null)
 const previousMediaUrls=useRef(new Set<string>())
 const input=useRef<HTMLInputElement>(null), dragDepth=useRef(0), urls=useRef<string[]>([]), pendingCloudShare=useRef(false), materialApi=useRef<CloudMaterials|null>(null), mediaRef=useRef<Media[]>([]), desiredMaterials=useRef(new Map<string,SharedMaterial>()), loadingMaterials=useRef(new Set<string>()), cancelledMaterials=useRef(new Set<string>())
 mediaRef.current=media
 useEffect(()=>{
  const container=canvasContainer.current
  if(!container)return
  const check=()=>setLicenseBlocked(!!container.querySelector('[data-testid="tl-license-expired"]'))
  const observer=new MutationObserver(check)
  observer.observe(container,{childList:true,subtree:true})
  check()
  return()=>observer.disconnect()
 },[])
 useEffect(()=>()=>urls.current.forEach(URL.revokeObjectURL),[])
 useEffect(()=>{
  try{
   const message=sessionStorage.getItem(copyNoticeKey)
   sessionStorage.removeItem(copyNoticeKey)
   if(message)setNotice(message)
  }catch{/* Storage may be unavailable. */}
 },[])
 useEffect(()=>{
  const current=new Set(media.map(item=>item.url))
  for(const url of previousMediaUrls.current){
   if(current.has(url))continue
   const index=urls.current.indexOf(url)
   if(index>=0){URL.revokeObjectURL(url);urls.current.splice(index,1)}
  }
  previousMediaUrls.current=current
 },[media])
 useEffect(()=>{
  const refreshing=new Set<string>()
  const refresh=()=>{
   const api=materialApi.current
   if(!api)return
   if(Array.from(desiredMaterials.current.values()).some(item=>!loadingMaterials.current.has(item.id)&&!mediaRef.current.some(value=>value.id===item.id)))retryMissingMaterials.current?.()
   for(const item of mediaRef.current){
    if(!item.shared||!item.path||!item.refreshAt||item.refreshAt>Date.now()||refreshing.has(item.id))continue
    const {id,path}=item
    refreshing.add(id)
    void api.resolve(path).then(url=>{
     if(materialApi.current!==api||desiredMaterials.current.get(id)?.path!==path)return
     setMedia(current=>current.map(value=>value.id===id&&value.path===path?{...value,url,refreshAt:Date.now()+45*60_000}:value))
    }).catch(()=>{/* Retry on the next check or when the connection returns. */}).finally(()=>refreshing.delete(id))
   }
  }
  const timer=setInterval(refresh,60_000)
  window.addEventListener('online',refresh)
  window.addEventListener('focus',refresh)
  return()=>{clearInterval(timer);window.removeEventListener('online',refresh);window.removeEventListener('focus',refresh)}
 },[])
 useEffect(()=>{const saved=localStorage.getItem('physics-board-background'); if(saved && ['dark','white','cream','blue'].includes(saved)) setBackground(saved);setGrid(localStorage.getItem('physics-board-grid')!=='false');setSnapToGrid(localStorage.getItem('physics-board-grid-snap')!=='false');if(localStorage.getItem('physics-board-grid-style')==='graph')setGridStyle('graph')},[])
 useEffect(()=>{editor?.user.updateUserPreferences({colorScheme:background==='dark'?'dark':'light'})},[editor,background])
 useEffect(()=>{
  if(!editor)return
  return reactToState('active board tool',()=>{const id=editor.getCurrentToolId();setActive(id==='pixel-eraser'?'eraser':id)})
 },[editor])
 useEffect(()=>{
  if(!editor)return
  const onKeyDown=(event:KeyboardEvent)=>{
   if(event.repeat||event.ctrlKey||event.metaKey||event.altKey||event.shiftKey||shareOpen||creatingRoom||licenseBlocked||editor.getEditingShapeId())return
   if(readonly&&!['v','h'].includes(event.key.toLowerCase()))return
   const target=event.target
   if(target instanceof HTMLElement&&(target.isContentEditable||target.closest('input,textarea,select,[contenteditable="true"],[role="textbox"],[role="dialog"]')))return
   const shortcuts:Record<string,string>={v:'select',h:'hand',p:'draw',b:'highlight',e:'eraser',a:'arrow',r:'geo',t:'text'}
   const tool=shortcuts[event.key.toLowerCase()]
   if(!tool)return
   event.preventDefault();event.stopPropagation()
   editor.setCurrentTool(tool==='eraser'&&eraserMode==='partial'?'pixel-eraser':tool)
   setMenu(null)
  }
  window.addEventListener('keydown',onKeyDown,true)
  return()=>window.removeEventListener('keydown',onKeyDown,true)
 },[editor,eraserMode,shareOpen,creatingRoom,licenseBlocked,readonly])
 useEffect(()=>{
  if(!editor)return
  editor.updateInstanceState({isReadonly:readonly})
  if(readonly){editor.setCurrentTool('select');editor.selectNone();setMenu(null);setActive('select')}
 },[editor,readonly])
 useEffect(()=>{
  setCloudAccess(null)
  setFollow({available:false,following:false})
 },[cloudToken])
 useEffect(()=>{
  if(!editor||!cloudToken||!cloudAccess){setFollow({available:false,following:false});return}
  const camera=new TeacherCamera(getCloudClient(),cloudAccess.room,editor,cloudAccess.role==='owner',setFollow)
  teacherCamera.current=camera
  camera.start()
  return()=>{camera.stop();teacherCamera.current=null}
 },[editor,cloudToken,cloudAccess])
 useEffect(()=>{if(!notice)return; const timer=setTimeout(()=>setNotice(''),2500);return()=>clearTimeout(timer)},[notice])
 const mount=useCallback((ed:Editor)=>{
  if(!ed.root.children?.['pixel-eraser'])ed.root.addChild(PixelEraser)
  ed.updateInstanceState({isGridMode:localStorage.getItem('physics-board-grid-snap')!=='false'})
  const profileName=readProfileName()
  if(profileName)ed.user.updateUserPreferences({name:profileName})
  trackImageUploads(ed,mountScope.current,name=>setNotice('Не удалось загрузить «'+name+'»'))
  setEditor(ed)
  // Tests reach the editor the same way as on the development pages.
  if(process.env.NODE_ENV==='development')(window as unknown as {testEditor:Editor}).testEditor=ed
  if(new URLSearchParams(location.search).has('pdf'))ed.navigateToDeepLink({param:'pdf'})
 },[])
 const mountPersonal=useCallback((ed:Editor)=>{
  personalEditor.current=ed
  const persistence=watchPersonalBoard(ed,persistenceKey,setPersonalSave)
  personalPersistence.current=persistence
  mount(ed)
  markBoardOpened(personalBoard)
  const isDefault=personalBoard.id===defaultBoardId
  const shouldSeed=isDefault&&localStorage.getItem('physics-board-initialized-v1')!=='1'&&ed.getCurrentPageShapes().length===0
  if(isDefault)localStorage.setItem('physics-board-initialized-v1','1')
  if(shouldSeed){
   ed.createShapes(demoBoardShapes())
   ed.selectNone()
   // Fit once the controls drawn over the canvas have their final size.
   requestAnimationFrame(()=>{if(!ed.isDisposed)fitToFreeArea(ed,{animate:false})})
  }
  return ()=>{
   persistence.dispose()
   if(personalEditor.current===ed){
    personalEditor.current=null
    personalPersistence.current=null
   }
  }
 },[mount,persistenceKey,personalBoard])
 const choose=(id:string)=>{setActive(id);editor?.setCurrentTool(id==='eraser'&&eraserMode==='partial'?'pixel-eraser':id);setMenu(toolsWithMenu.includes(id)?id:null)}
 const setPanelOpen=(open:boolean)=>{setPanel(open);rememberPanel(open)}
 const insertPhysics=(kind:PhysicsKind)=>{
  if(!editor)return
  setMenu(null)
  createPhysicsObject(editor,kind,freeAreaCenter(editor))
  if(kind!=='formula'){setActive('select');setNotice('Объект добавлен на доску')}
 }
 const addFiles=(files:FileList|File[], drop?:{x:number;y:number})=>{
  if(readonly){setNotice('В режиме просмотра нельзя добавлять файлы');return}
  const all=Array.from(files)
  // Images open in windows when the room can share them; every other file is a card on the board.
  const pictures=all.filter(file=>!isPdfFile(file)&&(cloudToken?materialTypes.has(file.type):file.type.startsWith('image/')))
  const boardFiles=all.filter(file=>!pictures.includes(file))
  if(!all.length)return
  if(boardFiles.length){
   if(!editor||editor.isDisposed)setNotice('Доска ещё загружается')
   else {
    const center=drop?editor.screenToPage(drop):freeAreaCenter(editor)
    boardFiles.forEach((file,index)=>{void addFileToBoard(editor,file,{x:center.x+index*24,y:center.y+index*24},boardScope).catch(error=>setNotice(error.message))})
    setMenu(null)
   }
  }
  if(!pictures.length)return
  const added=pictures.map((file,index)=>{
   const url=URL.createObjectURL(file)
   urls.current.push(url)
   return {id:crypto.randomUUID(),scope:cloudToken??room??undefined,name:file.name,url,type:file.type,
    minimized:false,x:window.innerWidth-520-index*25,y:100+index*25}
  })
  setMedia(current=>[...current,...added])
  const api=materialApi.current
  if(api)pictures.forEach((file,index)=>{void publishMaterial(api,added[index].id,file).catch(error=>setNotice(error.message))})
 }
 const patch=(id:string, changes:Partial<Media>)=>setMedia(m=>m.map(item=>item.id===id?{...item,...changes}:item))
 const focusMedia=(id:string)=>setMedia(current=>{const index=current.findIndex(item=>item.id===id);if(index<0||index===current.length-1)return current;const next=current.slice();const [item]=next.splice(index,1);next.push(item);return next})
 const publishMaterial=async(api:CloudMaterials,id:string,file:File)=>{
  if(materialApi.current?.roomId!==api.roomId||cancelledMaterials.current.has(id))return
  const work=sendMaterial(api,id,file)
  if(cloudToken)trackUpload({id,name:file.name,scope:cloudToken},work)
  await work
 }
 const sendMaterial=async(api:CloudMaterials,id:string,file:File)=>{
  patch(id,{upload:'uploading'})
  let path:string|undefined
  try{
   path=await api.upload(file)
   // The board may have been rebuilt during the upload: publish to its current document.
   const current=materialApi.current
   if(current?.roomId!==api.roomId||cancelledMaterials.current.has(id)){await api.discard(path);return}
   current.publish({id,name:file.name.slice(0,255),type:file.type,path,page:1})
   patch(id,{upload:undefined})
  }catch{
   if(path)await api.discard(path)
   if(materialApi.current?.roomId!==api.roomId||cancelledMaterials.current.has(id))return
   patch(id,{upload:'failed'})
   throw new Error('Не удалось загрузить «'+file.name+'»')
  }
 }
 const receiveMaterials=(items:SharedMaterial[],api:CloudMaterials)=>{
  materialApi.current=api
  retryMissingMaterials.current=()=>receiveMaterials(Array.from(desiredMaterials.current.values()),api)
  const desired=new Map(items.map(item=>[item.id,item]))
  desiredMaterials.current=desired
  setMedia(current=>current.filter(item=>item.scope!==cloudToken||!item.shared||desired.has(item.id)).map(item=>{
   const shared=item.scope===cloudToken&&desired.get(item.id)
   return shared?{...item,shared:true,upload:undefined}:item
  }))
  for(const item of items){
   if(mediaRef.current.some(value=>value.id===item.id)||loadingMaterials.current.has(item.id))continue
   loadingMaterials.current.add(item.id)
   void api.resolve(item.path).then(url=>{
    const latest=desiredMaterials.current.get(item.id)
    if(materialApi.current!==api||!latest)return
    setMedia(current=>current.some(value=>value.id===item.id)?current:[...current,{
     id:latest.id,scope:cloudToken,name:latest.name,type:latest.type,url,shared:true,
     path:latest.path,refreshAt:Date.now()+45*60_000,minimized:false,x:window.innerWidth-520,y:100,
    }])
   }).catch(()=>{if(materialApi.current===api)setNotice('Не удалось открыть «'+item.name+'»')})
    .finally(()=>loadingMaterials.current.delete(item.id))
  }
 }
 const closeMedia=(id:string)=>{cancelledMaterials.current.add(id);if(!readonly)materialApi.current?.close(id);setMedia(current=>current.filter(item=>item.id!==id))}
 const retryMaterial=async(item:Media)=>{
  const api=materialApi.current
  if(!api)return
  patch(item.id,{upload:'uploading'})
  try{
   const response=await fetch(item.url)
   if(!response.ok)throw new Error()
   const blob=await response.blob()
   await publishMaterial(api,item.id,new File([blob],item.name,{type:item.type}))
  }catch(error){
   if(materialApi.current?.roomId!==api.roomId||cancelledMaterials.current.has(item.id))throw error
   patch(item.id,{upload:'failed'})
   throw new Error('Не удалось загрузить «'+item.name+'»')
  }
 }
 const settings:BoardSettings={
  background,setBackground:value=>{setBackground(value);localStorage.setItem('physics-board-background',value)},
  grid,setGrid:visible=>{setGrid(visible);localStorage.setItem('physics-board-grid',String(visible))},
  gridStyle,setGridStyle:value=>{setGridStyle(value);localStorage.setItem('physics-board-grid-style',value)},
  snap:snapToGrid,setSnap:on=>{editor?.updateInstanceState({isGridMode:on});setSnapToGrid(on);localStorage.setItem('physics-board-grid-snap',String(on))},
  eraserMode,setEraserMode,
 }
 const insertImage=async(blob:Blob)=>{
  if(!editor)throw new Error('Доска ещё загружается')
  if(readonly)throw new Error('В режиме просмотра нельзя менять доску')
  if(blob.size>DEFAULT_MAX_ASSET_SIZE)throw new Error('Изображение слишком большое')
  const type=blob.type||'image/png'
  const file=new File([blob],type==='image/webp'?'material.webp':type==='image/jpeg'?'material.jpg':'material.png',{type})
  const asset=await editor.getAssetForExternalContent({type:'file',file})
  if(!asset||asset.type!=='image'||!asset.props.src||editor.isDisposed)throw new Error('Не удалось загрузить изображение')
  const ids=await createShapesForAssets(editor,[asset],freeAreaCenter(editor))
  if(!ids.some(id=>editor.getShape(id)))throw new Error('Не удалось вставить изображение')
  setNotice('Добавлено на доску')
 }
 const insertLocalImage=async(url:string)=>{
  const response=await fetch(url)
  if(!response.ok)throw new Error('Не удалось прочитать изображение')
  const blob=await response.blob()
  let image=blob
  try{
   const file=new File([blob],'image',{type:blob.type})
   const {default:compress}=await import('browser-image-compression')
   image=await compress(file,{maxSizeMB:1,maxWidthOrHeight:2400,useWebWorker:true,fileType:'image/webp'})
  }catch{/* The editor can insert the original if it meets its file limit. */}
  await insertImage(image)
 }
 const stamp=(kind:Preset)=>{
  if(readonly)return
  if(!editor)return
  insertPhysicsPreset(editor,kind,freeAreaCenter(editor))
  setActive('select');setMenu(null);setNotice('Объект добавлен на доску')
  // On a narrow screen the panel covers the board; close it to show the new object.
  if(!matchMedia(widePanelQuery).matches)setPanel(false)
 }
 const shareLocalRoom=async()=>{if(!editor||creatingRoom)return;setCreatingRoom(true);try{const token=room||await createLocalRoom(editor);const hash='#room='+token;const link=location.origin+editorPath+hash;if(!room){history.replaceState(null,'',location.pathname+location.search+hash);setEditor(null);setRoom(token)}try{await navigator.clipboard.writeText(link);setNotice('Ссылка скопирована. Комната работает только на этом компьютере.')}catch{setNotice('Комната открыта. Скопируйте адрес из строки браузера.')}}catch(error){setNotice(error instanceof Error?error.message:'Не удалось создать локальную комнату')}finally{setCreatingRoom(false)}}
 const leaveRoom=()=>{
  history.replaceState(null,'',location.pathname+location.search)
  pendingCloudShare.current=false
  materialApi.current=null
  retryMissingMaterials.current=null
  desiredMaterials.current.clear()
  const scope=cloudToken??room
  setMedia(current=>current.filter(item=>item.scope!==scope))
  setCreatingRoom(false)
  setShareOpen(false)
 setEditor(personalEditor.current)
  setRoom(null)
  setCloudToken(null)
  setNotice('Открыта личная доска')
 }
 const shareCloud=async()=>{
  if(hasFailedFiles){setNotice('Есть незагруженные файлы. Повторите загрузку или удалите их.');return}
  if(boardUploads.length){setNotice('Дождитесь загрузки файлов');return}
  if(cloudToken){
   if(!cloudAccess||mediaRef.current.some(item=>item.upload)){setNotice('Дождитесь подключения и загрузки материалов');return}
   if(cloudStatus!=='saved'){setNotice('Дождитесь сохранения доски перед отправкой ссылки');return}
   setShareOpen(true)
   return
  }
  if(!editor||creatingRoom)return
  setCreatingRoom(true)
  try{
   const original=structuredClone(editor.store.getStoreSnapshot())
   removeUnusedAssets(original)
   for(const record of Object.values(original.store)){
    if(record.typeName==='asset'&&record.type==='video')throw new Error('Перенос видео в облачную комнату пока не поддерживается')
   }
   const created=await createPendingRoom()
   const snapshot=await prepareCloudSnapshot(editor,created.id,original)
   await initializeCloudRoom(created.id,snapshot)
   pendingCloudShare.current=true
   setMedia(current=>current.map(item=>({...item,scope:created.token})))
   setEditor(null)
   setRoom(null)
   history.replaceState(null,'',location.pathname+location.search+'#cloud='+created.token)
   saveBoard({id:created.token,kind:'cloud',title:personalBoard.title,openedAt:Date.now()})
   setCloudTitle(personalBoard.title)
   setCloudToken(created.token)
  }catch(error){
   setCreatingRoom(false)
   setNotice(error instanceof Error?error.message:'Не удалось создать комнату')
  }
 }
 const cloudReady=(api:CloudMaterials)=>{
  materialApi.current=api
  if(cloudToken)markBoardOpened({id:cloudToken,kind:'cloud',title:cloudTitle})
  const sharing=pendingCloudShare.current
  const existing=mediaRef.current.filter(item=>item.scope===cloudToken&&!item.shared&&!item.upload)
  void (async()=>{
   const results=await Promise.allSettled(existing.map(retryMaterial))
   if(materialApi.current!==api)return
   const failed=results.some(result=>result.status==='rejected')
   if(failed)setNotice('Некоторые файлы не загрузились. Повторите загрузку.')
   if(!sharing)return
   pendingCloudShare.current=false
   setCreatingRoom(false)
   if(failed)return
   try{
    await api.flush()
    if(materialApi.current===api)setShareOpen(true)
   }catch{
    if(materialApi.current===api)setNotice('Не удалось сохранить все изменения в облаке. Повторите отправку ссылки после восстановления соединения.')
   }
  })()
 }
 const cloudState=(status:CloudSyncStatus|'loading'|'failed')=>{setCloudStatus(status);if(status==='failed'){setCreatingRoom(false);pendingCloudShare.current=false}}
 const uploadingFiles=boardUploads.length>0||media.some(item=>item.scope===boardScope&&item.upload==='uploading')
 const cloudLabel=cloudStatus==='saved'?(uploadingFiles?'Загрузка файлов…':'Сохранено в облаке'):cloudStatus==='syncing'?'Сохранение…':cloudStatus==='offline'?(localFailed?'Нет соединения · правки не записаны на устройстве, не закрывайте вкладку':'Нет соединения · ожидаем синхронизации'):cloudStatus==='denied'?(cloudAccess?.role==='viewer'?'Только просмотр · ваши неотправленные правки в этом браузере':'Нет доступа к комнате'):cloudStatus==='too-large'?'Доска больше облачного лимита':cloudStatus==='invalid'?'Облако не приняло изменения':cloudStatus==='failed'?'Ошибка подключения':'Подключение…'
 const shownStatus=hasFailedFiles?'invalid':cloudToken?(cloudStatus==='saved'&&uploadingFiles?'syncing':cloudStatus):room?'local':personalSave==='failed'?'invalid':uploadingFiles||personalSave==='saving'?'syncing':'saved'
 const retrySync=()=>{void materialApi.current?.flush().catch(()=>{/* The status shows what went wrong. */})}
 const saveConflicts=async()=>{
  if(!editor||copying||!conflicts)return
  setCopying(true)
  try{
   const {missing}=await savePersonalCopy(editor,cloudTitle,conflicts,'мой вариант')
   setConflicts(null)
   setNotice((missing.length?'Вариант сохранён без файлов: '+missing.join(', '):'Ваш вариант сохранён')+' в разделе «Мои доски»')
  }catch{
   setNotice('Не удалось сохранить ваш вариант')
  }finally{
   setCopying(false)
  }
 }
 const saveCopy=async()=>{
  if(!editor||copying)return
  setCopying(true)
  try{
   const {board,missing}=await savePersonalCopy(editor,cloudToken?cloudTitle:personalBoard.title,[],undefined,mediaRef.current.filter(item=>item.scope===boardScope))
   setLeaving(null)
   try{sessionStorage.setItem(copyNoticeKey,missing.length?'Копия сохранена без файлов: '+missing.join(', '):'Копия сохранена на этом устройстве')}catch{/* The copy opens without the message. */}
   // A full load: the router changes the address after the new board has read the room from the old one.
   location.assign(boardHref(board))
  }catch{
   setNotice('Не удалось сохранить копию на устройстве')
  }finally{
   setCopying(false)
  }
 }
 const cloudLink=cloudToken ? `${location.origin}${editorPath}#cloud=${cloudToken}` : ''
 const finishLeaving=(target:LeaveTarget)=>{
  setLeaving(null)
  if(target==='workspace')router.push('/')
  else leaveRoom()
 }
 /**
  * The only way out of a board: to the board list or from a room back to the
  * personal board. It ends the current edit, waits for file uploads and for
  * the cloud to confirm the last edits before the room is closed.
  */
 async function leave(target:LeaveTarget){
  if(leavingBoard.current)return
  if(cloudToken&&!editor&&!materialApi.current){finishLeaving(target);return}
  leavingBoard.current=true
  const scope=boardScope, cloud=!!cloudToken
  let files:string[]=[]
  try{
   if(editor&&!editor.isDisposed){
    editor.complete()
    if(editor.getEditingShapeId())editor.setEditingShape(null)
    editor.store._flushHistory()
   }
   setLeaving({target,phase:'saving',files:[],localSaved:false})
   const uploads=await settleUploads(scope,cloud?60_000:30_000)
   const unsentWindows=mediaRef.current.filter(item=>item.scope===scope&&item.upload).map(item=>item.name)
   files=[...new Set([...failedCards(editor),...uploads.waiting,...unsentWindows])]
   if(cloud){
    const api=materialApi.current
    if(!api)throw new CloudFlushError('offline')
    await api.flush()
   }
   await personalPersistence.current?.flush()
   // Sending the last edits may have revealed a clash. Its dialog is the only way to keep the local version.
   if(unresolved.current){setLeaving(null);return}
   if(files.length){
    if(cloud)await materialApi.current!.saveLocally()
    setLeaving({target,phase:'problem',problem:'uploads',files,localSaved:true})
    return
   }
   finishLeaving(target)
  }catch(error){
   if(!cloud){
    setLeaving(null)
    setNotice('Не удалось сохранить доску перед выходом. Попробуйте ещё раз.')
    return
   }
   const problem=error instanceof CloudFlushError?error.problem:'offline'
   files=[...new Set([...files,...failedCards(editor),...pendingUploads(scope).map(item=>item.name),...mediaRef.current.filter(item=>item.scope===scope&&item.upload).map(item=>item.name)])]
   setLeaving({target,phase:'problem',problem,files,localSaved:false})
   try{
    if(!materialApi.current)throw new Error('Нет доступа к локальной копии')
    await materialApi.current.saveLocally()
    setLeaving(current=>current&&current.target===target?{...current,localSaved:true}:current)
   }catch{
    setLeaving(current=>current&&current.target===target?{...current,localFailed:true}:current)
   }
  }finally{
   leavingBoard.current=false
  }
 }
 const leaveWithLocalCopy=async(target:LeaveTarget)=>{
  try{await personalPersistence.current?.flush()}catch{/* The personal board was not changed in the room. */}
  finishLeaving(target)
 }
 const onlyInTab=boardUploads.length>0||(cloudToken?localFailed&&cloudStatus!=='saved':!room&&personalSave==='failed')
 useEffect(()=>{
  if(!onlyInTab)return
  // File bytes being uploaded, and edits the browser could not store, live only in this tab.
  const warn=(event:BeforeUnloadEvent)=>{event.preventDefault()}
  window.addEventListener('beforeunload',warn)
  return()=>window.removeEventListener('beforeunload',warn)
 },[onlyInTab])
 return <main className="workspace" data-background={background} data-grid={grid ? "visible" : "hidden"} data-grid-style={gridStyle} onDragEnter={e=>{e.preventDefault();dragDepth.current++;setDragging(true)}} onDragOver={e=>e.preventDefault()} onDragLeave={e=>{e.preventDefault();dragDepth.current--;if(dragDepth.current<=0){dragDepth.current=0;setDragging(false)}}} onDropCapture={e=>{dragDepth.current=0;setDragging(false);if(readonly){e.preventDefault();e.stopPropagation();return}if(!Array.from(e.dataTransfer.files).some(isBoardFile))return;e.preventDefault();e.stopPropagation();addFiles(e.dataTransfer.files,{x:e.clientX,y:e.clientY})}} onDrop={e=>{e.preventDefault();if(e.dataTransfer.files.length)addFiles(e.dataTransfer.files)}}>
  <FileUploadScope.Provider value={boardScope}>
  <div className="canvas" ref={canvasContainer}>
   {(!room&&!cloudToken||personalEditor.current)&&<div className="personal-canvas" inert={!!(room||cloudToken)} style={{visibility:room||cloudToken?'hidden':undefined}}>
    <Tldraw licenseKey={process.env.NEXT_PUBLIC_TLDRAW_LICENSE_KEY} hideUi components={canvasComponents} persistenceKey={persistenceKey} shapeUtils={boardShapeUtils} options={boardEditorOptions} onMount={mountPersonal}/>
   </div>}
   {cloudToken?<CloudCanvas key={cloudToken} token={cloudToken} onMount={mount} components={canvasComponents} onStatus={cloudState} onReady={cloudReady} onMaterials={receiveMaterials} onConflicts={addConflicts} onLocalFailure={localFailure} onAccess={(room,role)=>setCloudAccess(role?{room,role}:null)}/>:room?<SyncCanvas token={room} onMount={mount} components={canvasComponents}/>:null}
  </div>
  </FileUploadScope.Provider>
  <header className="topbar">
   <Link href="/" className="brand-icon" title="Мои доски" aria-label="Мои доски" onNavigate={event=>{event.preventDefault();void leave('workspace')}}>φ</Link>
   <div className="board-name">
    <h1>{cloudToken ? cloudTitle : personalBoard.title}</h1>
    <span className="board-status-row">
     <span className="board-status" role="status" data-status={shownStatus}>
      <span className="status-dot" aria-hidden="true"/>
      <span>{hasFailedFiles ? 'Не все файлы загружены' : cloudToken ? cloudLabel : room ? 'Комната на этом компьютере' : uploadingFiles ? 'Сохранение файлов…' : personalSave === 'failed' ? 'Не удалось сохранить на устройстве' : personalSave === 'saving' ? 'Сохранение…' : 'Сохранено на устройстве'}</span>
     </span>
     {cloudToken && cloudStatus === 'offline' && <button type="button" className="status-action" onClick={retrySync}>Повторить</button>}
     {cloudToken && cloudStatus === 'denied' && !editor && <button type="button" className="status-action" onClick={() => location.reload()}>Войти заново</button>}
     {cloudToken && cloudStatus === 'denied' && editor && <button type="button" className="status-action" disabled={copying} onClick={() => void saveCopy()}>{copying ? 'Сохранение…' : 'Сохранить копию'}</button>}
     {cloudToken && (cloudStatus === 'too-large' || cloudStatus === 'invalid') && <button type="button" className="status-action" disabled={copying} onClick={() => void saveCopy()}>{copying ? 'Сохранение…' : 'Сохранить копию'}</button>}
    </span>
   </div>
   <div className="header-actions">
    <span className="session">{cloudToken ? cloudAccess ? roleLabels[cloudAccess.role] : 'Облачная комната' : room ? 'Локальная комната' : 'Личная доска'}</span>
    {cloudToken && cloudAccess && cloudAccess.role !== 'owner' && follow.available && <button type="button" className="header-button follow" aria-pressed={follow.following} onClick={() => teacherCamera.current?.follow(!follow.following)}>
     <Eye size={16} aria-hidden="true"/>
     <span className="header-button-label">{follow.following ? 'Вы следите за преподавателем' : 'Следовать за преподавателем'}</span>
    </button>}
    {(room || cloudToken) && <button type="button" className="header-button exit-room" title="На личную доску" onClick={() => void leave('personal')}>
     <ArrowLeft size={16} aria-hidden="true"/>
     <span className="header-button-label">На личную доску</span>
    </button>}
    {process.env.NODE_ENV === 'development' && !cloudToken && <button type="button" className="header-button local-room" disabled={!editor || creatingRoom} title="Работает только на этом компьютере" onClick={() => void shareLocalRoom()}>
     <Users size={16} aria-hidden="true"/>
     <span className="header-button-label">{room ? 'Ссылка на локальную комнату' : 'Локальная комната'}</span>
    </button>}
    {cloudToken && cloudAccess?.role === 'owner' && <button type="button" className="header-button history" title="История доски" aria-label="История доски" disabled={shownStatus!=='saved'} onClick={() => setHistoryOpen(true)}>
     <History size={16} aria-hidden="true"/>
    </button>}
    <button type="button" className="header-button export" title="Экспорт в PDF" aria-label="Экспорт в PDF" disabled={!editor} onClick={() => { editor?.complete(); setExportOpen(true) }}>
     <FileDown size={16} aria-hidden="true"/>
    </button>
    <button type="button" className="header-button share" title="Поделиться" disabled={!editor || creatingRoom || uploadingFiles || hasFailedFiles || !!cloudToken&&!cloudAccess} onClick={() => void shareCloud()}>
     <Link2 size={16} aria-hidden="true"/>
     <span className="header-button-label">{creatingRoom ? 'Создание…' : 'Поделиться'}</span>
    </button>
   </div>
  </header>
  {readonly&&cloudAccess&&<div className="readonly-banner" role="status">Режим просмотра: можно двигать и масштабировать свой вид</div>}
  {!readonly&&<BoardToolbar editor={editor} active={active} choose={choose} menu={menu} setMenu={setMenu} addFile={()=>input.current?.click()} insertPhysics={insertPhysics} settings={settings}/>}
  {!readonly&&<PhysicsEditors editor={editor}/>}
  {!readonly&&<MaterialsPanel open={panel} setOpen={setPanelOpen} addFile={()=>input.current?.click()} insertPreset={stamp}/>}
  {!readonly&&<div className="bottom-left glass"><button title="Отменить" onClick={()=>editor?.undo()}><Undo2 size={17}/></button><button title="Повторить" onClick={()=>editor?.redo()}><Redo2 size={17}/></button></div>}
  <div className="bottom-center glass"><button title="Уменьшить" onClick={()=>{editor?.zoomOut()}}><Minus size={17}/></button><button className="zoom" title="Показать всю доску" onClick={()=>{if(editor)fitToFreeArea(editor)}}>Вписать</button><button title="Увеличить" onClick={()=>{editor?.zoomIn()}}><Plus size={17}/></button></div>
  <div className="bottom-hint"><span>✦</span> Пространство для больших идей</div>
  <input ref={input} type="file" multiple hidden onChange={e=>{if(e.target.files)addFiles(e.target.files);e.target.value=''}}/>
  <MediaWindows readonly={readonly} media={media} patch={patch} focus={focusMedia} close={closeMedia} retry={item=>void retryMaterial(item).catch(error=>setNotice(error.message))} insert={item=>{void insertLocalImage(item.url).catch(()=>setNotice('Не удалось добавить изображение'))}}/>
  {licenseBlocked&&<div className="license-notice" role="alert"><div><strong>Доска временно недоступна</strong><p>Лицензия редактора не активна. Пожалуйста, сообщите владельцу доски.</p></div></div>}
  {creatingRoom&&<div className="room-creating" role="status">Создаём комнату и сохраняем материалы…</div>}{shareOpen&&cloudToken&&cloudAccess&&(cloudAccess?.role==='owner'
   ?<OwnerShareDialog room={cloudAccess.room} editorToken={cloudToken} linkFor={token=>`${location.origin}${editorPath}#cloud=${token}`} close={()=>setShareOpen(false)} notify={setNotice}/>
   :<ShareDialog link={cloudLink} roleKnown={!!cloudAccess} close={()=>setShareOpen(false)} notify={setNotice}/>)}{dragging&&<div className="drop-overlay"><div><Upload size={30}/><strong>Отпустите файл здесь</strong><span>Файл появится на доске</span></div></div>}{leaving&&<LeaveDialog state={leaving} copying={copying} stay={()=>setLeaving(null)} retry={()=>void leave(leaving.target)} leave={()=>void leaveWithLocalCopy(leaving.target)} saveCopy={()=>void saveCopy()}/>}{conflicts&&<ConflictDialog count={conflicts.length} copying={copying} close={()=>setConflicts(null)} saveCopy={()=>void saveConflicts()}/>}{historyOpen&&cloudAccess?.role==='owner'&&<VersionsDialog room={cloudAccess.room} title={cloudTitle} editorPath={editorPath} close={()=>setHistoryOpen(false)} notify={setNotice}/>}{exportOpen&&editor&&<ExportDialog editor={editor} title={cloudToken ? cloudTitle : personalBoard.title} close={closeExport}/>}{notice&&<div className="toast">{notice}</div>}
 </main>
}










