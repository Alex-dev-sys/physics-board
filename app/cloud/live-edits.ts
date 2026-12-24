import type { RealtimeChannel, SupabaseClient } from '@supabase/supabase-js'
import { isEqual } from '@tldraw/utils'
import type { TLRecord, TLStore, TLStoreSnapshot } from 'tldraw'
import { hasParentCycle, validateCloudRecords } from './store-binding'
import { uuidPattern } from './wire'

type Id = TLRecord['id']
type Records = TLStoreSnapshot['store']

/** Supabase accepts 256 KB per message on every plan. Larger edits arrive with the saved board. */
const maxMessage = 200_000
/** A preview the server never confirmed is replaced by the saved state after this time. */
const previewLife = 8000
/** Previews do not touch an object this person has just changed. */
const ownEdit = 1500

/** Windows of one browser exchange edits directly, once per frame. */
const windowInterval = 16

/**
 * Pause between messages of one participant. A message is counted once when
 * sent and once for every receiver, and the free plan allows 100 a second for
 * the whole project. Edits of everyone drawing now share `budget` of them.
 */
export function messageInterval(peers: number, senders: number, budget: number, shortest: number) {
 return Math.min(1000, Math.max(shortest, Math.ceil(1000 * (peers + 1) * Math.max(1, senders) / budget)))
}

/** Counts who has sent something during the last second, this browser aside. */
export class RecentSenders {
 private readonly times = new Map<string, number>()
 note(sender: string) { this.times.set(sender, Date.now()) }
 get count() {
  for (const [sender, time] of this.times) if (Date.now() - time > 1000) this.times.delete(sender)
  return this.times.size
 }
}

/** Collects changed objects and sends them no more often than the interval; the first one goes at once. */
class Outlet {
 private readonly changed = new Set<Id>()
 private timer: ReturnType<typeof setTimeout> | null = null
 private sentAt = 0
 constructor(private readonly interval: () => number, private readonly post: (ids: Id[]) => void) {}
 add(id: Id) {
  this.changed.add(id)
  this.timer ??= setTimeout(() => {
   this.timer = null
   this.sentAt = Date.now()
   const ids = [...this.changed]
   this.changed.clear()
   this.post(ids)
  }, Math.max(0, this.sentAt + this.interval() - Date.now()))
 }
 stop() { if (this.timer) clearTimeout(this.timer) }
}

/**
 * Shows edits of other participants while they are being made. A preview goes
 * only to the editor's store, never to the board document: the saved board
 * comes from the server, which checks every write, and replaces the preview.
 */
export class LiveEdits {
 private channel: RealtimeChannel | null = null
 private connected = false
 private peers = 0
 private readonly key = crypto.randomUUID()
 private order = 0
 /** The latest message shown from each sender: a copy arriving by the slower way is older. */
 private readonly seen = new Map<string, number>()
 private readonly drawing = new RecentSenders()
 private readonly network = new Outlet(() => messageInterval(this.peers, this.drawing.count + 1, 60, 33), ids => this.sendToRoom(ids))
 private readonly windows = new Outlet(() => windowInterval, ids => this.sendToWindows(ids))
 private direct: BroadcastChannel | null = null
 private lastEdit = 0
 private readonly previews = new Map<Id, number>()
 private readonly own = new Map<Id, number>()
 private expiry: ReturnType<typeof setInterval> | null = null
 private unlisten: (() => void)[] = []

 constructor(
  private readonly client: SupabaseClient,
  private readonly room: string,
  private readonly store: TLStore,
  /** The saved board together with this browser's own edits. */
  private readonly saved: () => Records,
  private readonly canSend: () => boolean,
 ) {}

 /** Whether others already see edits before they are saved. */
 get active() { return this.connected && this.canSend() }
 /** Whether this person is drawing now, so the cursor can give way to the edits. */
 get busy() { return Date.now() - this.lastEdit < 300 }

