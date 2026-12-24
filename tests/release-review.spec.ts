import { expect, test } from '@playwright/test'
import { AssetRecordType, createShapeId, createTLStore, DocumentRecordType, GeoShapeUtil, PageRecordType, TLDOCUMENT_ID, type IndexKey, type TLGeoShape, type TLRecord } from 'tldraw'
import * as Y from 'yjs'
import { rebaseBoard, readSide } from '../app/cloud/rebase'
import { bindCloudStore, compactCloudDocument, readCloudRecords, seedCloudDocument, validateCloudDocument } from '../app/cloud/store-binding'
import { CloudUpdateLog, type GenerationSwitch } from '../app/cloud/update-log'
import { POST as versions } from '../app/api/board-versions/route'
import { moveContents, readVersion } from '../app/cloud/versions'
import { decodeUpdate, encodeUpdate } from '../app/cloud/wire'
import { createPdfAsset, removeUnusedAssets } from '../app/pdf-assets'
import { createBoardSchema } from '../app/pdf-schema.mjs'
import { evaluate, parseExpression } from '../app/physics/expression'
import { formatAmount, vectorCaption, vectorValues } from '../app/physics/values'
import { fakeCloud } from './fake-cloud'

const document = DocumentRecordType.create({ id: TLDOCUMENT_ID })
const page = PageRecordType.create({ id: PageRecordType.createId('page'), name: 'Page 1', index: 'a1' as IndexKey })
const geo = (name: string, x = 0): TLGeoShape => createTLStore().schema.types.shape.create({ id: createShapeId(name), type: 'geo', parentId: page.id, index: 'a1' as IndexKey, x, props: new GeoShapeUtil(null).getDefaultProps() }) as TLGeoShape
const card = (name: string, assetId: string) => createBoardSchema().types.shape.create({ id: createShapeId(name), type: 'pdf', parentId: page.id, index: 'a2' as IndexKey, props: { w: 360, h: 66, assetId, page: 1, compact: true } } as never) as TLRecord
const snapshot = (records: TLRecord[]) => ({ store: Object.fromEntries(records.map(record => [record.id, record])), schema: createBoardSchema().serialize() })
const side = (...records: TLRecord[]) => ({ records: Object.fromEntries(records.map(record => [record.id, record])), materials: {} })
function board(...shapes: TLRecord[]) {
 const doc = new Y.Doc()
 seedCloudDocument(doc, snapshot([document, page, ...shapes]))
 return doc
}

test('functions without brackets take the whole product after them', () => {
 const at = (source: string, x: number) => evaluate(parseExpression(source), x)
 expect(at('sin 2x', 1.3)).toBeCloseTo(Math.sin(2.6))
 expect(at('sin 2pi x', 0.3)).toBeCloseTo(Math.sin(0.6 * Math.PI))
 expect(at('ln 2(x+1)', 3)).toBeCloseTo(Math.log(8))
 expect(at('sin x cos x', 0.7)).toBeCloseTo(Math.sin(0.7) * Math.cos(0.7))
 expect(at('sin 2x + 1', 1)).toBeCloseTo(Math.sin(2) + 1)
 expect(at('sin(x)(x+1)', 2)).toBeCloseTo(Math.sin(2) * 3)
 // The root is undefined left of zero, whatever is done with it afterwards.
 expect(at('sqrt(x)^0', -1)).toBeNaN()
})

test('small physical amounts are not shown as zero', () => {
 expect(formatAmount(5)).toBe('5')
 expect(formatAmount(0.0123)).toBe('0,0123')
 expect(formatAmount(-1.6e-19)).toBe('−1,6·10⁻¹⁹')
 expect(formatAmount(0)).toBe('0')
 expect(vectorCaption('E', 'Н', vectorValues(30, 0, 10, 1e-12))).toBe('E = 3·10⁻¹² Н, 0°')
 // A quarter turn made of rounding errors leaves no false component.
 expect(vectorValues(30, 1e-13, 10, 1).fy).toBe(0)
})

