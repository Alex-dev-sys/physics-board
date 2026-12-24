import type { RealtimeChannel, SupabaseClient } from '@supabase/supabase-js'
import { isEqual } from '@tldraw/utils'
import { InstancePresenceRecordType, type TLInstancePresence, type TLRecord } from 'tldraw'
import * as Y from 'yjs'
import { CloudSyncRequestError, publishCloudUpdate } from './publish'
import { readSide, rebasedDocument, recoverableConflicts } from './rebase'
import { messageInterval, RecentSenders } from './live-edits'
import { decodeUpdate, encodeUpdate, unsavedUpdate, uuidPattern } from './wire'

/**
 * offline: waiting for the network, edits are kept on this device.
 * denied: the room refused this browser (sign-in expired or access removed).
 * too-large: the board exceeds the cloud size limit.
 * invalid: the server rejected the data as malformed.
 */
export type CloudSyncStatus = 'connecting' | 'syncing' | 'saved' | 'offline' | 'denied' | 'too-large' | 'invalid'
export type CloudProblem = Extract<CloudSyncStatus, 'offline' | 'denied' | 'too-large' | 'invalid'>

export function problemFor(error: unknown): CloudProblem {
 const status = error instanceof CloudSyncRequestError ? error.status : 0
 return status === 401 || status === 403 ? 'denied' : status === 413 ? 'too-large' : status === 422 ? 'invalid' : 'offline'
}

/** Thrown by flush() so callers can tell why the last edits are not in the cloud. */
export class CloudFlushError extends Error {
 constructor(readonly problem: CloudProblem) {
  super('Изменения ещё не сохранены в облаке')
 }
}
const remoteOrigin = Symbol('cloud-remote')

/**
 * The server rebuilt the board into a new generation. doc is the new working
 * document with this browser's merged edits, base is the new server state.
 * conflicts are this browser's versions of records where the server won.
 */
export type GenerationSwitch = { doc: Y.Doc; base: Y.Doc; generation: number; conflicts: TLRecord[]; previous: Y.Doc; previousBase: Y.Doc }
export type GenerationOptions = {
 /** The generation of the local copy, or null when it is not known yet. */
 generation?: number | null
 /** The last server state this browser confirmed, kept between visits. */
 base?: Y.Doc
 /** Write pending editor changes into the working document. */
 flush?: () => void
 /** Others already see edits as they are made, so saving may gather more of them. */
 previewed?: () => boolean
 /** This person is drawing: their edits need the message limit more than the cursor does. */
 drawing?: () => boolean
 /** First server generation seen by a copy that did not know one. */
 adopt?: (generation: number) => void
 /** Called synchronously: bind the editor and materials to change.doc. */
 switch?: (change: GenerationSwitch) => void
}

export class CloudUpdateLog {
 private serverDoc: Y.Doc
 private generation: number | null
 private readonly presenceKey = crypto.randomUUID()
 private readonly peers = new Map<string, TLInstancePresence>()
 private readonly moving = new RecentSenders()
 private channel: RealtimeChannel | null = null
 private presence: TLInstancePresence | null = null
 private connected = false
 private tracked = false
 private revision = 0
 private localVersion = 0
 private confirmedVersion = -1
 private rejectedVersion: number | null = null
 private rejectedStatus: CloudProblem = 'invalid'
 private lastProblem: CloudProblem = 'offline'
 private checkAccessAt = 0
 private closed = false
 private running: Promise<void> | null = null
 private pollTimer: ReturnType<typeof setInterval> | null = null
 private timer: ReturnType<typeof setTimeout> | null = null
 private presenceTimer: ReturnType<typeof setTimeout> | null = null
 private upload: { payload: string; id: string } | null = null

 constructor(
  private readonly client: SupabaseClient,
  private readonly room: string,
  private doc: Y.Doc,
  private readonly authorize: () => Promise<void>,
  private readonly onStatus: (status: CloudSyncStatus) => void,
  private readonly onCheckpoint: (update: Uint8Array, origin: symbol) => void,
  private readonly onPeers: (peers: TLInstancePresence[]) => void,
  private readonly options: GenerationOptions = {},
 ) {
  this.serverDoc = options.base ?? new Y.Doc()
  this.generation = options.generation ?? null
 }

 get currentGeneration() { return this.generation }

 private readonly onUpdate = (_bytes: Uint8Array, origin: unknown) => {
  if (this.closed || origin === remoteOrigin) return
  this.localVersion++
  this.onStatus('syncing')
  this.schedule()
 }

 private readonly refresh = () => {
  if (!this.closed) void this.run().catch(() => {})
 }

 start() {
  this.doc.on('update', this.onUpdate)
  window.addEventListener('online', this.refresh)
  this.pollTimer = setInterval(this.refresh, 5000)
  this.refresh()
 }

