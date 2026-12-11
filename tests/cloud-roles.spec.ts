import { expect, test } from '@playwright/test'
import { createShapeId, createTLStore, DocumentRecordType, GeoShapeUtil, PageRecordType, TLDOCUMENT_ID, type IndexKey } from 'tldraw'
import * as Y from 'yjs'
import { seedCloudDocument } from '../app/cloud/store-binding'
import { CloudUpdateLog, type CloudSyncStatus } from '../app/cloud/update-log'
import { encodeUpdate } from '../app/cloud/wire'
import { createBoardSchema } from '../app/pdf-schema.mjs'
import { fakeCloud } from './fake-cloud'

const page = PageRecordType.create({ id: PageRecordType.createId('page'), name: 'Page 1', index: 'a1' as IndexKey })

function board(x = 0) {
 const doc = new Y.Doc()
 const shape = createTLStore().schema.types.shape.create({ id: createShapeId('task'), type: 'geo', parentId: page.id, index: 'a1' as IndexKey, x, props: new GeoShapeUtil(null).getDefaultProps() })
 seedCloudDocument(doc, { store: Object.fromEntries([DocumentRecordType.create({ id: TLDOCUMENT_ID }), page, shape].map(record => [record.id, record])), schema: createBoardSchema().serialize() })
 return doc
}

test('the server lets only editors and the owner write, and checks the role on every request', async () => {
 const room = crypto.randomUUID()
 const cloud = fakeCloud(room)
 cloud.install()
 try {
  cloud.addUser('teacher', 'owner')
  const student = cloud.addUser('student', 'viewer')
  cloud.addUser('helper', 'editor')
  cloud.addUser('stranger', null)
  const doc = board()
  const update = (x: number) => { const next = board(x); try { return encodeUpdate(Y.encodeStateAsUpdate(next)) } finally { next.destroy() } }
  // A viewer cannot create the board, publish or stage it.
  expect((await cloud.post('student', { payload: encodeUpdate(Y.encodeStateAsUpdate(doc)), initialize: true })).status).toBe(403)
  expect((await cloud.post('teacher', { payload: encodeUpdate(Y.encodeStateAsUpdate(doc)), initialize: true })).status).toBe(200)
  expect((await cloud.post('student', { payload: update(5) })).status).toBe(403)
  expect((await cloud.post('student', { upload: crypto.randomUUID(), parts: 1 })).status).toBe(403)
  // Reading the confirmed revision is allowed.
  expect(await (await cloud.post('student', {})).json()).toEqual({ revision: 1, generation: 1 })
  expect((await cloud.post('helper', { payload: update(7), generation: 1 })).status).toBe(200)
  expect((await cloud.post('stranger', { payload: update(8) })).status).toBe(403)

  // Promoted, then demoted again: each write sees the current role.
  cloud.tables.board_members.find(row => row.user_id === student)!.role = 'editor'
  expect((await cloud.post('student', { payload: update(9), generation: 1 })).status).toBe(200)
  // Change the role after the API read it, just before the database write.
  const revision = cloud.tables.board_checkpoints[0].revision
  const request = globalThis.fetch
  let reachedCommit = false
  globalThis.fetch = (input, init) => {
   if (String(input instanceof Request ? input.url : input).endsWith('/rpc/commit_board_checkpoint')) {
    reachedCommit = true
    cloud.tables.board_members.find(row => row.user_id === student)!.role = 'viewer'
   }
   return request(input, init)
  }
  try {
   expect((await cloud.post('student', { payload: update(11), generation: 1 })).status).toBe(403)
   expect(reachedCommit).toBe(true)
   expect(cloud.tables.board_checkpoints[0].revision).toBe(revision)
  } finally {
   globalThis.fetch = request
  }
  expect((await cloud.post('student', { payload: update(10), generation: 1 })).status).toBe(403)
  // Removed from the room.
  cloud.tables.board_members = cloud.tables.board_members.filter(row => row.user_id !== student)
  expect((await cloud.post('student', {})).status).toBe(403)
  doc.destroy()
 } finally {
  cloud.uninstall()
 }
})

test('a participant whose role was lowered keeps the unsent edit in the browser and is told why', async () => {
 const room = crypto.randomUUID()
 const cloud = fakeCloud(room)
 cloud.install()
 const initial = board()
 const local = new Y.Doc()
 Y.applyUpdate(local, Y.encodeStateAsUpdate(initial))
 const statuses: CloudSyncStatus[] = []
 const log = new CloudUpdateLog(cloud.client('student'), room, local, async () => {}, status => statuses.push(status), () => {}, () => {}, { generation: 1 })
 try {
  cloud.addUser('teacher', 'owner')
  const student = cloud.addUser('student', 'editor')
  await cloud.post('teacher', { payload: encodeUpdate(Y.encodeStateAsUpdate(initial)), initialize: true })
  log.start()
  await log.flush()
  cloud.tables.board_members.find(row => row.user_id === student)!.role = 'viewer'
  local.getMap('tl_base').set('shape:offline-note', { ...(local.getMap('tl_base').get(createShapeId('task')) as object), id: 'shape:offline-note' })
  await expect(log.flush()).rejects.toMatchObject({ problem: 'denied' })
  expect(statuses.at(-1)).toBe('denied')
  expect(log.hasUnconfirmedEdits).toBe(true)
  expect(local.getMap('tl_base').get('shape:offline-note')).toBeDefined()
 } finally {
  await log.stop()
  cloud.uninstall()
  initial.destroy()
 }
})
