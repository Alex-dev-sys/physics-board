import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import * as Y from 'yjs'
import { isSharedMaterial } from '../../cloud/material-data'
import { readCloudRecords, validateCloudDocument } from '../../cloud/store-binding'
import { uuidPattern } from '../../cloud/wire'
import { createBoardSchema } from '../../pdf-schema.mjs'

type Checkpoint = { revision: number; generation: number; payload: string }
type RequestBody = { room: string; action: 'save' | 'list' | 'get' | 'restore' | 'delete'; name?: string; version?: string; revision?: number }

const maxVersions = 30
const backupName = 'Перед восстановлением'

/** Files the board uses, as storage paths inside the room's folder. */
function materialPaths(doc: Y.Doc, room: string): string[] {
 const paths = new Set<string>()
 for (const record of Object.values(readCloudRecords(doc))) {
  const src = record.typeName === 'asset' ? (record.props as { src?: unknown }).src : null
  if (typeof src === 'string' && src.startsWith(`asset:cloud/${room}/`)) paths.add(src.slice('asset:cloud/'.length))
 }
 for (const material of doc.getMap('materials').values()) if (isSharedMaterial(material, room)) paths.add(material.path)
 return [...paths]
}

function openDocument(payload: string, room: string): Y.Doc {
 const doc = new Y.Doc()
 try {
  Y.applyUpdate(doc, Buffer.from(payload, 'base64'))
  validateCloudDocument(doc)
  return doc
 } catch (error) {
  doc.destroy()
  throw error
 }
}

async function checkpoint(db: SupabaseClient, room: string) {
 const { data, error } = await db.from('board_checkpoints').select('revision,generation,payload').eq('room_id', room).maybeSingle<Checkpoint>()
 if (error) throw error
 return data && { ...data, generation: Number(data.generation ?? 1) }
}

async function saveVersion(db: SupabaseClient, room: string, author: string, name: string, current: Checkpoint) {
 const doc = openDocument(current.payload, room)
 try {
  const { error } = await db.from('board_versions').insert({
   room_id: room, name, author_id: author, revision: current.revision, generation: current.generation,
   schema: createBoardSchema().serialize(), material_paths: materialPaths(doc, room), payload: current.payload,
  })
  if (error) throw error
 } finally {
  doc.destroy()
 }
}

/**
 * Named versions for the room owner: save the confirmed board, list, read one
 * for a preview or a copy, and restore over the current board. Restoring
 * first saves the current board as a version, refuses if the board changed
 * since the owner looked (HTTP 409), and starts a new generation so every
 * client merges its pending edits instead of replaying old operations.
 */
export async function POST(request: Request) {
 const url = process.env.NEXT_PUBLIC_SUPABASE_URL
 const secret = process.env.SUPABASE_SECRET_KEY
 if (!url || !secret) return new Response(null, { status: 503 })
 const token = request.headers.get('authorization')?.match(/^Bearer ([^\s]+)$/i)?.[1]
 if (!token) return new Response(null, { status: 401 })
 if (Number(request.headers.get('content-length')) > 4096) return new Response(null, { status: 413 })
 let body: RequestBody
 try {
  body = await request.json()
 } catch {
  return new Response(null, { status: 400 })
 }
 if (!body || typeof body.room !== 'string' || !uuidPattern.test(body.room) || !['save', 'list', 'get', 'restore', 'delete'].includes(body.action) ||
  body.action === 'save' && (typeof body.name !== 'string' || !body.name.trim() || body.name.length > 60) ||
  (body.action === 'get' || body.action === 'restore' || body.action === 'delete') && (typeof body.version !== 'string' || !uuidPattern.test(body.version)) ||
  body.action === 'restore' && !Number.isSafeInteger(body.revision)) return new Response(null, { status: 400 })

 const db = createClient(url, secret, { auth: { autoRefreshToken: false, persistSession: false } })
 try {
  const { data: { user }, error: authError } = await db.auth.getUser(token)
  if (authError || !user) return new Response(null, { status: 401 })
  const owner = await db.from('board_rooms').select('id').eq('id', body.room).eq('owner_id', user.id).maybeSingle()
  if (owner.error) throw owner.error
  // History belongs to the owner only.
  if (!owner.data) return new Response(null, { status: 403 })

  if (body.action === 'list') {
   const { data, error } = await db.from('board_versions').select('id,name,author_id,created_at,revision,generation')
    .eq('room_id', body.room).order('created_at', { ascending: false })
   if (error) throw error
   const current = await checkpoint(db, body.room)
   return Response.json({ revision: current?.revision ?? 0, versions: data.map(row => ({ id: row.id, name: row.name, createdAt: row.created_at, revision: row.revision, generation: row.generation, byYou: row.author_id === user.id })) })
  }

  if (body.action === 'get') {
   const { data, error } = await db.from('board_versions').select('name,revision,payload').eq('room_id', body.room).eq('id', body.version).maybeSingle()
   if (error) throw error
   if (!data) return new Response(null, { status: 404 })
   return Response.json(data)
  }

  if (body.action === 'delete') {
   // Its files become deletable again once no other version uses them.
   const { error } = await db.from('board_versions').delete().eq('room_id', body.room).eq('id', body.version)
   if (error) throw error
   return Response.json({ deleted: true })
  }

  const current = await checkpoint(db, body.room)
  if (!current) return new Response(null, { status: 409 })
  const { data: existing, error: countError } = await db.from('board_versions').select('id').eq('room_id', body.room)
  if (countError) throw countError

  if (body.action === 'save') {
   if (existing.length >= maxVersions) return Response.json({ reason: 'limit' }, { status: 409 })
   try {
    await saveVersion(db, body.room, user.id, body.name!.trim(), current)
   } catch (error) {
    if (error instanceof Error && !('code' in error)) return new Response(null, { status: 422 })
    throw error
   }
   return Response.json({ revision: current.revision })
  }

  // Restore over the current board.
  if (current.revision !== body.revision) return Response.json({ reason: 'revision', revision: current.revision }, { status: 409 })
  const { data: version, error: versionError } = await db.from('board_versions').select('payload').eq('room_id', body.room).eq('id', body.version).maybeSingle()
  if (versionError) throw versionError
  if (!version) return new Response(null, { status: 404 })
  try {
   openDocument(version.payload, body.room).destroy()
  } catch {
   return new Response(null, { status: 422 })
  }
  if (existing.length >= maxVersions) return Response.json({ reason: 'limit' }, { status: 409 })
  await saveVersion(db, body.room, user.id, backupName, current)
  const next = { revision: current.revision + 1, generation: current.generation + 1 }
  const write = await db.from('board_checkpoints').update({ ...next, payload: version.payload })
   .eq('room_id', body.room).eq('revision', current.revision).eq('generation', current.generation).select('revision').maybeSingle()
  if (write.error) throw write.error
  // Someone wrote between the check and the switch: the preview must be refreshed.
  if (!write.data) return Response.json({ reason: 'revision' }, { status: 409 })
  return Response.json(next)
 } catch (error) {
  console.error('Board version request failed', error instanceof Error ? error.message : 'unknown')
  return new Response(null, { status: 503 })
 }
}