 /** Send pending edits now and wait until the server confirms them. */
 async flush() {
  this.options.flush?.()
  const target = this.localVersion
  if (this.timer) {
   clearTimeout(this.timer)
   this.timer = null
  }
  for (let attempt = 0; attempt < 2 && this.confirmedVersion < target; attempt++) {
   try {
    await this.run()
   } catch (error) {
    this.lastProblem = problemFor(error)
   }
  }
  if (this.confirmedVersion < target) {
   throw new CloudFlushError(this.rejectedVersion === this.localVersion ? this.rejectedStatus : this.lastProblem)
  }
 }

 get hasUnconfirmedEdits() {
  return this.confirmedVersion < this.localVersion
 }

 private schedule() {
  if (this.timer || this.closed) return
  this.timer = setTimeout(() => {
   this.timer = null
   this.refresh()
   // Each save makes every participant download the board.
  }, this.options.previewed?.() ? 800 : 200)
 }

 private run(): Promise<void> {
  if (this.closed) return Promise.reject(new Error('Комната закрыта'))
  return this.running ??= this.sync().finally(() => { this.running = null })
 }

 private async pull() {
  const { data, error } = await this.client.from('board_checkpoints').select('revision,generation,payload')
   .eq('room_id', this.room).gt('revision', this.revision).maybeSingle()
  if (error) throw error
  if (this.closed || !data) return
  const bytes = decodeUpdate(data.payload)
  const generation = Number(data.generation ?? 1)
  if (this.generation !== null && generation !== this.generation) {
   this.switchGeneration(bytes, generation)
   this.revision = Number(data.revision)
   return
  }
  if (this.generation === null) {
   this.generation = generation
   this.options.adopt?.(generation)
  }
  Y.applyUpdate(this.serverDoc, bytes, remoteOrigin)
  this.onCheckpoint(bytes, remoteOrigin)
  this.revision = Number(data.revision)
 }

 /**
  * Move this browser's edits onto the rebuilt document. Old operations are
  * never applied to the new history, so deleted objects cannot come back.
  */
 private switchGeneration(bytes: Uint8Array, generation: number) {
  this.options.flush?.()
  const mine = readSide(this.doc)
  // Without a confirmed base every local difference is uncertain: the server
  // version is kept and the local one is offered for recovery.
  const confirmed = readSide(this.serverDoc)
  const known = Object.keys(confirmed.records).length > 0
  // Picture windows cannot be offered for recovery, so without a base they are kept.
  const rebased = rebasedDocument(bytes, known ? confirmed : { records: mine.records, materials: {} }, mine)
  const base = new Y.Doc()
  Y.applyUpdate(base, bytes, remoteOrigin)
  const theirs = readSide(base).records
  const conflicts = known ? rebased.conflicts
   : recoverableConflicts(Object.values(mine.records).filter(record => !isEqual(record, theirs[record.id])), theirs, mine.records)
  const previous = this.doc, previousBase = this.serverDoc
  previous.off('update', this.onUpdate)
  this.doc = rebased.doc
  this.serverDoc = base
  this.generation = generation
  this.upload = null
  this.rejectedVersion = null
  rebased.doc.on('update', this.onUpdate)
  if (rebased.changed) this.localVersion++
  if (this.options.switch) this.options.switch({ doc: rebased.doc, base, generation, conflicts, previous, previousBase })
  else {
   previous.destroy()
   previousBase.destroy()
  }
 }

 private async sync() {
  try {
   if (Date.now() >= this.checkAccessAt) {
    await this.authorize()
    if (this.closed) return
    this.checkAccessAt = Date.now() + 4500
   }
   if (!this.channel) this.connectPresence()
   await this.pull()
   if (this.closed) return
   if (!this.revision) {
    await publishCloudUpdate(this.client, this.room)
    await this.pull()
    if (this.closed) return
    if (!this.revision) throw new CloudSyncRequestError(403)
   }

   const version = this.localVersion
   if (this.rejectedVersion === version) {
    this.onStatus(this.rejectedStatus)
    return
   }
   const bytes = unsavedUpdate(this.doc, this.serverDoc)
   if (bytes) {
    this.onStatus('syncing')
    const payload = encodeUpdate(bytes)
    if (this.upload?.payload !== payload) this.upload = { payload, id: crypto.randomUUID() }
    let revision: number
    try {
     revision = await publishCloudUpdate(this.client, this.room, payload, this.upload.id, false, undefined, this.generation ?? undefined)
    } catch (error) {
     if (error instanceof CloudSyncRequestError && error.status === 409 && error.generation) {
      // The board was rebuilt meanwhile: merge onto the new document, then send again.
      this.upload = null
      await this.pull()
      if (this.closed) return
      this.schedule()
      return
     }
     if (error instanceof CloudSyncRequestError && error.status === 409) {
      // Others were saving at the same time. The connection is fine: try again shortly.
      this.lastProblem = 'offline'
      setTimeout(() => { if (!this.closed) this.schedule() }, Math.random() * 600)
      return
     }
     if (error instanceof CloudSyncRequestError && [413, 422].includes(error.status)) {
      this.rejectedVersion = version
      this.rejectedStatus = problemFor(error)
      this.upload = null
     }
     throw error
    }
    if (this.closed) return
    this.upload = null
    // The server has these edits now. If it also rebuilt the board, the merge must not take
    // them for new ones: that would undo a later edit or bring back what a restore removed.
    Y.applyUpdate(this.serverDoc, bytes, remoteOrigin)
    await this.pull()
    if (this.closed) return
    if (this.revision < revision) throw new Error('Не удалось подтвердить сохранение')
    if (this.connected) void this.channel?.send({ type: 'broadcast', event: 'board-update', payload: {} }).catch(() => {})
   }

   this.confirmedVersion = version
   if (this.localVersion === version) this.onStatus('saved')
   else this.schedule()
  } catch (error) {
   if (!this.closed) {
    const problem = problemFor(error)
    if (problem === 'denied') {
     this.checkAccessAt = 0
     const channel = this.channel
     this.channel = null
     this.connected = false
     this.peers.clear()
     this.onPeers([])
     if (channel) void this.client.removeChannel(channel).catch(() => {})
    }
    this.lastProblem = problem
    this.onStatus(problem)
   }
   throw error
  }
 }

