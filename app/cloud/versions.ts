import type { SupabaseClient } from '@supabase/supabase-js'
import type { TLRecord, TLStoreSnapshot } from 'tldraw'
import * as Y from 'yjs'
import { getCloudClient } from './client'
import { isSharedMaterial, type SharedMaterial } from './material-data'
import { readCloudRecords } from './store-binding'
import { decodeUpdate } from './wire'
import { createPendingRoom, getRoomMaterialUrl, initializeCloudRoom, uploadRoomMaterial } from './rooms'
import { createBoardSchema } from '../pdf-schema.mjs'

export type BoardVersion = { id: string; name: string; createdAt: string; revision: number; generation: number; byYou: boolean }
export const lessonVersionNames = ['До урока', 'После урока'] as const

export class VersionRequestError extends Error {
 constructor(readonly status: number, readonly reason?: string) {
  super(status === 403 ? 'История доступна только владельцу доски' :
   reason === 'revision' ? 'Доска изменилась. Проверьте изменения и повторите действие.' :
   reason === 'limit' ? 'Сохранено слишком много версий. Удалите ненужные.' : 'Не удалось выполнить действие с версией')
 }
}

async function request<T>(room: string, body: Record<string, unknown>, client: SupabaseClient): Promise<T> {
 const { data } = await client.auth.getSession()
 if (!data.session) throw new VersionRequestError(401)
 const response = await fetch('/api/board-versions', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + data.session.access_token },
  body: JSON.stringify({ room, ...body }),
  signal: AbortSignal.timeout(45_000),
 })
 if (!response.ok) {
  const reason = await response.json().catch(() => null) as { reason?: string } | null
  throw new VersionRequestError(response.status, reason?.reason)
 }
 return response.json()
}

/** Saved versions, newest first, and the revision of the board as it is now. */
export const listVersions = (room: string, client = getCloudClient()) => request<{ revision: number; versions: BoardVersion[] }>(room, { action: 'list' }, client)
export const saveVersion = (room: string, name: string, client = getCloudClient()) => request<{ revision: number }>(room, { action: 'save', name }, client)
export const deleteVersion = (room: string, version: string, client = getCloudClient()) => request(room, { action: 'delete', version }, client)
export const readVersion = (room: string, version: string, client = getCloudClient()) => request<{ name: string; revision: number; payload: string }>(room, { action: 'get', version }, client)
/** Replace the board with the version; refused if the board changed after the given revision. */
export const restoreVersion = (room: string, version: string, revision: number, client = getCloudClient()) =>
 request<{ revision: number; generation: number }>(room, { action: 'restore', version, revision }, client)

/**
 * What a version holds, ready to become a new board: the records, the image
 * windows, and every file stored in the source room that must be copied.
 */
export function versionContents(payload: string, sourceRoom: string) {
 const doc = new Y.Doc()
 try {
  Y.applyUpdate(doc, decodeUpdate(payload))
  const records = structuredClone(readCloudRecords(doc)) as Record<string, TLRecord>
  const materials = [...doc.getMap('materials').values()].filter((value): value is SharedMaterial => isSharedMaterial(value, sourceRoom)).map(material => ({ ...material }))
  const files = new Set<string>()
  for (const record of Object.values(records)) {
   const src = record.typeName === 'asset' ? (record.props as { src?: unknown }).src : null
   if (typeof src === 'string' && src.startsWith(`asset:cloud/${sourceRoom}/`)) files.add(src.slice('asset:cloud/'.length))
  }
  for (const material of materials) files.add(material.path)
  return { records, materials, files: [...files] }
 } finally {
  doc.destroy()
 }
}

/** Point the copy at the files in the new room. Files that could not be copied are marked as missing. */
export function moveContents(contents: ReturnType<typeof versionContents>, copied: Map<string, string>): { snapshot: TLStoreSnapshot; materials: SharedMaterial[]; missing: string[] } {
 const records = structuredClone(contents.records)
 const missing: string[] = []
 for (const record of Object.values(records)) {
  if (record.typeName !== 'asset') continue
  const props = record.props as { src?: string | null; name?: string; title?: string }
  if (!props.src) {
   // The version was saved before this file finished uploading.
   if (record.type !== 'bookmark' || typeof record.meta.mimeType === 'string') missing.push(props.title || props.name || 'Файл')
   continue
  }
  if (!props.src.startsWith('asset:cloud/')) continue
  const target = copied.get(props.src.slice('asset:cloud/'.length))
  if (target) props.src = 'asset:cloud/' + target
  else {
   missing.push(props.title || props.name || 'Файл')
   props.src = null
   record.meta = { ...record.meta, uploadFailed: true }
  }
 }
 const materials = contents.materials.flatMap(material => {
  const target = copied.get(material.path)
  if (!target) missing.push(material.name)
  return target ? [{ ...material, path: target }] : []
 })
 return { snapshot: { store: records, schema: createBoardSchema().serialize() }, materials, missing }
}

/**
 * A new cloud board from a version. Files are copied into the new room's
 * folder; the source room is not changed. Returns the new room's link token
 * and the names of files that could not be copied.
 */
export async function restoreVersionAsCopy(room: string, version: string, client = getCloudClient()): Promise<{ token: string; missing: string[] }> {
 const { payload } = await readVersion(room, version, client)
 const contents = versionContents(payload, room)
 const created = await createPendingRoom(client)
 const copied = new Map<string, string>()
 for (const path of contents.files) {
  try {
   const response = await fetch(await getRoomMaterialUrl(room, path, client))
   if (!response.ok) throw new Error()
   copied.set(path, await uploadRoomMaterial(created.id, await response.blob(), client))
  } catch {
   // Listed as missing below.
  }
 }
 const moved = moveContents(contents, copied)
 await initializeCloudRoom(created.id, moved.snapshot, client, moved.materials)
 return { token: created.token, missing: moved.missing }
}