test('files of deleted objects do not reach a shared room', () => {
 const image = (name: string) => AssetRecordType.create({ id: AssetRecordType.createId(name), type: 'image', props: { name, src: 'asset:' + name, w: 1, h: 1, mimeType: 'image/png', isAnimated: false } })
 const kept = createPdfAsset('Задача.pdf', 'asset:kept', AssetRecordType.createId('kept'))
 const data = snapshot([document, page, image('deleted-photo'), kept, card('card', kept.id)])
 removeUnusedAssets(data)
 expect(Object.keys(data.store).filter(id => id.startsWith('asset:'))).toEqual([kept.id])
})

test('the merge keeps files and groups that surviving objects still need', () => {
 const pdf = createPdfAsset('Условие.pdf', 'asset:cloud/x', AssetRecordType.createId('task'))
 const original = card('original', pdf.id), copy = card('copy', pdf.id)
 // The server went back to a version without the file while this browser duplicated its card.
 const merged = rebaseBoard(side(document, page, pdf, original), side(document, page, pdf, original, copy), side(document, page))
 expect(merged.records[copy.id]).toBeDefined()
 expect(merged.records[pdf.id]).toEqual(pdf)
 expect(merged.records[original.id]).toBeUndefined()
 // A moved card that was deleted on the server is offered together with its file.
 const moved = { ...original, x: 50 } as TLRecord
 const clash = rebaseBoard(side(document, page, pdf, original), side(document, page, pdf, moved), side(document, page))
 expect(clash.conflicts.map(record => record.id).sort()).toEqual([original.id, pdf.id].sort())
})

test('a version saved during an upload names the file it lacks', () => {
 const pdf = createPdfAsset('Большой.pdf', null, AssetRecordType.createId('pending'))
 const contents = { records: side(document, page, pdf, card('card', pdf.id)).records, materials: [], files: [] }
 expect(moveContents(contents, new Map()).missing).toEqual(['Большой.pdf'])
})

test('a grid without a size is refused', () => {
 const doc = new Y.Doc()
 doc.getMap('tl_base').set(page.id, page)
 for (const gridSize of [0, 1e-6, 1e6]) {
  doc.getMap('tl_base').set(document.id, { ...document, gridSize })
  expect(() => validateCloudDocument(doc)).toThrow()
 }
 doc.getMap('tl_base').set(document.id, document)
 expect(() => validateCloudDocument(doc)).not.toThrow()
 doc.destroy()
})

test('objects put into each other at the same moment stay on the page for everyone', () => {
 const a = geo('a'), b = geo('b'), c = geo('c')
 const first = board(a, b, c), second = new Y.Doc()
 Y.applyUpdate(second, Y.encodeStateAsUpdate(first))
 const stores = [first, second].map(() => createTLStore({ schema: createBoardSchema() }))
 const unbind = [first, second].map((doc, index) => bindCloudStore(doc, stores[index]))
 const put = (index: number, shape: TLRecord, parentId: string) => { stores[index].update(shape.id, record => ({ ...record, parentId }) as TLRecord); stores[index]._flushHistory() }
 put(0, a, b.id)
 put(1, b, c.id)
 put(1, c, a.id)
 const [left, right] = [Y.encodeStateAsUpdate(first), Y.encodeStateAsUpdate(second)]
 Y.applyUpdate(first, right)
 Y.applyUpdate(second, left)
 for (const store of stores) {
  const parents = [a, b, c].map(shape => (store.get(shape.id) as TLGeoShape).parentId)
  expect(parents).toEqual([page.id, c.id, a.id])
 }
 expect(readCloudRecords(first)).toEqual(readCloudRecords(second))
 unbind.forEach(stop => stop())
 // An object inside itself, as a broken client could write.
 first.getMap('tl_fields').set(b.id + '\u001fparentId', [b.id])
 expect(validateCloudDocument(first)[b.id]).toMatchObject({ parentId: page.id })
 first.destroy()
 second.destroy()
})

