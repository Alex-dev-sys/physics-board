'use client'
import { useEffect, useState } from 'react'
import { IndexeddbPersistence } from 'y-indexeddb'
import * as Y from 'yjs'
import { Tldraw, createTLStore, getUserPreferences, getDefaultUserPresence, InstancePresenceRecordType, react, type Editor, type TLAssetStore, type TLComponents, type TLInstancePresence, type TLRecord, type TLStore, type TLStoreSnapshot } from 'tldraw'
import { getCloudClient, ensureAnonymousSession } from './client'
import { CloudAccessDenied, CloudRoomNotFound, cloudRole, resolveCloudRoom, getRoomMaterialUrl, uploadRoomMaterial, type CloudRole } from './rooms'
import { CloudSyncRequestError } from './publish'
import { LiveEdits } from './live-edits'
import { CloudUpdateLog, type CloudSyncStatus, type GenerationSwitch } from './update-log'
import { bindCloudStore, readCloudRecords, moveLegacyPdfsToBoard, NewerBoardVersionError, validateCloudDocument } from './store-binding'

const outdatedMessage = 'Доска создана в новой версии приложения. Обновите страницу — ваши правки сохранены в этом браузере.'
import { CloudMaterials, type SharedMaterial } from './materials'
import { readSide, rebasedDocument } from './rebase'
import { unsavedUpdate, uuidPattern } from './wire'
import { isFileAsset } from '../pdf-assets'
import { boardEditorOptions, boardShapeUtils } from '../board-shapes'
import { createBoardSchema } from '../pdf-schema.mjs'
import { commitLocalCopy } from './local-copy'

/** whenSynced alone never settles if the browser refuses to open the database. */
function opened(persistence: IndexeddbPersistence) {
 return Promise.race([persistence.whenSynced, persistence._db.then(() => persistence.whenSynced)])
}

/** Mark a local copy as used by this tab, so another tab does not delete it. Returns the release. */
function holdCopy(name: string): () => Promise<unknown> {
 if (!navigator.locks) return async () => {}
 let release = () => {}
 const held = new Promise<void>(resolve => { release = resolve })
 const done = navigator.locks.request('physics-board-copy-' + name, { mode: 'shared' }, () => held).catch(() => {})
 return () => { release(); return done }
}

/** Everything stored in a copy, including edits another tab wrote there. */
async function storedCopy(persistence: IndexeddbPersistence): Promise<Y.Doc> {
 const db = await persistence._db
 const updates = await new Promise<Uint8Array[]>((resolve, reject) => {
  const read = db.transaction('updates').objectStore('updates').getAll()
  read.onsuccess = () => resolve(read.result)
  read.onerror = () => reject(read.error)
 })
 const doc = new Y.Doc()
 doc.transact(() => { for (const update of updates) Y.applyUpdate(doc, update) })
 return doc
}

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

