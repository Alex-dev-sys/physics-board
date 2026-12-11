import { expect, test } from '@playwright/test'
import * as Y from 'yjs'
import type { SupabaseClient } from '@supabase/supabase-js'
import { CloudFlushError, CloudUpdateLog, type CloudSyncStatus } from '../app/cloud/update-log'
import { decodeUpdate, encodeUpdate } from '../app/cloud/wire'

type Mode = 'ok' | 'offline' | 403 | 413 | 422

/** A room on a fake server: checkpoints are read through the client, edits are posted to the sync route. */
function fakeRoom() {
 const server = new Y.Doc()
 server.getMap('tl_base').set('document:document', { id: 'document:document', typeName: 'document' })
 const state = { revision: 1, mode: 'ok' as Mode, posts: 0 }
 const channel = {
  on: () => channel, subscribe: () => channel, send: async () => 'ok', track: async () => 'ok', presenceState: () => ({}),
 }
 const client = {
  auth: { getSession: async () => ({ data: { session: { access_token: 'local-test-session' } }, error: null }) },
  channel: () => channel,
  removeChannel: async () => 'ok',
  from: () => ({
   select: () => ({
    eq: () => ({
     gt: (_: string, revision: number) => ({
      maybeSingle: async () => ({
       data: state.revision > revision ? { revision: state.revision, payload: encodeUpdate(Y.encodeStateAsUpdate(server)) } : null,
       error: null,
      }),
     }),
    }),
   }),
  }),
 } as unknown as SupabaseClient
 const fetch = async (_input: unknown, init?: RequestInit) => {
  state.posts++
  if (state.mode === 'offline') throw new TypeError('Failed to fetch')
  if (state.mode !== 'ok') return new Response(null, { status: state.mode })
  const body = JSON.parse(String(init?.body))
  if (body.payload) {
   Y.applyUpdate(server, decodeUpdate(body.payload))
   state.revision++
  }
  return Response.json({ revision: state.revision })
 }
 return { server, state, client, fetch }
}

test('leaving sends the last edit at once and reports why it could not be saved', async () => {
 const originalFetch = globalThis.fetch
 const originalWindow = (globalThis as { window?: unknown }).window
 const room = fakeRoom()
 const local = new Y.Doc()
 Y.applyUpdate(local, Y.encodeStateAsUpdate(room.server))
 const statuses: CloudSyncStatus[] = []
 globalThis.fetch = room.fetch as typeof fetch
 ;(globalThis as { window?: unknown }).window = { addEventListener() {}, removeEventListener() {} }
 const log = new CloudUpdateLog(room.client, crypto.randomUUID(), local, async () => {}, status => statuses.push(status), () => {}, () => {})
 const edit = (value: number) => local.getMap('tl_base').set('shape:stroke', { id: 'shape:stroke', typeName: 'shape', x: value })
 try {
  log.start()
  await log.flush()

  // A stroke drawn right before leaving is sent without waiting for the delay.
  edit(1)
  const started = Date.now()
  await log.flush()
  expect(Date.now() - started).toBeLessThan(200)
  expect(room.server.getMap('tl_base').get('shape:stroke')).toMatchObject({ x: 1 })
  expect(log.hasUnconfirmedEdits).toBe(false)
  expect(statuses.at(-1)).toBe('saved')

  for (const [mode, problem] of [['offline', 'offline'], [403, 'denied'], [413, 'too-large'], [422, 'invalid']] as const) {
   room.state.mode = mode
   edit(Math.random())
   const failure = await log.flush().then(() => null, error => error)
   expect(failure).toBeInstanceOf(CloudFlushError)
   expect(failure.problem).toBe(problem)
   expect(statuses.at(-1)).toBe(problem)
   expect(log.hasUnconfirmedEdits).toBe(true)
  }

  // Once the server accepts edits again, the waiting change is sent exactly once.
  room.state.mode = 'ok'
  edit(7)
  const revision = room.state.revision
  await log.flush()
  expect(room.state.revision).toBe(revision + 1)
  expect(room.server.getMap('tl_base').get('shape:stroke')).toMatchObject({ x: 7 })
  expect(statuses.at(-1)).toBe('saved')
 } finally {
  await log.stop()
  globalThis.fetch = originalFetch
  ;(globalThis as { window?: unknown }).window = originalWindow
  local.destroy()
  room.server.destroy()
 }
})
