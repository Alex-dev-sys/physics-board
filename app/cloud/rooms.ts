import type { SupabaseClient } from '@supabase/supabase-js'
import type { TLStoreSnapshot, IndexKey } from 'tldraw'
import { DocumentRecordType, PageRecordType, TLDOCUMENT_ID } from '@tldraw/tlschema'
import { createBoardSchema } from '../pdf-schema.mjs'
import * as Y from 'yjs'
import { ensureAnonymousSession, getCloudClient } from './client'
import { publishCloudUpdate } from './publish'
import { seedCloudDocument } from './store-binding'
import type { SharedMaterial } from './material-data'
import { encodeUpdate, uuidPattern } from './wire'

const bucket = 'board-materials'
const tokenPattern = /^[a-f0-9]{64}$/
export type CloudRoom = { id: string; revision: number; snapshot: TLStoreSnapshot }
export class CloudRoomNotFound extends Error {}
export class CloudAccessDenied extends Error {}

function newToken(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(32)), n => n.toString(16).padStart(2, '0')).join('')
}
function validateRoomId(id:string) {
  if (!uuidPattern.test(id)) throw new Error('Некорректный идентификатор комнаты')
}
function validateToken(token:string) {
  if (!tokenPattern.test(token)) throw new Error('Некорректная ссылка на комнату')
}

export async function createCloudRoom(snapshot: TLStoreSnapshot, client: SupabaseClient = getCloudClient()): Promise<{id:string;token:string}> {
  await ensureAnonymousSession(client)
  const token = newToken()
  const { data, error } = await client.rpc('create_board_room', { p_token: token, p_snapshot: snapshot })
  if (error || typeof data !== 'string') throw new Error('Не удалось создать облачную комнату')
  return { id: data, token }
}

/** Room registration still uses the legacy 12 MiB JSON column. The real
 * board is uploaded once, through the multipart checkpoint protocol, before
 * the invitation is exposed. No user data belongs in this placeholder. */
export function createPendingRoom(client = getCloudClient()) {
 const document = DocumentRecordType.create({ id: TLDOCUMENT_ID })
 const page = PageRecordType.create({ id: PageRecordType.createId('page'), name: 'Page 1', index: 'a1' as IndexKey })
 return createCloudRoom({
  store: { [document.id]: document, [page.id]: page },
  schema: createBoardSchema().serialize(),
 }, client)
}

export async function initializeCloudRoom(room: string, snapshot: TLStoreSnapshot, client = getCloudClient(), materials: SharedMaterial[] = []) {
 const doc = new Y.Doc()
 try {
  seedCloudDocument(doc, snapshot)
  if (materials.length) doc.transact(() => { for (const material of materials) doc.getMap('materials').set(material.id, material) })
  await publishCloudUpdate(client, room, encodeUpdate(Y.encodeStateAsUpdate(doc)), undefined, true)
 } finally {
  doc.destroy()
 }
}

export async function resolveCloudRoom(token: string, client = getCloudClient()): Promise<string> {
  validateToken(token)
  await ensureAnonymousSession(client)
  const { data: id, error: joinError } = await client.rpc('join_board_room', { p_token: token })
  if (joinError?.code === 'P0002') throw new CloudRoomNotFound('Комната не найдена или ссылка недействительна')
  if (joinError?.code === '42501') throw new CloudRoomNotFound('Доступ к комнате закрыт')
  if (joinError || typeof id !== 'string') throw new Error('Не удалось подключиться к комнате')
  return id
}

export async function joinCloudRoom(token: string, client: SupabaseClient = getCloudClient()): Promise<CloudRoom> {
  const id = await resolveCloudRoom(token, client)
  const { data, error } = await client.from('board_documents').select('room_id, snapshot, revision').eq('room_id',id).single()
  if (error || !data) throw new Error('Не удалось загрузить доску')
  return { id, revision: Number(data.revision), snapshot: data.snapshot as TLStoreSnapshot }
}

