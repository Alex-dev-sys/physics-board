import type { Editor } from 'tldraw'
import { isFileAsset } from './pdf-assets'

// Failed cards outlive the upload promise and even a reload. A deleted card
// must stop blocking navigation, even when its asset remains in undo history.
export function failedCards(editor: Editor | null): string[] {
 if (!editor || editor.isDisposed) return []
 const failed = new Set<string>()
 for (const shape of editor.store.query.records('shape').get()) {
  if (shape.type !== 'pdf') continue
  const asset = editor.getAsset(shape.props.assetId)
  if (isFileAsset(asset) && (asset.meta.uploadFailed || (!asset.props.src && !uploads.has(asset.id)))) failed.add(asset.props.title)
 }
 return [...failed]
}

/**
 * Files this browser is still sending: cards on the board (PDF, Word, other
 * files) and picture windows in a room. While any is pending, the board does
 * not report a complete save and does not hand out a link as ready.
 */
export type PendingUpload = { id: string; name: string; scope: string }

const uploads = new Map<string, PendingUpload & { done: Promise<boolean> }>()
const listeners = new Set<() => void>()
let snapshot: PendingUpload[] = []

function changed() {
 snapshot = [...uploads.values()].map(({ id, name, scope }) => ({ id, name, scope }))
 for (const listener of listeners) listener()
}

/** Track an upload until it settles. The promise resolves to whether it succeeded. */
export function trackUpload(upload: PendingUpload, work: Promise<unknown>) {
 const done = work.then(() => true, () => false).finally(() => {
  if (uploads.get(upload.id)?.done === done) {
   uploads.delete(upload.id)
   changed()
  }
 })
 uploads.set(upload.id, { ...upload, done })
 changed()
 return done
}

export function pendingUploads(scope?: string): PendingUpload[] {
 return scope === undefined ? snapshot : snapshot.filter(upload => upload.scope === scope)
}

export function subscribeUploads(listener: () => void) {
 listeners.add(listener)
 return () => { listeners.delete(listener) }
}

/** Wait for the uploads of one board; returns the names of files that failed. */
export async function settleUploads(scope: string, timeout = 120_000): Promise<{ failed: string[]; waiting: string[] }> {
 const current = [...uploads.values()].filter(upload => upload.scope === scope)
 let timer: ReturnType<typeof setTimeout> | undefined
 const expired = new Promise<'timeout'>(resolve => { timer = setTimeout(() => resolve('timeout'), timeout) })
 const results = await Promise.all(current.map(upload => Promise.race([upload.done, expired])))
 clearTimeout(timer)
 return {
  failed: current.filter((_, index) => results[index] === false).map(upload => upload.name),
  waiting: current.filter((_, index) => results[index] === 'timeout').map(upload => upload.name),
 }
}
