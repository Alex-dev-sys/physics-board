'use client'
import { useEffect, useState } from 'react'
import { IndexeddbPersistence } from 'y-indexeddb'
import * as Y from 'yjs'
import { Tldraw, createTLStore, getUserPreferences, getDefaultUserPresence, InstancePresenceRecordType, react, type Editor, type TLAssetStore, type TLComponents, type TLInstancePresence, type TLRecord, type TLStore, type TLStoreSnapshot } from 'tldraw'
import { getCloudClient, ensureAnonymousSession } from './client'
import { CloudAccessDenied, CloudRoomNotFound, cloudRole, resolveCloudRoom, getRoomMaterialUrl, uploadRoomMaterial, type CloudRole } from './rooms'
import { CloudSyncRequestError } from './publish'
import { CloudUpdateLog, type CloudSyncStatus, type GenerationSwitch } from './update-log'
import { bindCloudStore, moveLegacyPdfsToBoard, NewerBoardVersionError, validateCloudDocument } from './store-binding'

const outdatedMessage = 'Доска создана в новой версии приложения. Обновите страницу — ваши правки сохранены в этом браузере.'
import { CloudMaterials, type SharedMaterial } from './materials'
import { uuidPattern } from './wire'
import { isFileAsset } from '../pdf-assets'
import { boardShapeUtils } from '../board-shapes'
import { createBoardSchema } from '../pdf-schema.mjs'
import { commitLocalCopy } from './local-copy'

async function confirmLocalCopy(persistence: IndexeddbPersistence) {
 const db = await persistence._db
 await persistence.whenSynced
 await commitLocalCopy(db, Y.encodeStateAsUpdate(persistence.doc))
}

type LocalGeneration = { generation: number; name: string }

/** Which IndexedDB copy holds the board, and which server generation it belongs to. */
function localGeneration(room: string): LocalGeneration | null {
 try {
  const value = JSON.parse(localStorage.getItem('physics-board-generation-' + room) ?? 'null')
  return Number.isSafeInteger(value?.generation) && value.generation > 0 && typeof value.name === 'string' && value.name.startsWith('physics-board-cloud-' + room) ? value : null
 } catch {
  return null
 }
}

function rememberGeneration(room: string, value: LocalGeneration) {
 try { localStorage.setItem('physics-board-generation-' + room, JSON.stringify(value)) } catch { /* Storage may be unavailable. */ }
}

function cachedRoom(key: string): string | null {
 try {
  const value = localStorage.getItem(key)
  return uuidPattern.test(value ?? '') ? value : null
 } catch {
  return null
 }
}