test('simultaneous saving by others is not shown as a lost connection', async () => {
 const room = crypto.randomUUID(), cloud = fakeCloud(room)
 cloud.install()
 cloud.addUser('teacher', 'owner')
 const initial = board(geo('shape')), doc = new Y.Doc()
 Y.applyUpdate(doc, Y.encodeStateAsUpdate(initial))
 const statuses: string[] = []
 const log = new CloudUpdateLog(cloud.client('teacher'), room, doc, async () => {}, status => { statuses.push(status) }, (update, origin) => Y.applyUpdate(doc, update, origin), () => {}, { generation: 1 })
 const send = globalThis.fetch
 let refused = 0
 try {
  await cloud.post('teacher', { payload: encodeUpdate(Y.encodeStateAsUpdate(initial)), initialize: true })
  log.start()
  await log.flush()
  globalThis.fetch = async (input, init) => {
   if (String(input) !== '/api/board-sync' || refused) return send(input, init)
   refused++
   return new Response(null, { status: 409 })
  }
  doc.getMap('tl_fields').set(createShapeId('shape') + '\u001fx', [10])
  await expect.poll(() => refused && statuses.at(-1)).toBe('saved')
  expect(statuses).not.toContain('offline')
 } finally {
  globalThis.fetch = send
  await log.stop()
  cloud.uninstall()
  initial.destroy()
 }
})

test('a large saved version is read in parts', async () => {
 const room = crypto.randomUUID(), cloud = fakeCloud(room)
 cloud.install()
 cloud.addUser('teacher', 'owner')
 const send = globalThis.fetch
 try {
  const version = crypto.randomUUID(), payload = 'Доска'.repeat(1_000_000)
  cloud.tables.board_versions.push({ id: version, room_id: room, name: 'До урока', revision: 1, payload })
  let parts = 0
  globalThis.fetch = async (input, init) => {
   if (String(input) !== '/api/board-versions') return send(input, init)
   const response = await versions(new Request('https://fixture.invalid/api/board-versions', init))
   return new Response(response.body!.pipeThrough(new TransformStream({ transform(chunk, controller) { parts++; controller.enqueue(chunk) } })), response)
  }
  expect((await readVersion(room, version, cloud.client('teacher'))).payload === payload).toBe(true)
  expect(parts).toBeGreaterThan(20)
 } finally {
  globalThis.fetch = send
  cloud.uninstall()
 }
})

test('an edit undone while it was being sent stays undone after a rebuild', async () => {
 const room = crypto.randomUUID(), cloud = fakeCloud(room)
 cloud.install()
 cloud.addUser('teacher', 'owner')
 const shape = geo('shape'), initial = board(shape)
 for (let step = 0; step < 2000; step++) { if (step % 20 === 0) initial.clientID = 1 + step; initial.getMap('tl_base').set(shape.id, { ...shape, y: step % 2 }) }
 initial.getMap('tl_base').set(shape.id, shape)
 let doc = new Y.Doc()
 Y.applyUpdate(doc, Y.encodeStateAsUpdate(initial))
 const switches: GenerationSwitch[] = []
 const log = new CloudUpdateLog(cloud.client('teacher'), room, doc, async () => {}, () => {}, (update, origin) => Y.applyUpdate(doc, update, origin), () => {}, {
  generation: 1, switch: change => { switches.push(change); doc = change.doc },
 })
 const move = (x: number) => doc.getMap('tl_fields').set(shape.id + '\u001fx', [x])
 const send = globalThis.fetch
 try {
  await cloud.post('teacher', { payload: encodeUpdate(Y.encodeStateAsUpdate(initial)), initialize: true })
  log.start()
  await log.flush()
  process.env.BOARD_COMPACT_BYTES = '1024'
  globalThis.fetch = async (input, init) => {
   const response = await send(input, init)
   // The server has x = 10; the undo happens before the answer arrives.
   if (String(input) === '/api/board-sync' && !switches.length) move(0)
   return response
  }
  move(10)
  await log.flush()
  globalThis.fetch = send
  await log.flush()
  expect(switches).toHaveLength(1)
  expect(switches[0].conflicts).toEqual([])
  const server = new Y.Doc()
  Y.applyUpdate(server, decodeUpdate(cloud.tables.board_checkpoints[0].payload as string))
  expect(readCloudRecords(server)[shape.id]).toMatchObject({ x: 0 })
  server.destroy()
 } finally {
  delete process.env.BOARD_COMPACT_BYTES
  await log.stop()
  cloud.uninstall()
  initial.destroy()
 }
})