export function CloudCanvas({token,onMount,components,onStatus,onReady,onMaterials,onConflicts,onAccess,onLocalFailure}:{token:string;onMount:(editor:Editor)=>void;components?:TLComponents;onStatus:(status:CloudSyncStatus|'loading'|'failed')=>void;onReady:(materials:CloudMaterials)=>void;onMaterials?:(items:SharedMaterial[],materials:CloudMaterials)=>void;onConflicts?:(records:TLRecord[])=>void;onAccess?:(room:string,role:CloudRole|null)=>void;onLocalFailure?:()=>void}){
 const [store,setStore]=useState<TLStore|null>(null),[error,setError]=useState('')
 useEffect(()=>{
  let disposed = false
  let doc: Y.Doc | undefined, idb: IndexeddbPersistence | undefined, log: CloudUpdateLog | undefined
  let base: Y.Doc | undefined, baseIdb: IndexeddbPersistence | undefined
  // Copies of an earlier generation, removed once the server confirms the new one.
  const outdated: { idb?: IndexeddbPersistence; baseIdb?: IndexeddbPersistence; docs: [Y.Doc, Y.Doc]; release: () => Promise<unknown> }[] = []
  let release: () => Promise<unknown> = async () => {}
  // The library does not report failed writes, such as a full disk.
  const watchWrites = (persistence: IndexeddbPersistence) => {
   void persistence._db.then(db => db.addEventListener('abort', () => { if (!disposed) onLocalFailure?.() })).catch(() => {})
  }
  let live: LiveEdits | undefined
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
    const openCopy = async () => {
     doc = new Y.Doc()
     base = new Y.Doc()
     release = holdCopy(name)
     idb = new IndexeddbPersistence(name, doc)
     baseIdb = new IndexeddbPersistence(name + '-base', base)
     try {
      await Promise.all([opened(idb), opened(baseIdb)])
      watchWrites(idb)
      watchWrites(baseIdb)
     } catch {
      // Without a local copy the room still works while it is connected.
      for (const broken of [idb, baseIdb]) void broken.destroy().catch(() => {})
      idb = baseIdb = undefined
      if (!disposed) onLocalFailure?.()
     }
     return { doc, base }
    }
    let copy = await openCopy()
    if (disposed) return
    let hasLocalBoard = false
    try {
     if (copy.doc.store.pendingStructs || copy.doc.store.pendingDs) throw new Error('Некорректная локальная копия')
     hasLocalBoard = Object.keys(validateCloudDocument(copy.doc, true)).length > 0
    } catch (cause) {
     // Objects from a newer version are not damage: keep the copy and ask for a reload.
     if (cause instanceof NewerBoardVersionError) throw cause
     // One unreadable record must not cost the other unsent edits: start a new copy and leave this one in place.
     console.warn('The local copy of the room is damaged and was set aside', name)
     await Promise.all([idb?.destroy(), baseIdb?.destroy()])
     await release()
     copy.doc.destroy()
     copy.base.destroy()
     if (disposed) return
     name = 'physics-board-cloud-' + room + '-r' + Date.now()
     copy = await openCopy()
     if (disposed) return
    }
    let document = copy.doc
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
    let rejoined = false
    const roleKey = 'physics-board-role-' + room
    /** Old PDF windows become board objects. That is an edit, so a viewer leaves it to an editor. */
    function moveLegacyPdfs() {
     let role: string | null | undefined = access
     if (role === undefined) try { role = localStorage.getItem(roleKey) } catch { /* Private browsing. */ }
     if (role !== 'viewer') moveLegacyPdfsToBoard(document, room)
    }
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
      // The browser may have lost its sign-in while the invitation still works. A removed member is refused here too.
      if (!rejoined) {
       try {
        const joined = await resolveCloudRoom(token, client)
        rejoined = true
        if (joined === room) return showRole(await cloudRole(room, client))
       } catch (cause) {
        if (!(cause instanceof CloudRoomNotFound || cause instanceof CloudAccessDenied)) throw cause
        rejoined = true
       }
      }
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
      moveLegacyPdfs()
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
     live?.setPeers(peers.length)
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
     base: copy.base,
     flush: () => boardStore._flushHistory(),
     previewed: () => !!live?.active,
     drawing: () => !!live?.busy,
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
     outdated.push({ idb, baseIdb, docs: [change.previous, change.previousBase], release })
     release = holdCopy(nextName)
     idb = nextIdb
     baseIdb = nextBase
     try {
      await Promise.all([opened(nextIdb), opened(nextBase)])
      watchWrites(nextIdb)
      watchWrites(nextBase)
      await Promise.all([confirmLocalCopy(nextIdb), confirmLocalCopy(nextBase)])
      if (disposed || idb !== nextIdb) return
      name = nextName
      rememberGeneration(room, { generation: change.generation, name })
      switching = false
      removeOutdated()
     } catch {
      // The earlier copy is kept; the next visit merges it again.
      if (!disposed) onLocalFailure?.()
     }
    }

    function removeOutdated() {
     if (switching || !confirmed || !outdated.length || localGeneration(room)?.name !== name) return
     for (const copy of outdated.splice(0)) void removeCopy(copy).catch(() => {/* The copy stays on the device. */})
    }

    async function removeCopy(copy: (typeof outdated)[number]) {
     const [previous] = copy.docs
     if (copy.idb && adoptLeftovers(previous, await storedCopy(copy.idb))) {
      // Remove the copy after the server confirms these edits as well.
      if (disposed) void Promise.all([copy.idb.destroy(), copy.baseIdb?.destroy(), copy.release()])
      else outdated.push(copy)
      return
     }
     await copy.release()
     const clear = async () => {
      await Promise.all([copy.idb?.clearData(), copy.baseIdb?.clearData()])
     }
     // Another tab may still write to this copy; the last tab to leave it removes it.
     if (navigator.locks) await navigator.locks.request('physics-board-copy-' + copy.idb?.name, { ifAvailable: true }, lock => lock ? clear() : undefined)
     else await clear()
     copy.docs.forEach(item => item.destroy())
    }

    /** Move edits another tab left in an earlier copy to the current document. Returns whether there were any. */
    function adoptLeftovers(previous: Y.Doc, storedDoc: Y.Doc): boolean {
     const next = new Y.Doc()
     try {
      if (disposed || !unsavedUpdate(storedDoc, previous)) return false
      boardStore._flushHistory()
      const rebased = rebasedDocument(Y.encodeStateAsUpdate(document), readSide(previous), readSide(storedDoc))
      Y.applyUpdate(previous, Y.encodeStateAsUpdate(storedDoc))
      Y.applyUpdate(next, Y.encodeStateAsUpdate(rebased.doc))
      rebased.doc.destroy()
      // Applied as an update from elsewhere, so the editor shows it and the log sends it.
      if (rebased.changed) {
       confirmed = false
       Y.applyUpdate(document, Y.encodeStateAsUpdate(next, Y.encodeStateVector(document)), 'other-tab')
      }
      if (rebased.conflicts.length) onConflicts?.(rebased.conflicts)
      return rebased.changed
     } finally {
      next.destroy()
      storedDoc.destroy()
     }
    }

    function bindDocument(merge: boolean) {
     unbind = bindCloudStore(document, boardStore, { merge, holds: (id, record) => !!live?.holds(id, record) })
     live?.reset()
     const materials = new CloudMaterials(document, room, client, active, async () => {
      boardStore._flushHistory()
      const working = idb, baseline = baseIdb
      if (!working || !baseline) throw new Error('Локальная копия недоступна')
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
     moveLegacyPdfs()
     bindDocument(false)
     const presenceId = InstancePresenceRecordType.createId(crypto.randomUUID())
     stopPresence = react('sync cloud presence', () => {
      const info = getDefaultUserPresence(boardStore, getUserPreferences())
      if (info) active.setPresence(InstancePresenceRecordType.create({ ...info, id: presenceId }))
     })
     live = new LiveEdits(client, room, boardStore, () => readCloudRecords(document), () => access === 'owner' || access === 'editor')
     live.start()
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
   live?.stop()
   stopPresence?.()
   stopMaterials?.()
   void (async () => {
    await log?.stop()
    await Promise.all([idb?.destroy(), baseIdb?.destroy(), ...outdated.flatMap(copy => [copy.idb?.destroy(), copy.baseIdb?.destroy(), copy.release()]), release()])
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
 return <Tldraw licenseKey={process.env.NEXT_PUBLIC_TLDRAW_LICENSE_KEY} hideUi store={store} shapeUtils={boardShapeUtils} components={components} options={boardEditorOptions} onMount={onMount}/>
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
