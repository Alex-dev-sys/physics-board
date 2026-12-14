import { expect, test } from '@playwright/test'
import { createShapeId, createTLStore, DocumentRecordType, DrawShapeUtil, GeoShapeUtil, PageRecordType, TLDOCUMENT_ID, type IndexKey, type TLGeoShape, type TLRecord, type TLStore } from 'tldraw'
import * as Y from 'yjs'
import { readSide, rebaseBoard, rebasedDocument } from '../app/cloud/rebase'
import { bindCloudStore, compactCloudDocument, readCloudRecords, seedCloudDocument, validateCloudDocument } from '../app/cloud/store-binding'
import { CloudUpdateLog, type GenerationSwitch } from '../app/cloud/update-log'
import { decodeUpdate, encodeUpdate, unsavedUpdate } from '../app/cloud/wire'
import { createBoardSchema } from '../app/pdf-schema.mjs'
import { fakeCloud } from './fake-cloud'

globalThis.requestAnimationFrame ??= callback => setTimeout(() => callback(performance.now()), 16) as unknown as number
globalThis.cancelAnimationFrame ??= handle => clearTimeout(handle)

const page = PageRecordType.create({ id: PageRecordType.createId('page'), name: 'Page 1', index: 'a1' as IndexKey })
const geo = (name: string, x: number): TLGeoShape => ({
 ...createTLStore().schema.types.shape.create({ id: createShapeId(name), type: 'geo', parentId: page.id, index: 'a1' as IndexKey, x, y: 0, props: new GeoShapeUtil(null).getDefaultProps() }),
} as TLGeoShape)

function seed(shapes: TLRecord[]) {
 const doc = new Y.Doc()
 const document = DocumentRecordType.create({ id: TLDOCUMENT_ID })
 seedCloudDocument(doc, { store: Object.fromEntries([document, page, ...shapes].map(record => [record.id, record])), schema: createBoardSchema().serialize() })
 return doc
}

test('a busy lesson grows the history; rebuilding keeps every record and material and is much smaller', () => {
 const doc = seed([geo('a', 0), geo('b', 100)])
 const store = createTLStore({ schema: createBoardSchema() })
 const unbind = bindCloudStore(doc, store)
 const room = crypto.randomUUID()
 try {
  const started = performance.now()
  // Moves, deletions, pencil strokes and materials, all reproducible.
  for (let step = 0; step < 4000; step++) {
   // Every reload or participant writes as a new Yjs client, which is what makes the history grow.
   if (step % 20 === 0) doc.clientID = 1 + Math.floor(Math.random() * 2 ** 30)
   const shape = store.get(createShapeId('a')) as TLGeoShape
   store.put([{ ...shape, x: step % 400, y: (step * 7) % 300 }])
   store._flushHistory()
   if (step % 50 === 0) {
    const id = createShapeId('temp-' + step)
    store.put([{ ...geo('temp-' + step, step), id }])
    if (step % 100 === 0) store.remove([id])
   }
   if (step % 400 === 0) {
    store.put([{ ...createTLStore().schema.types.shape.create({ id: createShapeId('stroke-' + step), type: 'draw', parentId: page.id, index: 'a2' as IndexKey, props: new DrawShapeUtil(null as never).getDefaultProps() }) } as TLRecord])
    doc.getMap('materials').set('m' + step, { id: 'm' + step, name: 'Опыт.pdf', type: 'application/pdf', path: `${room}/${crypto.randomUUID()}.pdf`, page: 1 })
   }
  }
  store._flushHistory()
  const editing = performance.now() - started
  const full = encodeUpdate(Y.encodeStateAsUpdate(doc))
  const rebuildStarted = performance.now()
  const compacted = compactCloudDocument(doc)
  const small = encodeUpdate(Y.encodeStateAsUpdate(compacted))
  const rebuild = performance.now() - rebuildStarted
  // Sizes and times only: board content, keys and links never go to the log.
  console.log(`checkpoint ${full.length} B -> ${small.length} B, ${Object.keys(readCloudRecords(doc)).length} records, edits ${editing.toFixed(0)} ms, rebuild ${rebuild.toFixed(1)} ms`)
  expect(small.length * 4).toBeLessThan(full.length)
  expect(readCloudRecords(compacted)).toEqual(readCloudRecords(doc))
  expect(Object.fromEntries(compacted.getMap('materials'))).toEqual(Object.fromEntries(doc.getMap('materials')))
  const records = validateCloudDocument(compacted)
  for (const record of Object.values(records)) if (record.typeName === 'shape') expect(records[record.parentId]).toBeDefined()
  compacted.destroy()
 } finally {
  unbind()
  store.dispose()
  doc.destroy()
 }
})