 private connectPresence() {
  const channel = this.client.channel('board:' + this.room, {
   config: { private: true, broadcast: { ack: true }, presence: { key: this.presenceKey } },
  })
  this.channel = channel
  channel.on('broadcast', { event: 'board-update' }, this.refresh)
   .on('broadcast', { event: 'cursor' }, ({ payload }) => {
    if (!payload || !this.acceptPresence(payload.key, payload.presence)) return
    this.emitPeers()
   })
   .on('presence', { event: 'sync' }, () => {
    this.emitPeers()
    this.schedulePresence()
   })
   .subscribe(status => {
    if (this.closed || channel !== this.channel) return
    this.connected = status === 'SUBSCRIBED'
    this.tracked = false
    if (this.connected) {
     this.refresh()
     this.schedulePresence()
    } else {
     this.peers.clear()
     this.onPeers([])
    }
   })
 }

 private parsePresence(key: unknown, value: unknown) {
  if (typeof key !== 'string' || key === this.presenceKey || !uuidPattern.test(key)) return null
  try {
   const validated = InstancePresenceRecordType.validate(value)
   return { ...validated, id: InstancePresenceRecordType.createId(key) }
  } catch {
   return null
  }
 }

 private acceptPresence(key: string, value: unknown): boolean {
  if (!Object.hasOwn(this.channel?.presenceState() ?? {}, key)) return false
  const peer = this.parsePresence(key, value)
  if (!peer) return false
  this.peers.set(key, peer)
  this.moving.note(key)
  return true
 }

 private emitPeers() {
  const state = this.channel?.presenceState<{ presence: unknown }>() ?? {}
  for (const key of this.peers.keys()) if (!Object.hasOwn(state, key)) this.peers.delete(key)
  for (const [key, entries] of Object.entries(state)) {
   if (!this.peers.has(key)) {
    const peer = this.parsePresence(key, entries[0]?.presence)
    if (peer) this.peers.set(key, peer)
   }
  }
  this.onPeers([...this.peers.values()])
 }

 setPresence(presence: TLInstancePresence) {
  this.presence = presence
  this.schedulePresence()
 }

 private schedulePresence() {
  if (this.closed || this.presenceTimer || !this.connected || !this.presence) return
  this.presenceTimer = setTimeout(() => {
   this.presenceTimer = null
   if (!this.channel || !this.connected || !this.presence || this.closed) return
   if (!this.tracked) {
    this.tracked = true
    void this.channel.track({ presence: this.presence }).then(result => {
     if (result !== 'ok') this.tracked = false
    }).catch(() => { this.tracked = false })
   }
   void this.channel.send({
    type: 'broadcast', event: 'cursor', payload: { key: this.presenceKey, presence: this.presence },
   }).catch(() => {})
  }, Math.max(this.options.drawing?.() ? 250 : 0, messageInterval(this.peers.size, this.moving.count + 1, 30, 100)))
 }

 async stop() {
  this.closed = true
  this.doc.off('update', this.onUpdate)
  window.removeEventListener('online', this.refresh)
  if (this.timer) clearTimeout(this.timer)
  if (this.pollTimer) clearInterval(this.pollTimer)
  if (this.presenceTimer) clearTimeout(this.presenceTimer)
  if (this.channel) void this.client.removeChannel(this.channel).catch(() => {})
  await this.running?.catch(() => {})
  this.serverDoc.destroy()
 }
}
