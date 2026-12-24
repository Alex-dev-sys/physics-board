import { AssetRecordType, type TLAsset, type TLAssetId, type TLBookmarkAsset, type TLShape, type TLStoreSnapshot } from '@tldraw/tlschema'
import type { pdfShapeProps } from './pdf-schema.mjs'

type PdfProps = { [K in keyof typeof pdfShapeProps]: ReturnType<(typeof pdfShapeProps)[K]['validate']> }

declare module '@tldraw/tlschema' {
 interface TLGlobalShapePropsMap {
  pdf: PdfProps
 }
}

export type PdfShape = Extract<TLShape, { type: 'pdf' }>
export const pdfMimeType = 'application/pdf'
export const pdfWidth = 360

// tldraw stores non-visual file references as URL assets. The PDF bytes use
// the same IndexedDB or room-storage service as the editor's other files.
export function createPdfAsset(name: string, src: string | null, id: TLAssetId = AssetRecordType.createId()): TLBookmarkAsset {
 return {
  id, typeName: 'asset', type: 'bookmark',
  props: { title: name, description: '', favicon: '', image: '', src },
  meta: { mimeType: pdfMimeType },
 }
}

export function isPdfAsset(asset: TLAsset | undefined): asset is TLBookmarkAsset {
 return asset?.type === 'bookmark' && asset.meta.mimeType === pdfMimeType
}

export function isPdfFile(file: File) {
 return file.type === pdfMimeType || ((!file.type || file.type === 'application/octet-stream') && /\.pdf$/i.test(file.name))
}

/** Any file placed on the board as a card: a PDF, a Word document or another file. */
export function createFileAsset(file: File, src: string | null = null): TLBookmarkAsset {
 if (isPdfFile(file)) return createPdfAsset(file.name, src)
 return {
  id: AssetRecordType.createId(), typeName: 'asset', type: 'bookmark',
  props: { title: file.name, description: '', favicon: '', image: '', src },
  meta: { mimeType: file.type || 'application/octet-stream', size: file.size },
 }
}

/** Bookmark assets made by the board carry the file's type; link previews do not. */
export function isFileAsset(asset: TLAsset | undefined): asset is TLBookmarkAsset {
 return asset?.type === 'bookmark' && typeof asset.meta.mimeType === 'string'
}

export const docxMimeType = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'

export function isDocxAsset(asset: TLAsset | undefined): boolean {
 return isFileAsset(asset) && (asset.meta.mimeType === docxMimeType || /\.docx$/i.test(asset.props.title))
}

/** Images keep opening in windows; every other file becomes a card on the board. */
export function isBoardFile(file: File) {
 return isPdfFile(file) || !file.type.startsWith('image/')
}

/** The editor keeps files of deleted objects for undo. They must not be shared with a room. */
export function removeUnusedAssets({ store }: TLStoreSnapshot) {
 const ids = new Set(Object.values(store).flatMap(record => record.typeName === 'shape' && 'assetId' in record.props ? [record.props.assetId] : []))
 for (const record of Object.values(store)) {
  if (record.typeName === 'asset' && !ids.has(record.id)) delete store[record.id]
 }
}
