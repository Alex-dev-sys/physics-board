import type { SupabaseClient } from '@supabase/supabase-js'
import { POST } from '../app/api/board-sync/route'

// tldraw may wait for frames, which Node does not have.
globalThis.requestAnimationFrame ??= callback => Number(setTimeout(() => callback(Date.now()), 16))
globalThis.cancelAnimationFrame ??= clearTimeout

export type Role = 'owner' | 'editor' | 'viewer'
type Row = Record<string, unknown>

/**
 * An in-memory stand-in for the Supabase project: PostgREST tables and auth
 * for the sync route, and a browser client for CloudUpdateLog. Each user is
 * identified by an access token. Only the requests the app makes are served.
 */
export function fakeCloud(room: string) {
 const tables: Record<string, Row[]> = { board_checkpoints: [], board_members: [], board_rooms: [], board_versions: [], board_updates: [] }
 const offline = new Set<string>()
 const dropResponse = new Set<string>()
 const users = new Map<string, string>()
 const requests: { token: string; status: number }[] = []

 const matches = (row: Row, url: URL) => [...url.searchParams].every(([key, value]) => {
  if (['select', 'order', 'limit', 'or'].includes(key)) return true
  const [op, ...rest] = value.split('.')
  const expected = rest.join('.')
  if (op === 'eq') return String(row[key]) === expected
  if (op === 'gt') return Number(row[key]) > Number(expected)
  if (op === 'lt') return String(row[key]) < expected
  if (op === 'in') return expected.slice(1, -1).split(',').includes(String(row[key]))
  return true
 })

 async function database(request: Request): Promise<Response> {
  const url = new URL(request.url)
  const table = url.pathname.split('/').pop()!
  if (url.pathname.endsWith('/auth/v1/user')) {
   const token = request.headers.get('authorization')?.slice(7) ?? ''
   const id = users.get(token)
   return id ? Response.json({ id, aud: 'authenticated' }) : Response.json({ message: 'invalid' }, { status: 401 })
  }
  if (table === 'commit_board_version') {
   const { p_room, p_actor, p_revision, p_generation, p_name, p_schema, p_paths, p_restore } = await request.json()
   if (!tables.board_rooms.some(row => row.id === p_room && row.owner_id === p_actor))
    return Response.json({ code: '42501', message: 'owner only' }, { status: 403 })
   const current = tables.board_checkpoints.find(row => row.room_id === p_room)
   if (!current || current.revision !== p_revision || current.generation !== p_generation)
    return Response.json({ reason: 'revision', revision: current?.revision })
   const versions = tables.board_versions.filter(row => row.room_id === p_room)
   const restore = versions.find(row => row.id === p_restore)
   if (p_restore && !restore) return Response.json({ reason: 'missing' })
   if (versions.length >= 30) return Response.json({ reason: 'limit' })
   tables.board_versions.push({ ...current, id: crypto.randomUUID(), created_at: new Date().toISOString(),
    name: p_name, author_id: p_actor, schema: p_schema, material_paths: p_paths })
   if (!restore) return Response.json({ revision: p_revision })
   Object.assign(current, { revision: p_revision + 1, generation: p_generation + 1, payload: restore.payload })
   return Response.json({ revision: current.revision, generation: current.generation })
  }
  if (table === 'commit_board_checkpoint') {
   const { p_room, p_actor, p_revision, p_generation, p_next, p_payload } = await request.json()
   if (!tables.board_members.some(row => row.room_id === p_room && row.user_id === p_actor && row.role === 'editor'))
    return Response.json({ code: '42501', message: 'membership revoked' }, { status: 403 })
   const current = tables.board_checkpoints.find(row => row.room_id === p_room)
   if (current ? current.revision !== p_revision || current.generation !== p_generation : p_revision !== 0) return Response.json(false)
   const next = { room_id: p_room, revision: p_revision + 1, generation: p_next, payload: p_payload }
   if (current) Object.assign(current, next)
   else tables.board_checkpoints.push(next)
   return Response.json(true)
  }
  const rows = tables[table]
  if (!rows) throw new Error('Unexpected fixture request ' + url.pathname)
  if (request.method === 'GET') return Response.json(rows.filter(row => matches(row, url)))
  if (request.method === 'POST') {
   const body = await request.json()
   for (const row of Array.isArray(body) ? body : [body]) {
    if (table === 'board_checkpoints' && rows.some(existing => existing.room_id === row.room_id)) return Response.json({ code: '23505' }, { status: 409 })
    rows.push(table === 'board_versions' ? { id: crypto.randomUUID(), created_at: new Date().toISOString(), ...row } : { ...row })
   }
   return Response.json(Array.isArray(body) ? body : [body], { status: 201 })
  }
  if (request.method === 'PATCH') {
   const body = await request.json()
   const changed = rows.filter(row => matches(row, url))
   for (const row of changed) Object.assign(row, body)
   return Response.json(changed)
  }
  if (request.method === 'DELETE') {
   tables[table] = rows.filter(row => !matches(row, url))
   return new Response(null, { status: 204 })
  }
  throw new Error('Unexpected method ' + request.method)
 }

 const originalFetch = globalThis.fetch
 const fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
  const request = new Request(new URL(String(input instanceof Request ? input.url : input), 'https://fixture.invalid'), init)
  const url = new URL(request.url)
  if (url.pathname === '/api/board-sync') {
   const token = request.headers.get('authorization')?.slice(7) ?? ''
   if (offline.has(token)) throw new TypeError('Failed to fetch')
   const response = await POST(request)
   requests.push({ token, status: response.status })
   if (dropResponse.delete(token)) throw new TypeError('The response was lost')
   return response
  }
  return database(request)
 }

 /** The client a browser uses: reads go straight to the tables under row-level security. */
 function client(token: string): SupabaseClient {
  const channel = { on: () => channel, subscribe: () => channel, send: async () => 'ok', track: async () => 'ok', presenceState: () => ({}) }
  const read = (table: string) => {
   const filters: [string, string, unknown][] = []
   const query = {
    select: () => query,
    eq: (key: string, value: unknown) => { filters.push(['eq', key, value]); return query },
    gt: (key: string, value: unknown) => { filters.push(['gt', key, value]); return query },
    order: () => query,
    maybeSingle: async () => {
     if (offline.has(token)) return { data: null, error: { message: 'Failed to fetch' } }
     const user = users.get(token)
     const member = tables.board_members.some(row => row.room_id === room && row.user_id === user)
     const found = member ? tables[table].find(row => filters.every(([op, key, value]) => op === 'eq' ? row[key] === value : Number(row[key]) > Number(value))) : undefined
     return { data: found ? { ...found } : null, error: null }
    },
   }
   return query
  }
  return {
   auth: { getSession: async () => ({ data: { session: { access_token: token } }, error: null }) },
   channel: () => channel,
   removeChannel: async () => 'ok',
   from: read,
  } as unknown as SupabaseClient
 }

 return {
  tables, offline, dropResponse, requests,
  addUser(token: string, role: Role | null = 'editor') {
   const id = crypto.randomUUID()
   users.set(token, id)
   if (role === 'owner') tables.board_rooms.push({ id: room, owner_id: id })
   if (role) tables.board_members.push({ room_id: room, user_id: id, role: role === 'owner' ? 'editor' : role })
   return id
  },
  client,
  install() {
   process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://fixture.invalid'
   process.env.SUPABASE_SECRET_KEY = 'local-test-key'
   globalThis.fetch = fetch as typeof globalThis.fetch
   const scope = globalThis as unknown as { window?: Record<string, unknown> }
   scope.window ??= { addEventListener() {}, removeEventListener() {} }
   scope.window.devicePixelRatio ??= 1
  },
  uninstall() {
   globalThis.fetch = originalFetch
  },
  post(token: string, body: Record<string, unknown>) {
   return fetch('/api/board-sync', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token }, body: JSON.stringify({ room, ...body }) })
  },
 }
}
