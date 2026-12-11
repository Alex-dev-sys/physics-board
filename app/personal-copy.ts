import type { Editor, TLRecord } from 'tldraw'
// @ts-expect-error tldraw 4.5.12 exports this class at runtime but omits its internal API from declarations.
import { LocalIndexedDb } from 'tldraw'
import { isFileAsset } from './pdf-assets'
import { createPersonalBoard, nameLimit, type WorkspaceBoard } from './workspace-data'

export function personalPersistenceKey(id: string) {
 return id === 'default' ? 'physics-board-v1' : `physics-board-v1-${id}`
}

/**
 * Copy the open board, with its files, into a new personal board in this
 * browser. Used when a room cannot take more edits, so the lesson can go on.
 * Returns the new board and the names of files that could not be copied.
 */
export async function savePersonalCopy(editor: Editor, title: string, overrides: TLRecord[] = [], suffix = 'копия'): Promise<{ board: WorkspaceBoard; missing: string[] }> {
 editor.store._flushHistory()
 const records = structuredClone(editor.store.getStoreSnapshot('document').store) as Record<string, TLRecord>
 // This browser's versions of objects the server kept differently, restored in the copy.
 for (const record of overrides) records[record.id] = structuredClone(record)
 const copyTitle = `${title} — ${suffix}`.slice(0, nameLimit)
 const board = createPersonalBoard(copyTitle)
 const db = new LocalIndexedDb(personalPersistenceKey(board.id))
 const missing: string[] = []
 try {
  for (const record of Object.values(records)) {
   if (record.typeName !== 'asset' || (record.type !== 'image' && !isFileAsset(record)) || !record.props.src) continue
   try {
    const url = await editor.resolveAssetUrl(record.id, { shouldResolveToOriginal: true })
    const response = url ? await fetch(url) : null
    if (!response?.ok) throw new Error()
    await db.storeAsset(record.id, await response.blob())
    // tldraw's local asset store keeps each file under its asset id.
    record.props.src = record.id
   } catch {
    missing.push((record.type === 'image' ? record.props.name : record.props.title) || 'Файл')
    record.props.src = null
    record.meta = { ...record.meta, uploadFailed: true }
   }
  }
  await db.storeSnapshot({ schema: editor.store.schema, snapshot: records })
 } finally {
  await db.close()
 }
 return { board, missing }
}
