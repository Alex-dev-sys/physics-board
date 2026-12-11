import type { RealtimeChannel, SupabaseClient } from '@supabase/supabase-js'
import { Box, react, type Editor } from 'tldraw'

export type FollowState = { available: boolean; following: boolean }
type View = { x: number; y: number; w: number; h: number }

const limit = 1e7
function readView(value: unknown): View | null {
 if (!value || typeof value !== 'object') return null
 const { x, y, w, h } = value as Record<string, unknown>
 if (![x, y, w, h].every(item => typeof item === 'number' && Number.isFinite(item) && Math.abs(item) < limit)) return null
 return (w as number) > 1 && (h as number) > 1 ? { x, y, w, h } as View : null
}

/**
 * The teacher's visible area, sent on its own channel. Only the owner may send
 * on it (row-level security on realtime messages), and it never touches the
 * board document, so following creates no versions. A student follows by
 * choice and stops by moving the camera.
 */
export class TeacherCamera {
 private channel: RealtimeChannel | null = null
 private stopWatching: (() => void) | null = null
 private timer: ReturnType<typeof setTimeout> | null = null
 private heartbeat: ReturnType<typeof setInterval> | null = null
 private lastSeen = 0
 private view: View | null = null
 private expected: string | null = null
 private state: FollowState = { available: false, following: false }

 constructor(
  private readonly client: SupabaseClient,
  private readonly room: string,
  private readonly editor: Editor,
  private readonly leader: boolean,
  private readonly onState: (state: FollowState) => void,
 ) {}

 start() {
  const channel = this.client.channel('board-camera:' + this.room, { config: { private: true, broadcast: { self: false } } })
  this.channel = channel
  if (this.leader) {
   channel.subscribe()
   this.stopWatching = react('send teacher camera', () => {
    this.editor.getViewportPageBounds()
    this.schedule()
   })
   this.heartbeat = setInterval(() => this.send(), 3000)
  } else {
   channel.on('broadcast', { event: 'camera' }, ({ payload }) => this.receive(payload)).subscribe()
   this.heartbeat = setInterval(() => {
    if (this.state.available && Date.now() - this.lastSeen > 10_000) this.update({ available: false, following: false })
   }, 2000)
   this.stopWatching = react('notice manual camera moves', () => {
    const camera = this.editor.getCamera()
    if (this.state.following && this.expected !== null && key(camera) !== this.expected) this.update({ following: false })
   })
  }
 }

 follow(on: boolean) {
  if (this.leader) return
  this.update({ following: on && this.state.available })
  if (on) this.apply()
 }

 private schedule() {
  if (this.timer) return
  this.timer = setTimeout(() => { this.timer = null; this.send() }, 150)
 }

 private send() {
  const bounds = this.editor.getViewportPageBounds()
  void this.channel?.send({ type: 'broadcast', event: 'camera', payload: { x: bounds.x, y: bounds.y, w: bounds.w, h: bounds.h } }).catch(() => {})
 }

 private receive(payload: unknown) {
  const view = readView(payload)
  if (!view) return
  this.view = view
  this.lastSeen = Date.now()
  if (!this.state.available) this.update({ available: true })
  if (this.state.following) this.apply()
 }

 private apply() {
  if (!this.view) return
  // Reactive listeners can run synchronously inside zoomToBounds.
  this.expected = null
  this.editor.zoomToBounds(new Box(this.view.x, this.view.y, this.view.w, this.view.h), { inset: 0 })
  this.expected = key(this.editor.getCamera())
 }

 private update(change: Partial<FollowState>) {
  this.state = { ...this.state, ...change }
  if (!this.state.following) this.expected = null
  this.onState(this.state)
 }

 stop() {
  this.stopWatching?.()
  if (this.timer) clearTimeout(this.timer)
  if (this.heartbeat) clearInterval(this.heartbeat)
  if (this.channel) void this.client.removeChannel(this.channel).catch(() => {})
 }
}

const key = (camera: { x: number; y: number; z: number }) => `${camera.x.toFixed(3)} ${camera.y.toFixed(3)} ${camera.z.toFixed(5)}`
