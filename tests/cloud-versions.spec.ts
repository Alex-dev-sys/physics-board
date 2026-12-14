import { expect, test } from '@playwright/test'
import { AssetRecordType, createShapeId, createTLStore, DocumentRecordType, GeoShapeUtil, PageRecordType, TLDOCUMENT_ID, type IndexKey, type TLRecord } from 'tldraw'
import * as Y from 'yjs'
import { POST as versions } from '../app/api/board-versions/route'
import { readCloudRecords, seedCloudDocument } from '../app/cloud/store-binding'
import { CloudUpdateLog } from '../app/cloud/update-log'
import { moveContents, restoreVersionAsCopy, versionContents } from '../app/cloud/versions'
import { decodeUpdate, encodeUpdate, maxUpdateSize } from '../app/cloud/wire'
import type { SupabaseClient } from '@supabase/supabase-js'
import { createPdfAsset } from '../app/pdf-assets'
import { createBoardSchema } from '../app/pdf-schema.mjs'
import { fakeCloud } from './fake-cloud'

const page = PageRecordType.create({ id: PageRecordType.createId('page'), name: 'Page 1', index: 'a1' as IndexKey })
const geo = (name: string, x = 0) => createTLStore().schema.types.shape.create({ id: createShapeId(name), type: 'geo', parentId: page.id, index: 'a1' as IndexKey, x, props: new GeoShapeUtil(null).getDefaultProps() })

function lesson(room: string) {
 const doc = new Y.Doc()
 const pdf = createPdfAsset('Условие.pdf', `asset:cloud/${room}/11111111-1111-4111-8111-111111111111.pdf`, AssetRecordType.createId('task'))
 const records: TLRecord[] = [DocumentRecordType.create({ id: TLDOCUMENT_ID }), page, pdf, geo('block'), geo('arrow', 100)]
 seedCloudDocument(doc, { store: Object.fromEntries(records.map(record => [record.id, record])), schema: createBoardSchema().serialize() })
 doc.getMap('materials').set('22222222-2222-4222-8222-222222222222', { id: '22222222-2222-4222-8222-222222222222', name: 'Фото опыта.png', type: 'image/png', path: `${room}/22222222-2222-4222-8222-222222222222.png`, page: 1 })
 return doc
}

const ask = (token: string, room: string, body: Record<string, unknown>) =>
 versions(new Request('https://fixture.invalid/api/board-versions', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token }, body: JSON.stringify({ room, ...body }) }))

test('the owner saves «До урока» with its files; nobody else sees the history', async () => {
 const room = crypto.randomUUID()
 const cloud = fakeCloud(room)
 cloud.install()
 const doc = lesson(room)
 try {
  cloud.addUser('teacher', 'owner')
  cloud.addUser('student', 'editor')
  cloud.addUser('guest', 'viewer')
  cloud.addUser('stranger', null)
  await cloud.post('teacher', { payload: encodeUpdate(Y.encodeStateAsUpdate(doc)), initialize: true })
  for (const token of ['student', 'guest', 'stranger']) {
   expect((await ask(token, room, { action: 'save', name: 'До урока' })).status).toBe(403)
   expect((await ask(token, room, { action: 'list' })).status).toBe(403)
  }
  expect((await ask('teacher', room, { action: 'save', name: 'До урока' })).status).toBe(200)
  const [saved] = cloud.tables.board_versions
  expect(saved).toMatchObject({ name: 'До урока', revision: 1, generation: 1 })
  expect((saved.material_paths as string[]).sort()).toEqual([`${room}/11111111-1111-4111-8111-111111111111.pdf`, `${room}/22222222-2222-4222-8222-222222222222.png`])
  expect(saved.schema).toEqual(createBoardSchema().serialize())
  const list = await (await ask('teacher', room, { action: 'list' })).json()
  expect(list).toMatchObject({ revision: 1, versions: [{ name: 'До урока', byYou: true, revision: 1 }] })
  expect(list.versions[0]).not.toHaveProperty('payload')
  expect((await ask('student', room, { action: 'get', version: saved.id })).status).toBe(403)
 } finally {
  doc.destroy()
  cloud.uninstall()
 }
})

test('restoring over the board keeps a backup, refuses a stale preview and merges pending edits', async () => {
 const room = crypto.randomUUID()
 const cloud = fakeCloud(room)
 cloud.install()
 const doc = lesson(room)
 const local = new Y.Doc()
 const log = new CloudUpdateLog(cloud.client('student'), room, local, async () => {}, () => {}, (update, origin) => Y.applyUpdate(local, update, origin), () => {}, { generation: 1 })
 try {
  cloud.addUser('teacher', 'owner')
  cloud.addUser('student', 'editor')
  await cloud.post('teacher', { payload: encodeUpdate(Y.encodeStateAsUpdate(doc)), initialize: true })
  cloud.tables.board_versions.length = 0
  await ask('teacher', room, { action: 'save', name: 'До урока' })
  const version = cloud.tables.board_versions[0].id as string

  // During the lesson the arrow is deleted.
  Y.applyUpdate(local, Y.encodeStateAsUpdate(doc))
  log.start()
  await log.flush()
  local.getMap('tl_base').set(createShapeId('arrow'), null)
  await log.flush()
  expect(readCloudRecords(local)[createShapeId('arrow')]).toBeUndefined()

  // The student draws one more figure that is not sent yet.
  cloud.offline.add('student')
  local.getMap('tl_base').set(createShapeId('note'), geo('note', 300))

  // The owner looked at revision 1, but the board is at revision 2 now.
  const stale = await ask('teacher', room, { action: 'restore', version, revision: 1 })
  expect(stale.status).toBe(409)
  expect(await stale.json()).toEqual({ reason: 'revision', revision: 2 })
  const restored = await ask('teacher', room, { action: 'restore', version, revision: 2 })
  expect(await restored.json()).toEqual({ revision: 3, generation: 2 })
  expect(cloud.tables.board_versions.map(row => row.name)).toEqual(['До урока', 'Перед восстановлением'])
  expect(cloud.tables.board_checkpoints[0]).toMatchObject({ revision: 3, generation: 2 })

  cloud.offline.delete('student')
  await log.flush()
  const records = readCloudRecords((log as unknown as { doc: Y.Doc }).doc)
  expect(records[createShapeId('arrow')]).toBeDefined()
  expect(records[createShapeId('note')]).toBeDefined()
 } finally {
  await log.stop()
  doc.destroy()
  cloud.uninstall()
 }
})

