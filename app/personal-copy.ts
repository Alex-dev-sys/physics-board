import { AssetRecordType, createShapeId, type Editor, type IndexKey, type TLRecord } from 'tldraw'
// @ts-expect-error tldraw 4.5.12 exports this class at runtime but omits its internal API from declarations.
import { LocalIndexedDb } from 'tldraw'
import { isFileAsset } from './pdf-assets'
import { getIndexAbove } from '@tldraw/utils'
import { nameLimit, saveBoard, type WorkspaceBoard } from './workspace-data'

export function personalPersistenceKey(id: string) {
 return id === 'default' ? 'physics-board-v1' : `physics-board-v1-${id}`
}

/**
 * Copy the open board, with its files, into a new personal board in this
 * browser. Used when a room cannot take more edits, so the lesson can go on.
 * Returns the new board and the names of files that could not be copied.
 */
export async function savePersonalCopy(editor: Editor, title: string, overrides: TLRecord[] = [], suffix = 'копия', pictures: { name: string; url: string }[] = []): Promise<{ board: WorkspaceBoard; missing: string[] }> {
 editor.store._flushHistory()
 const records = structuredClone(editor.store.getStoreSnapshot('document').store) as Record<string, TLRecord>
 // This browser's versions of objects the server kept differently, restored in the copy.
 for (const record of overrides) records[record.id] = structuredClone(record)
 const copyTitle = `${title} — ${suffix}`.slice(0, nameLimit)
 const board: WorkspaceBoard = { id: crypto.randomUUID(), kind: 'personal', title: copyTitle, openedAt: Date.now() }
 const db = new LocalIndexedDb(personalPersistenceKey(board.id))
 const missing: string[] = []
 try {
  for (const record of Object.values(records)) {
   if (record.typeName !== 'asset' || (record.type !== 'image' && !isFileAsset(record))) continue
   try {
    if (!record.props.src) throw new Error()
    // Resolve this record, not the editor's: a recovered version may point at another file.
    const url = await editor.store.props.assets.resolve(record, { screenScale: 1, steppedScreenScale: 1, dpr: 1, networkEffectiveType: null, shouldResolveToOriginal: true })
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
  // Picture windows of a room are not board objects; in the copy they become images below the drawing.
  const page = editor.getCurrentPage()
  let index = Object.values(records).flatMap(record => record.typeName === 'shape' && record.parentId === page.id ? [record.index] : []).sort().pop() as IndexKey | undefined
  const below = editor.getCurrentPageBounds()
  let x = below?.minX ?? 0
  for (const picture of pictures) {
   try {
    const response = await fetch(picture.url)
    if (!response.ok) throw new Error()
    const blob = await response.blob()
    const bitmap = await createImageBitmap(blob)
    const { width: w, height: h } = bitmap
    bitmap.close()
    const asset = AssetRecordType.create({
     id: AssetRecordType.createId(), type: 'image',
     props: { name: picture.name, src: null, w, h, mimeType: blob.type, isAnimated: false },
    })
    await db.storeAsset(asset.id, blob)
    if (asset.type === 'image') asset.props.src = asset.id
    const scale = Math.min(1, 480 / w)
    index = getIndexAbove(index)
    const shape = editor.store.schema.types.shape.create({
     id: createShapeId(), type: 'image', parentId: page.id, index, x, y: (below?.maxY ?? 0) + 40,
     props: { ...editor.getShapeUtil('image').getDefaultProps(), assetId: asset.id, w: w * scale, h: h * scale },
    } as never) as TLRecord
    records[asset.id] = asset
    records[shape.id] = shape
    x += w * scale + 24
   } catch {
    missing.push(picture.name)
   }
  }
  await db.storeSnapshot({ schema: editor.store.schema, snapshot: records })
 } finally {
  await db.close()
 }
 // Listed only once its contents are stored.
 saveBoard(board)
 return { board, missing }
}