test('two clients rebasing simultaneously preserve independent fields in either upload order', async () => {
 const shape = geo('shared', 0)
 const original = seed([shape])
 const server = compactCloudDocument(original)
 const state = Y.encodeStateAsUpdate(server)
 const base = readSide(original)
 const mine = structuredClone(base), other = structuredClone(base)
 Object.assign(mine.records[shape.id], { x: 333 })
 Object.assign((other.records[shape.id] as TLGeoShape).props, { color: 'blue' })
 const edits = [mine, other].map(side => rebasedDocument(state, base, side))
 try {
  for (const order of [[0, 1], [1, 0]]) {
   const room = crypto.randomUUID(), cloud = fakeCloud(room)
   cloud.install()
   const final = new Y.Doc()
   try {
    cloud.tables.board_checkpoints.push({ room_id: room, generation: 2, revision: 2, payload: encodeUpdate(state) })
    for (const index of order) {
     const token = 'student-' + index
     cloud.addUser(token)
     const payload = encodeUpdate(unsavedUpdate(edits[index].doc, server)!)
     expect((await cloud.post(token, { generation: 2, payload })).status).toBe(200)
    }
    Y.applyUpdate(final, decodeUpdate(cloud.tables.board_checkpoints[0].payload as string))
    expect(validateCloudDocument(final)[shape.id]).toMatchObject({ x: 333, props: { color: 'blue' } })
   } finally { cloud.uninstall(); final.destroy() }
  }
 } finally { original.destroy(); server.destroy(); edits.forEach(edit => edit.doc.destroy()) }
})

test('the merge moves only own changes and reports clashes', () => {
 const a = geo('a', 0), b = geo('b', 100), c = geo('c', 200)
 const side = (...records: TLRecord[]) => ({ records: Object.fromEntries(records.map(record => [record.id, record])), materials: {} })
 const base = side(a, b, c)
 const mine = side({ ...a, x: 50 }, { ...b, props: { ...b.props, color: 'red' } }, { ...c, x: 999 })
 const theirs = side({ ...a, props: { ...a.props, color: 'blue' } }, { ...b, props: { ...b.props, color: 'green' } }, geo('d', 300))
 const merged = rebaseBoard(base, mine, theirs)
 // Different fields of one object both survive.
 expect(merged.records[a.id]).toMatchObject({ x: 50, props: { color: 'blue' } })
 // The same field: the server wins and the local version is offered for recovery.
 expect(merged.records[b.id]).toMatchObject({ props: { color: 'green' } })
 // Deleted by another participant while edited here: stays deleted, offered for recovery.
 expect(merged.records[c.id]).toBeUndefined()
 expect(merged.conflicts.map(record => record.id).sort()).toEqual([b.id, c.id].sort())
 expect(merged.records[createShapeId('d')]).toBeDefined()
 // The same change on both sides is not a clash.
 expect(rebaseBoard(base, side({ ...a, x: 7 }, b, c), side({ ...a, x: 7 }, b, c)).conflicts).toEqual([])
})

type Client = { doc: Y.Doc; store: TLStore; log: CloudUpdateLog; unbind: () => void; switches: GenerationSwitch[]; records: () => Record<string, TLRecord> }

const pull = (client: Client) => (client.log as unknown as { run(): Promise<void> }).run()

function connect(cloud: ReturnType<typeof fakeCloud>, room: string, token: string, start?: Y.Doc): Client {
 const doc = new Y.Doc()
 if (start) Y.applyUpdate(doc, Y.encodeStateAsUpdate(start))
 const store = createTLStore({ schema: createBoardSchema() })
 const client: Client = {
  doc, store, switches: [], unbind: () => {},
  records: () => Object.fromEntries(Object.entries(readCloudRecords(client.doc)).filter(([, record]) => record.typeName === 'shape')),
 } as unknown as Client
 const bind = (target: Y.Doc, merge: boolean) => {
  if (!Object.keys(readCloudRecords(target)).length) return
  client.unbind = bindCloudStore(target, store, { merge })
 }
 if (start) bind(doc, false)
 client.log = new CloudUpdateLog(cloud.client(token), room, doc, async () => {}, () => {}, (update, origin) => {
  Y.applyUpdate(client.doc, update, origin)
  if (!store.allRecords().length) bind(client.doc, false)
 }, () => {}, {
  generation: start ? 1 : null,
  flush: () => store._flushHistory(),
  switch: change => {
   client.switches.push(change)
   client.unbind()
   client.doc = change.doc
   bind(change.doc, true)
  },
 })
 client.log.start()
 return client
}