test('racing restores create one backup and racing saves respect the final slot', async () => {
 const room = crypto.randomUUID(), cloud = fakeCloud(room), doc = lesson(room)
 cloud.install()
 try {
  cloud.addUser('teacher', 'owner')
  await cloud.post('teacher', { payload: encodeUpdate(Y.encodeStateAsUpdate(doc)), initialize: true })
  const save = () => ask('teacher', room, { action: 'save', name: 'До урока' })
  await save()
  const versions = cloud.tables.board_versions
  const restore = () => ask('teacher', room, { action: 'restore', version: versions[0].id, revision: 1 })
  expect((await Promise.all([restore(), restore()])).map(r => r.status).sort()).toEqual([200, 409])
  expect(versions).toHaveLength(2)
  while (versions.length < 29) versions.push({ ...versions[0], id: crypto.randomUUID() })
  expect((await Promise.all([save(), save()])).map(r => r.status).sort()).toEqual([200, 409])
  expect(versions).toHaveLength(30)
 } finally { doc.destroy(); cloud.uninstall() }
})

test('copying a large version registers a small room and sends all records as checkpoint parts', async () => {
 const originalFetch = globalThis.fetch
 const source = new Y.Doc(), target = new Y.Doc()
 const notes = 'x'.repeat(13 * 1024 * 1024)
 const document = DocumentRecordType.create({ id: TLDOCUMENT_ID, meta: { notes } })
 const room = crypto.randomUUID(), copy = crypto.randomUUID()
 const parts: string[] = []
 const client = {
  auth: { getSession: async () => ({ data: { session: { access_token: 'teacher' } } }) },
  rpc: async (name: string, args: { p_snapshot: unknown }) => {
   expect(name).toBe('create_board_room')
   expect(Buffer.byteLength(JSON.stringify(args.p_snapshot))).toBeLessThan(12 * 1024 * 1024)
   return { data: copy }
  },
  from: () => ({ upsert: async (rows: { part: number; payload: string }[]) => {
   for (const row of rows) parts[row.part] = row.payload
   return { error: null }
  } }),
 } as unknown as SupabaseClient
 try {
  seedCloudDocument(source, { store: { [page.id]: page, [document.id]: document }, schema: createBoardSchema().serialize() })
  const payload = encodeUpdate(Y.encodeStateAsUpdate(source))
  expect(payload.length).toBeLessThan(maxUpdateSize)
  globalThis.fetch = async (url, init) => {
   if (url === '/api/board-versions') return Response.json({ payload })
   expect(url).toBe('/api/board-sync')
   expect(JSON.parse(String(init?.body))).toMatchObject({ initialize: true, room: copy, parts: parts.length })
   return Response.json({ revision: 1 })
  }
  await restoreVersionAsCopy(room, crypto.randomUUID(), client)
  expect(parts.length).toBeGreaterThan(1)
  Y.applyUpdate(target, decodeUpdate(parts.join('')))
  expect(readCloudRecords(target)[TLDOCUMENT_ID].meta.notes === notes).toBe(true)
 } finally { globalThis.fetch = originalFetch; source.destroy(); target.destroy() }
})

test('a copy of a version points at files in the new room and lists files it could not copy', () => {
 const room = crypto.randomUUID(), target = crypto.randomUUID()
 const doc = lesson(room)
 try {
  const contents = versionContents(encodeUpdate(Y.encodeStateAsUpdate(doc)), room)
  expect(contents.files.sort()).toEqual([`${room}/11111111-1111-4111-8111-111111111111.pdf`, `${room}/22222222-2222-4222-8222-222222222222.png`])
  const moved = moveContents(contents, new Map([[`${room}/11111111-1111-4111-8111-111111111111.pdf`, `${target}/new.pdf`]]))
  expect(moved.snapshot.store[AssetRecordType.createId('task')]).toMatchObject({ props: { src: `asset:cloud/${target}/new.pdf` } })
  expect(moved.materials).toEqual([])
  expect(moved.missing).toEqual(['Фото опыта.png'])
  // The source is untouched.
  expect(contents.records[AssetRecordType.createId('task')]).toMatchObject({ props: { src: `asset:cloud/${room}/11111111-1111-4111-8111-111111111111.pdf` } })
 } finally {
  doc.destroy()
 }
})
