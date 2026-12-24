import { expect, test } from '@playwright/test'
import type { SupabaseClient } from '@supabase/supabase-js'
import { createShapeId, createTLStore, DocumentRecordType, GeoShapeUtil, PageRecordType, TLDOCUMENT_ID, type IndexKey, type TLGeoShape, type TLRecord } from 'tldraw'
import * as Y from 'yjs'
import { LiveEdits, messageInterval } from '../app/cloud/live-edits'
import { bindCloudStore, readCloudRecords, seedCloudDocument } from '../app/cloud/store-binding'
import { createBoardSchema } from '../app/pdf-schema.mjs'

const page = PageRecordType.create({ id: PageRecordType.createId('page'), name: 'Page 1', index: 'a1' as IndexKey })
const geo = (name: string, x = 0) => createTLStore().schema.types.shape.create({ id: createShapeId(name), type: 'geo', parentId: page.id, index: 'a1' as IndexKey, x, props: new GeoShapeUtil(null).getDefaultProps() }) as TLGeoShape

// tldraw waits for frames when an earlier spec of this process has set up a window.
globalThis.requestAnimationFrame ??= callback => Number(setTimeout(() => callback(Date.now()), 16))
globalThis.cancelAnimationFrame ??= clearTimeout

type Edit = { put: TLRecord[]; remove: string[] }

/** A participant whose document changes only through what the test calls the server. */
function participant(canSend = true, room: string = crypto.randomUUID()) {
 let order = 0
 const from = crypto.randomUUID()
 const doc = new Y.Doc()
 seedCloudDocument(doc, { store: Object.fromEntries([DocumentRecordType.create({ id: TLDOCUMENT_ID }), page, geo('shape')].map(record => [record.id, record])), schema: createBoardSchema().serialize() })
 const store = createTLStore({ schema: createBoardSchema() })
 const sent: Edit[] = []
 let receive!: (event: { payload: unknown }) => void
 const channel = {
  on(_type: string, _filter: object, callback: typeof receive) { receive = callback; return this },
  subscribe(callback: (status: string) => void) { callback('SUBSCRIBED'); return this },
  async send({ payload }: { payload: Edit }) { sent.push(structuredClone(payload)); return 'ok' },
 }
 const live = new LiveEdits({ channel: () => channel, removeChannel: async () => {} } as unknown as SupabaseClient, room, store, () => readCloudRecords(doc), () => canSend)
 const unbind = bindCloudStore(doc, store, { holds: live.holds })
 live.start()
 live.setPeers(1)
 const x = () => (store.get(createShapeId('shape')) as TLGeoShape | undefined)?.x
 return {
  doc, store, sent, live, x,
  /** A message from another participant, in order unless given. */
  receive: (payload: unknown) => receive({ payload: payload && { from, order: ++order, ...payload as object } }),
  /** The saved board changes, as another participant's confirmed edit. */
  save(change: (doc: Y.Doc) => void) {
   const other = new Y.Doc()
   Y.applyUpdate(other, Y.encodeStateAsUpdate(doc))
   change(other)
   Y.applyUpdate(doc, Y.encodeStateAsUpdate(other))
   other.destroy()
  },
  stop() { live.stop(); unbind(); doc.destroy() },
 }
}
const field = (value: number) => (doc: Y.Doc) => { doc.getMap('tl_fields').set(createShapeId('shape') + '\u001fx', [value]) }

test('an edit is shown at once, never enters the document, and does not jump back while saving catches up', () => {
 const student = participant()
 try {
  student.receive({ put: [geo('shape', 10)], remove: [] })
  student.receive({ put: [geo('shape', 30)], remove: [] })
  expect(student.x()).toBe(30)
  expect(readCloudRecords(student.doc)[createShapeId('shape')]).toMatchObject({ x: 0 })
  student.save(field(10))
  expect(student.x()).toBe(30)
  student.save(field(30))
  expect(student.x()).toBe(30)
  // Confirmed: later saved changes are shown again.
  student.save(field(50))
  expect(student.x()).toBe(50)
 } finally { student.stop() }
})