test('offline edits survive a rebuild: one move, another colour, an addition and a deletion all arrive once', async () => {
 const room = crypto.randomUUID()
 const cloud = fakeCloud(room)
 cloud.install()
 cloud.addUser('teacher', 'owner')
 cloud.addUser('student-a')
 cloud.addUser('student-b')
 cloud.addUser('student-c')
 const first = geo('first', 0), second = geo('second', 200), third = geo('third', 400)
 const initial = seed([first, second, third])
 // Plenty of history, as after a long lesson.
 for (let step = 0; step < 3000; step++) { if (step % 20 === 0) initial.clientID = 1 + Math.floor(Math.random() * 2 ** 30); initial.getMap('tl_base').set(first.id, { ...first, y: step % 2 }) }
 initial.getMap('tl_base').set(first.id, first)
 const clients: Client[] = []
 try {
  expect((await cloud.post('teacher', { payload: encodeUpdate(Y.encodeStateAsUpdate(initial)), initialize: true })).status).toBe(200)
  const a = connect(cloud, room, 'student-a', initial)
  const b = connect(cloud, room, 'student-b', initial)
  clients.push(a, b)
  await a.log.flush()
  await b.log.flush()

  cloud.offline.add('student-a')
  a.store.put([{ ...(a.store.get(first.id) as TLGeoShape), x: 333 }])
  await expect(a.log.flush()).rejects.toThrow()

  // The next write rebuilds the document into generation 2.
  process.env.BOARD_COMPACT_BYTES = '1024'
  const shape = b.store.get(first.id) as TLGeoShape
  b.store.put([{ ...shape, props: { ...shape.props, color: 'blue' } }, geo('fourth', 600)])
  b.store.remove([third.id])
  await b.log.flush()
  expect(cloud.tables.board_checkpoints[0].generation).toBe(2)
  expect(b.switches).toHaveLength(1)
  expect(b.switches[0].conflicts).toEqual([])

  // A client without generations cannot write over the rebuilt document.
  const stale = await cloud.post('student-b', { payload: encodeUpdate(Y.encodeStateAsUpdate(initial)) })
  expect(stale.status).toBe(409)
  expect(await stale.json()).toEqual({ reason: 'generation', generation: 2 })

  // A comes back; the confirmation of its write is lost once, then it retries.
  cloud.offline.delete('student-a')
  cloud.dropResponse.add('student-a')
  await a.log.flush().catch(() => {})
  await a.log.flush()
  // B learns about A's edit the way the poll does.
  await pull(b)
  expect(a.switches).toHaveLength(1)
  // The lost confirmation did not send the edit twice.
  expect(cloud.requests.filter(request => request.token === 'student-a')).toEqual([{ token: 'student-a', status: 200 }])
  expect(a.switches[0].conflicts).toEqual([])

  const c = connect(cloud, room, 'student-c')
  clients.push(c)
  await c.log.flush()
  for (const client of [a, b, c]) {
   const records = client.records()
   expect(records[first.id]).toMatchObject({ x: 333, props: { color: 'blue' } })
   expect(records[third.id]).toBeUndefined()
   expect(records[createShapeId('fourth')]).toBeDefined()
   expect(records[second.id]).toBeDefined()
   expect(Object.keys(records).sort()).toEqual(Object.keys(a.records()).sort())
  }
  expect(a.store.get(first.id)).toMatchObject({ x: 333, props: { color: 'blue' } })
  expect(a.store.get(third.id)).toBeUndefined()
 } finally {
  delete process.env.BOARD_COMPACT_BYTES
  await Promise.all(clients.map(client => client.log.stop()))
  clients.forEach(client => { client.unbind(); client.store.dispose() })
  cloud.uninstall()
 }
})

test('two clients editing the same field across a rebuild keep the server value and offer the local one', async () => {
 const room = crypto.randomUUID()
 const cloud = fakeCloud(room)
 cloud.install()
 cloud.addUser('teacher', 'owner')
 cloud.addUser('student-a')
 const shape = geo('shape', 0)
 const initial = seed([shape])
 for (let step = 0; step < 3000; step++) { if (step % 20 === 0) initial.clientID = 1 + Math.floor(Math.random() * 2 ** 30); initial.getMap('tl_base').set(shape.id, { ...shape, y: step % 2 }) }
 initial.getMap('tl_base').set(shape.id, shape)
 const clients: Client[] = []
 try {
  await cloud.post('teacher', { payload: encodeUpdate(Y.encodeStateAsUpdate(initial)), initialize: true })
  const teacher = connect(cloud, room, 'teacher', initial)
  const a = connect(cloud, room, 'student-a', initial)
  clients.push(teacher, a)
  await teacher.log.flush()
  await a.log.flush()
  cloud.offline.add('student-a')
  a.store.put([{ ...(a.store.get(shape.id) as TLGeoShape), x: 10 }])
  process.env.BOARD_COMPACT_BYTES = '1024'
  teacher.store.put([{ ...(teacher.store.get(shape.id) as TLGeoShape), x: 99 }])
  await teacher.log.flush()
  cloud.offline.delete('student-a')
  await a.log.flush()
  expect(a.switches[0].conflicts).toEqual([expect.objectContaining({ id: shape.id, x: 10 })])
  expect(a.store.get(shape.id)).toMatchObject({ x: 99 })
  expect(teacher.records()[shape.id]).toMatchObject({ x: 99 })
 } finally {
  delete process.env.BOARD_COMPACT_BYTES
  await Promise.all(clients.map(client => client.log.stop()))
  clients.forEach(client => { client.unbind(); client.store.dispose() })
  cloud.uninstall()
 }
})