test('without a confirmed base picture windows survive a rebuild', async () => {
 const room = crypto.randomUUID(), cloud = fakeCloud(room)
 cloud.install()
 cloud.addUser('student', 'editor')
 const initial = board(geo('shape')), local = new Y.Doc()
 Y.applyUpdate(local, Y.encodeStateAsUpdate(initial))
 const id = crypto.randomUUID()
 local.getMap('materials').set(id, { id, name: 'Опыт.jpg', type: 'image/jpeg', path: `${room}/${id}.jpg`, page: 1 })
 const compact = compactCloudDocument(initial)
 cloud.tables.board_checkpoints.push({ room_id: room, revision: 2, generation: 2, payload: encodeUpdate(Y.encodeStateAsUpdate(compact)) })
 let doc = local
 const log = new CloudUpdateLog(cloud.client('student'), room, doc, async () => {}, () => {}, (update, origin) => Y.applyUpdate(doc, update, origin), () => {}, { generation: 1, switch: change => { doc = change.doc } })
 try {
  log.start()
  await log.flush()
  expect(Object.keys(readSide(doc).materials)).toEqual([id])
 } finally {
  await log.stop()
  cloud.uninstall()
  for (const item of [initial, compact]) item.destroy()
 }
})

test('the server recovers old rooms for viewers and in any stored order, and tells an outage from a refusal', async () => {
 const room = crypto.randomUUID(), cloud = fakeCloud(room)
 cloud.install()
 cloud.addUser('teacher', 'owner')
 cloud.addUser('guest', 'viewer')
 const warn = console.warn, problem = console.error, request = globalThis.fetch
 const doc = board(geo('first'))
 const start = encodeUpdate(Y.encodeStateAsUpdate(doc))
 let seen = Y.encodeStateVector(doc)
 const next = (change: () => void) => { change(); const update = encodeUpdate(Y.encodeStateAsUpdate(doc, seen)); seen = Y.encodeStateVector(doc); return update }
 const added = next(() => doc.getMap('tl_base').set(createShapeId('second'), geo('second', 5)))
 const moved = next(() => doc.getMap('tl_base').set(createShapeId('second'), geo('second', 77)))
 try {
  // The dependent entry comes first; the fixture returns every row after the cursor.
  cloud.tables.board_updates.push(...[start, moved, added].map((payload, index) => ({ room_id: room, sequence: index + 1, payload })))
  // A page of one row, as if the log were split between two reads here.
  globalThis.fetch = async (input, init) => {
   const response = await request(input, init)
   if (!String(input instanceof Request ? input.url : input).includes('/board_updates')) return response
   return Response.json((await response.json()).slice(0, 1))
  }
  expect((await cloud.post('teacher', { payload: '', initialize: true })).status).toBe(400)
  expect((await cloud.post('guest', {})).status).toBe(200)
  const saved = new Y.Doc()
  Y.applyUpdate(saved, decodeUpdate(cloud.tables.board_checkpoints[0].payload as string))
  expect(readCloudRecords(saved)[createShapeId('second')]).toMatchObject({ x: 77 })
  saved.destroy()
  console.error = () => {}
  globalThis.fetch = async (input, init) => String(input instanceof Request ? input.url : input).endsWith('/auth/v1/user')
   ? Response.json({ message: 'unavailable' }, { status: 503 }) : request(input, init)
  expect((await cloud.post('teacher', {})).status).toBe(503)
 } finally {
  console.warn = warn
  console.error = problem
  globalThis.fetch = request
  cloud.uninstall()
  doc.destroy()
 }
})