 start() {
  const channel = this.client.channel('board-edits:' + this.room, { config: { private: true, broadcast: { self: false } } })
  this.channel = channel
  channel.on('broadcast', { event: 'edit' }, ({ payload }) => this.receive(payload))
   .subscribe(status => { this.connected = status === 'SUBSCRIBED' })
  if (typeof BroadcastChannel !== 'undefined') {
   this.direct = new BroadcastChannel('physics-board-edits-' + this.room)
   this.direct.onmessage = event => this.receive(event.data)
  }
  // store.listen reports on the next frame or later; these report at once.
  const note = (record: TLRecord, source: 'remote' | 'user') => {
   if (source !== 'user') return
   this.lastEdit = Date.now()
   this.own.set(record.id, this.lastEdit)
   if (!this.canSend()) return
   this.windows.add(record.id)
   this.network.add(record.id)
  }
  const effects = this.store.sideEffects
  for (const type of ['shape', 'binding', 'asset', 'page', 'document'] as const) this.unlisten.push(
   effects.registerAfterCreateHandler(type, note),
   effects.registerAfterChangeHandler(type, (_before, after, source) => note(after, source)),
   effects.registerAfterDeleteHandler(type, note),
  )
  this.expiry = setInterval(() => this.expire(), 1000)
 }

 setPeers(count: number) { this.peers = count }

 private message(ids: Id[]) {
  return { from: this.key, order: ++this.order, put: ids.flatMap(id => this.store.get(id) ?? []), remove: ids.filter(id => !this.store.has(id)) }
 }

 private sendToWindows(ids: Id[]) {
  if (this.canSend()) this.direct?.postMessage(this.message(ids))
 }

 private sendToRoom(ids: Id[]) {
  if (!this.channel || !this.active || !this.peers) return
  const payload = this.message(ids)
  if (JSON.stringify(payload).length > maxMessage) return
  void this.channel.send({ type: 'broadcast', event: 'edit', payload }).catch(() => {})
 }

 private receive(value: unknown) {
  const { from, order, put, remove } = (value ?? {}) as Record<string, unknown>
  if (typeof from !== 'string' || !uuidPattern.test(from) || !Number.isSafeInteger(order) || !Array.isArray(put) || !Array.isArray(remove) || !remove.every(id => typeof id === 'string')) return
  if ((order as number) <= (this.seen.get(from) ?? 0)) return
  this.seen.set(from, order as number)
  this.drawing.note(from)
  // Finish this person's own edits first, so they count as such.
  this.store._flushHistory()
  const now = Date.now()
  const free = (id: Id) => now - (this.own.get(id) ?? 0) > ownEdit
  try {
   const records = Object.fromEntries((put as TLRecord[]).map(record => [record.id, record])) as Records
   validateCloudRecords(records)
   const shown = Object.values(records).filter(record => free(record.id))
   // Only parts of a drawing are removed this way, never the board or its pages.
   const gone = (remove as Id[]).filter(id => this.store.has(id) && free(id) && !['document', 'page'].includes(this.store.get(id)!.typeName))
   if (hasParentCycle(shown, id => this.store.get(id as Id))) return
   for (const id of [...shown.map(record => record.id), ...gone]) this.previews.set(id, now)
   this.store.mergeRemoteChanges(() => {
    if (gone.length) this.store.remove(gone)
    if (shown.length) this.store.put(shown)
   })
  } catch { /* Written by another version of the app: wait for the saved board. */ }
 }

 /**
  * The saved board has a new state of this object. While a preview is ahead of
  * it, showing the saved state would make the drawing jump back.
  */
 readonly holds = (id: Id, record: TLRecord | undefined): boolean => {
  if (!this.previews.has(id)) return false
  if (!isEqual(this.store.get(id), record)) return true
  this.previews.delete(id)
  return false
 }

 private expire() {
  const now = Date.now()
  for (const [id, time] of this.own) if (now - time > ownEdit) this.own.delete(id)
  const old = [...this.previews].filter(([id, time]) => now - time > previewLife && !this.own.has(id)).map(([id]) => id)
  if (old.length) this.settle(old)
 }

 private settle(ids: Id[]) {
  this.store._flushHistory()
  const saved = this.saved()
  for (const id of ids) this.previews.delete(id)
  this.store.mergeRemoteChanges(() => {
   const gone = ids.filter(id => !saved[id] && this.store.has(id))
   const put = ids.flatMap(id => saved[id] && !isEqual(saved[id], this.store.get(id)) ? [saved[id]] : [])
   if (gone.length) this.store.remove(gone)
   if (put.length) this.store.put(put)
  })
 }

 /** The whole saved board was shown again. */
 reset() { this.previews.clear() }

 stop() {
  this.unlisten.forEach(stop => stop())
  this.network.stop()
  this.windows.stop()
  this.direct?.close()
  if (this.expiry) clearInterval(this.expiry)
  if (this.channel) void this.client.removeChannel(this.channel).catch(() => {})
 }
}