export function CloudCanvas({token,onMount,components,onStatus,onReady,onMaterials,onConflicts,onAccess}:{token:string;onMount:(editor:Editor)=>void;components?:TLComponents;onStatus:(status:CloudSyncStatus|'loading'|'failed')=>void;onReady:(materials:CloudMaterials)=>void;onMaterials?:(items:SharedMaterial[],materials:CloudMaterials)=>void;onConflicts?:(records:TLRecord[])=>void;onAccess?:(room:string,role:CloudRole|null)=>void}){
 const [store,setStore]=useState<TLStore|null>(null),[error,setError]=useState('')
 useEffect(()=>{
  let disposed = false
  let doc: Y.Doc | undefined, idb: IndexeddbPersistence | undefined, log: CloudUpdateLog | undefined
  let base: Y.Doc | undefined, baseIdb: IndexeddbPersistence | undefined
  // Copies of an earlier generation, removed once the server confirms the new one.
  const outdated: { idb?: IndexeddbPersistence; baseIdb?: IndexeddbPersistence; docs: Y.Doc[] }[] = []
  let unbind: (() => void) | undefined, stopPresence: (() => void) | undefined, stopMaterials: (() => void) | undefined
  let retry: ReturnType<typeof setTimeout> | undefined
  const key = 'physics-board-room-' + token

  const open = async () => {
   try{
    const client = getCloudClient()
    const savedRoom = cachedRoom(key)
    const room = savedRoom ?? await resolveCloudRoom(token, client)
    if (disposed) return
    const stored = localGeneration(room)
    let name = stored?.name ?? 'physics-board-cloud-' + room
    doc = new Y.Doc()
    idb = new IndexeddbPersistence(name, doc)
    base = new Y.Doc()
    baseIdb = new IndexeddbPersistence(name + '-base', base)
    await Promise.all([idb.whenSynced, baseIdb.whenSynced])
    if (disposed) return
    let hasLocalBoard = false
    try {
     if (doc.store.pendingStructs || doc.store.pendingDs) throw new Error('Некорректная локальная копия')
     hasLocalBoard = Object.keys(validateCloudDocument(doc, true)).length > 0
    } catch (cause) {
     // Objects from a newer version are not damage: keep the copy and ask for a reload.
     if (cause instanceof NewerBoardVersionError) throw cause
     await Promise.all([idb.clearData(), baseIdb.clearData()])
     doc.destroy()
     base.destroy()
     if (disposed) return
     name = 'physics-board-cloud-' + room
     doc = new Y.Doc()
     idb = new IndexeddbPersistence(name, doc)
     base = new Y.Doc()
     baseIdb = new IndexeddbPersistence(name + '-base', base)
     await Promise.all([idb.whenSynced, baseIdb.whenSynced])
     if (disposed) return
    }
    let document = doc
    const knownGeneration = hasLocalBoard ? stored?.generation ?? 1 : null
    const assets: TLAssetStore = {
     async upload(_asset, file) {
      const path = await uploadRoomMaterial(room, file, client)
      return { src: 'asset:cloud/' + path }
     },
     async resolve(asset) {
      const src = asset.props.src
      return src?.startsWith('asset:cloud/') ? getRoomMaterialUrl(room, src.slice(12), client).catch(() => null) : src
     },
    }
    const boardStore = createTLStore({ schema: createBoardSchema(), assets })
    let previousPeers = new Set<TLInstancePresence['id']>()
    let switching = false, confirmed = false
    let access: CloudRole | null | undefined
    const roleKey = 'physics-board-role-' + room
    function showRole(role: CloudRole | null) {
     if (disposed || access === role) return
     access = role
     onAccess?.(room, role)
     try {
      if (role) localStorage.setItem(roleKey, role === 'owner' ? 'editor' : role)
      else localStorage.removeItem(roleKey)
     } catch { /* Private browsing. */ }
    }
    const active = new CloudUpdateLog(client, room, document, async () => {
     // Cached rooms use existing membership even after the invitation is rotated.
     await ensureAnonymousSession(client)
     try {
      showRole(await cloudRole(room, client))
     } catch (error) {
      if (!(error instanceof CloudAccessDenied)) throw error
      showRole(null)
      throw new CloudSyncRequestError(403)
     }
    }, status => {
     if (disposed) return
     onStatus(status)
     if (status === 'saved') { confirmed = true; removeOutdated() }
     if (status === 'denied' && access !== 'viewer') showRole(null)
     if (status === 'offline' && hasLocalBoard && access === undefined) {
      try { if (localStorage.getItem(roleKey) === 'editor') showRole('editor') } catch { /* Read-only until verified. */ }
     }
    }, (update, origin) => {
     if (disposed) return
     if (unbind) boardStore._flushHistory()
     try {
      Y.applyUpdate(document, update, origin)
      moveLegacyPdfsToBoard(document, room)
      try { localStorage.setItem(key, room) } catch { /* Storage may be unavailable. */ }
      mountStore()
     } catch (cause) {
      if (!(cause instanceof NewerBoardVersionError)) throw cause
      // The update is already in this browser's copy; stop syncing until the page is reloaded.
      disposed = true
      void active.stop()
      setError(outdatedMessage)
      onStatus('failed')
     }
    }, peers => {
     if (disposed || !unbind) return
     const next = new Set(peers.map(peer => peer.id))
     const removed = [...previousPeers].filter(id => !next.has(id))
     previousPeers = next
     boardStore.mergeRemoteChanges(() => {
      if (removed.length) boardStore.remove(removed)
      if (peers.length) boardStore.put(peers)
     })
    }, {
     generation: knownGeneration,
     base,
     flush: () => boardStore._flushHistory(),
     adopt: generation => rememberGeneration(room, { generation, name }),
     switch: change => {
      if (disposed) return
      const mounted = !!unbind
      unbind?.()
      stopMaterials?.()
      unbind = undefined
      document = doc = change.doc
      base = change.base
      if (mounted) bindDocument(true)
      else mountStore()
      if (change.conflicts.length) onConflicts?.(change.conflicts)
      void persistGeneration(change)
     },
    })
    log = active

    /** Write the new generation to its own IndexedDB copies; the old ones stay until the server confirms. */
    async function persistGeneration(change: GenerationSwitch) {
     switching = true
     confirmed = false
     const nextName = 'physics-board-cloud-' + room + '-g' + change.generation
     const nextIdb = new IndexeddbPersistence(nextName, change.doc)
     const nextBase = new IndexeddbPersistence(nextName + '-base', change.base)
     outdated.push({ idb, baseIdb, docs: [change.previous, change.previousBase] })
     idb = nextIdb
     baseIdb = nextBase
     try {
      await Promise.all([nextIdb.whenSynced, nextBase.whenSynced])
      await Promise.all([confirmLocalCopy(nextIdb), confirmLocalCopy(nextBase)])
      if (disposed || idb !== nextIdb) return
      name = nextName
      rememberGeneration(room, { generation: change.generation, name })
      switching = false
      removeOutdated()
     } catch {
      // The earlier copy is kept; the next visit merges it again.
     }
    }

    function removeOutdated() {
     if (switching || !confirmed || !outdated.length || localGeneration(room)?.name !== name) return
     for (const copy of outdated.splice(0)) {
      void Promise.all([copy.idb?.clearData(), copy.baseIdb?.clearData()]).catch(() => {}).finally(() => copy.docs.forEach(item => item.destroy()))
     }
    }

    function bindDocument(merge: boolean) {
     unbind = bindCloudStore(document, boardStore, { merge })
     const materials = new CloudMaterials(document, room, client, active, async () => {
      boardStore._flushHistory()
      const working = idb!, baseline = baseIdb!
      await Promise.all([confirmLocalCopy(working), confirmLocalCopy(baseline)])
      if (disposed || working !== idb || !active.currentGeneration) throw new Error('Доска изменилась')
      rememberGeneration(room, { generation: active.currentGeneration, name: working.name })
      if (localGeneration(room)?.name !== working.name || cachedRoom(key) !== room) throw new Error('Локальная копия недоступна')
     })
     stopMaterials = materials.watch(items => { if (!disposed) onMaterials?.(items, materials) })
     onReady(materials)
    }

    function mountStore() {
     if (unbind) return
     moveLegacyPdfsToBoard(document, room)
     bindDocument(false)
     const presenceId = InstancePresenceRecordType.createId(crypto.randomUUID())
     stopPresence = react('sync cloud presence', () => {
      const info = getDefaultUserPresence(boardStore, getUserPreferences())
      if (info) active.setPresence(InstancePresenceRecordType.create({ ...info, id: presenceId }))
     })
     setStore(boardStore)
    }

    onStatus('connecting')
    active.start()
    if (hasLocalBoard) mountStore()
   } catch (cause) {
    if (disposed) return
    if (cause instanceof NewerBoardVersionError) {
     setError(outdatedMessage)
     onStatus('failed')
    } else if (!doc && !(cause instanceof CloudRoomNotFound)) {
     onStatus('offline')
     retry = setTimeout(open, 3000)
    } else {
     setError(cause instanceof Error ? cause.message : 'Не удалось открыть комнату')
     onStatus('failed')
    }
   }
  }

  onStatus('loading')
  void open()
  return () => {
   disposed = true
   if (retry) clearTimeout(retry)
   unbind?.()
   stopPresence?.()
   stopMaterials?.()
   void (async () => {
    await log?.stop()
    await Promise.all([idb?.destroy(), baseIdb?.destroy(), ...outdated.flatMap(copy => [copy.idb?.destroy(), copy.baseIdb?.destroy()])])
    doc?.destroy()
    base?.destroy()
   })()
  }
 // The room token uniquely identifies this mounted connection.
 // eslint-disable-next-line react-hooks/exhaustive-deps
 },[token])
 if(error===outdatedMessage)return <div className="sync-status" role="alert"><p>{error}</p><button type="button" onClick={()=>location.reload()}>Обновить страницу</button></div>
 if(error)return <div className="sync-status" role="alert">{error}</div>
 if(!store)return <div className="sync-status" role="status">Подключение к облачной комнате…</div>
 return <Tldraw licenseKey={process.env.NEXT_PUBLIC_TLDRAW_LICENSE_KEY} hideUi store={store} shapeUtils={boardShapeUtils} components={components} onMount={onMount}/>
}

/** Copy files on the board to the private bucket before publishing an invitation. */
export async function prepareCloudSnapshot(editor:Editor,roomId:string,snapshot:TLStoreSnapshot):Promise<TLStoreSnapshot>{
 const copy=structuredClone(snapshot)
 for(const record of Object.values(copy.store)){
  if(record.typeName!=='asset'||(record.type!=='image'&&!isFileAsset(record)))continue
  const url=await editor.resolveAssetUrl(record.id,{shouldResolveToOriginal:true})
  if(!url)throw new Error('Не удалось найти файл на доске')
  const response=await fetch(url)
  if(!response.ok)throw new Error('Не удалось прочитать файл на доске')
  const blob=await response.blob()
  const path=await uploadRoomMaterial(roomId,blob)
  record.props.src=`asset:cloud/${path}`
 }
 return copy
}