test('a preview that is never saved is replaced by the saved board', () => {
 const student = participant()
 const now = Date.now
 try {
  student.receive({ put: [geo('shape', 30), geo('new')], remove: [] })
  expect(student.store.has(createShapeId('new'))).toBe(true)
  Date.now = () => now() + 9000
  ;(student.live as unknown as { expire(): void }).expire()
  expect(student.x()).toBe(0)
  expect(student.store.has(createShapeId('new'))).toBe(false)
 } finally {
  Date.now = now
  student.stop()
 }
})

test('previews leave alone what this person is changing and refuse damaging records', () => {
 const student = participant()
 try {
  student.store.update(createShapeId('shape'), record => ({ ...record, x: 5 }) as typeof record)
  student.receive({ put: [geo('shape', 90)], remove: [createShapeId('shape')] })
  expect(student.x()).toBe(5)
  const loop = [{ ...geo('a'), parentId: createShapeId('b') }, { ...geo('b'), parentId: createShapeId('a') }]
  student.receive({ put: loop, remove: [] })
  student.receive({ put: [{ ...geo('c'), type: 'unknown' }], remove: [] })
  student.receive({ put: [null], remove: [] })
  student.receive({ put: 'x' })
  student.receive(null)
  expect(['a', 'b', 'c'].some(name => student.store.has(createShapeId(name)))).toBe(false)
  student.receive({ put: [], remove: [page.id, TLDOCUMENT_ID] })
  expect(student.store.has(page.id) && student.store.has(TLDOCUMENT_ID)).toBe(true)
 } finally { student.stop() }
})

test('only own edits of an editor are sent, gathered into few messages', async () => {
 const teacher = participant(), viewer = participant(false)
 try {
  teacher.receive({ put: [geo('foreign')], remove: [] })
  for (const person of [teacher, viewer]) {
   for (let x = 1; x <= 20; x++) {
    person.store.update(createShapeId('shape'), record => ({ ...record, x }) as typeof record)
    person.store._flushHistory()
   }
  }
  await expect.poll(() => teacher.sent.at(-1)?.put).toMatchObject([{ id: createShapeId('shape'), x: 20 }])
  expect(teacher.sent.length).toBeLessThanOrEqual(2)
  expect(teacher.sent.flatMap(edit => edit.put.map(record => record.id))).not.toContain(createShapeId('foreign'))
  teacher.store.remove([createShapeId('shape')])
  await expect.poll(() => teacher.sent.at(-1)).toMatchObject({ put: [], remove: [createShapeId('shape')] })
  expect(viewer.sent).toEqual([])
 } finally {
  teacher.stop()
  viewer.stop()
 }
 // Alone with a student 30 times a second; everyone drawing shares the limit of messages.
 expect(messageInterval(1, 1, 60, 33)).toBe(34)
 expect(messageInterval(1, 2, 60, 33)).toBe(67)
 expect(messageInterval(25, 1, 60, 33)).toBe(434)
})

test('a window of the same browser gets edits directly, and the slower copy does not undo them', async () => {
 const room = crypto.randomUUID()
 const first = participant(true, room), second = participant(true, room)
 try {
  first.store.update(createShapeId('shape'), record => ({ ...record, x: 11 }) as typeof record)
  await expect.poll(() => second.x()).toBe(11)
  await expect.poll(() => first.sent.length).toBe(1)
  first.store.update(createShapeId('shape'), record => ({ ...record, x: 22 }) as typeof record)
  await expect.poll(() => second.x()).toBe(22)
  // The first edit arrives through the server only now.
  second.receive(first.sent[0])
  expect(second.x()).toBe(22)
 } finally {
  first.stop()
  second.stop()
 }
})