export async function uploadRoomMaterial(roomId:string, file:Blob, client:SupabaseClient=getCloudClient()):Promise<string> {
  validateRoomId(roomId)
  if (file.size > 50*1024*1024) throw new Error('Максимальный размер файла — 50 МБ')
  const extensions:Record<string,string> = {'image/png':'png','image/jpeg':'jpg','image/webp':'webp','image/gif':'gif','application/pdf':'pdf'}
  // Other files (Word, archives, …) are stored as opaque bytes, so the storage
  // domain never serves them as pages. The board keeps their name and type.
  const extension=extensions[file.type]??'bin'
  const contentType=extensions[file.type]?file.type:'application/octet-stream'
  const path=`${roomId}/${crypto.randomUUID()}.${extension}`
  // The Storage SDK puts Blobs into FormData. The browser uses the Blob's
  // own MIME type for that part, ignoring the upload option for raw bodies.
  const body=extension==='bin'?file.slice(0,file.size,contentType):file
  const { error }=await client.storage.from(bucket).upload(path,body,{contentType,upsert:false})
  if(error)throw new Error('Не удалось загрузить файл')
  return path
}

export async function getRoomMaterialUrl(roomId:string, path:string, client:SupabaseClient=getCloudClient()):Promise<string> {
  validateRoomId(roomId)
  if(!path.startsWith(`${roomId}/`) || path.slice(roomId.length+1).includes('/'))throw new Error('Некорректный путь к файлу')
  const {data,error}=await client.storage.from(bucket).createSignedUrl(path,3600)
  if(error||!data?.signedUrl)throw new Error('Не удалось открыть файл')
  return data.signedUrl
}


export type CloudRole = 'owner' | 'editor' | 'viewer'
export type CloudMember = { userId: string; role: Exclude<CloudRole, 'owner'>; joinedAt: string; you: boolean }

/** This browser's role in the room; the server checks it again on every write. */
export async function cloudRole(roomId: string, client: SupabaseClient = getCloudClient()): Promise<CloudRole> {
  validateRoomId(roomId)
  const { data: session } = await client.auth.getSession()
  const user = session.session?.user.id
  if (!user) throw new Error('Нет входа в браузере')
  const [room, member] = await Promise.all([
    client.from('board_rooms').select('owner_id').eq('id', roomId).maybeSingle(),
    client.from('board_members').select('role').eq('room_id', roomId).eq('user_id', user).maybeSingle(),
  ])
  if (room.error || member.error) throw new Error('Не удалось проверить права')
  if (room.data?.owner_id === user) return 'owner'
  if (!member.data) throw new CloudAccessDenied('Нет доступа к комнате')
  return member.data.role === 'viewer' ? 'viewer' : 'editor'
}

/** A new link for the role. It replaces the previous link for that role. */
export async function createCloudInvite(roomId: string, role: Exclude<CloudRole, 'owner'>, client: SupabaseClient = getCloudClient()): Promise<string> {
  validateRoomId(roomId)
  const token = newToken()
  const { error } = await client.rpc('create_board_invite', { p_room: roomId, p_token: token, p_role: role })
  if (error) throw new Error('Не удалось создать ссылку')
  return token
}

/** Stop new joins by the link of this role. Members who already joined stay until removed. */
export async function revokeCloudInvite(roomId: string, role: Exclude<CloudRole, 'owner'>, client: SupabaseClient = getCloudClient()) {
  validateRoomId(roomId)
  const { error } = await client.rpc('revoke_board_invite', { p_room: roomId, p_role: role })
  if (error) throw new Error('Не удалось отозвать ссылку')
}

export async function listCloudMembers(roomId: string, client: SupabaseClient = getCloudClient()): Promise<CloudMember[]> {
  validateRoomId(roomId)
  const { data: session } = await client.auth.getSession()
  const { data, error } = await client.from('board_members').select('user_id,role,joined_at').eq('room_id', roomId).order('joined_at')
  if (error || !data) throw new Error('Не удалось загрузить участников')
  return data.map(row => ({ userId: row.user_id, role: row.role === 'viewer' ? 'viewer' : 'editor', joinedAt: row.joined_at, you: row.user_id === session.session?.user.id }))
}

export async function setCloudMemberRole(roomId: string, userId: string, role: Exclude<CloudRole, 'owner'>, client: SupabaseClient = getCloudClient()) {
  validateRoomId(roomId)
  const { error } = await client.rpc('set_board_member_role', { p_room: roomId, p_user: userId, p_role: role })
  if (error) throw new Error('Не удалось изменить права')
}

export async function removeCloudMember(roomId: string, userId: string, client: SupabaseClient = getCloudClient()) {
  validateRoomId(roomId)
  const { error } = await client.rpc('remove_board_member', { p_room: roomId, p_user: userId })
  if (error) throw new Error('Не удалось закрыть доступ')
}
