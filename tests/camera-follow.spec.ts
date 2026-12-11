import { expect, test } from '@playwright/test'
import { atom, type Box, type Editor } from 'tldraw'
import type { SupabaseClient } from '@supabase/supabase-js'
import { TeacherCamera, type FollowState } from '../app/cloud/camera-follow'

test('following survives teacher movements and stops on the first manual movement', () => {
 const camera = atom('viewport', { x: 0, y: 0, z: 1 })
 const editor = {
  getCamera: () => camera.get(),
  zoomToBounds: (view: Box) => camera.set({ x: view.x, y: view.y, z: 1 }),
 } as unknown as Editor
 let receive!: (event: { payload: unknown }) => void
 const channel = {
  on(_type: string, _filter: object, callback: typeof receive) { receive = callback; return this },
  subscribe() {},
 }
 const client = { channel: () => channel, removeChannel: async () => {} } as unknown as SupabaseClient
 let state: FollowState = { available: false, following: false }
 const student = new TeacherCamera(client, crypto.randomUUID(), editor, false, next => { state = next })
 const send = (x: number) => receive({ payload: { x, y: 10, w: 500, h: 300 } })
 student.start()
 try {
  send(Infinity)
  expect(state.available).toBe(false)
  send(100)
  expect(state.available).toBe(true)
  expect(camera.get().x).toBe(0)
  student.follow(true)
  expect(camera.get().x).toBe(100)
  send(200)
  send(300)
  expect(camera.get().x).toBe(300)
  expect(state.following).toBe(true)
  camera.set({ x: 90, y: 60, z: 2 })
  expect(state.following).toBe(false)
  send(400)
  expect(camera.get().x).toBe(90)
 } finally {
  student.stop()
 }
})
