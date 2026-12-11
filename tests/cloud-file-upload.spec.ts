import { expect, test } from '@playwright/test'
import { createClient } from '@supabase/supabase-js'
import { uploadRoomMaterial } from '../app/cloud/rooms'
import { docxType, wordDocument } from './docx-fixture'

test('Supabase receives Word and other attachments as binary without changing their bytes', async () => {
 const room = crypto.randomUUID()
 const doc = await wordDocument('Проверка загрузки Word')
 for (const [name, type, expected, extension] of [
  ['задача.docx', docxType, 'application/octet-stream', 'bin'],
  ['данные.csv', 'text/csv', 'application/octet-stream', 'bin'],
  ['файл', '', 'application/octet-stream', 'bin'],
  ['лист.pdf', 'application/pdf', 'application/pdf', 'pdf'],
  ['рисунок.png', 'image/png', 'image/png', 'png'],
 ]) {
  const file = new File([new Uint8Array(doc)], name, { type })
  const requests: Request[] = []
  const client = createClient('https://example.invalid', 'test-only', {
   auth: { persistSession: false, autoRefreshToken: false },
   global: { fetch: async (input, init) => {
    requests.push(new Request(input, init))
    return Response.json({ Key: 'board-materials/test' })
   } },
  })
  const path = await uploadRoomMaterial(room, file, client)
  expect(path).toMatch(new RegExp('^' + room + '/[a-f0-9-]{36}[.]' + extension + '$'))
  expect(requests).toHaveLength(1)
  const request = requests[0]
  expect(new URL(request.url).pathname).toBe('/storage/v1/object/board-materials/' + path)
  const sent = (await request.formData()).get('') as File
  expect(sent.type, name).toBe(expected)
  expect(Buffer.from(await sent.arrayBuffer()).equals(doc)).toBe(true)
  expect(file.type).toBe(type)
 }
})
