import { test, expect, type Browser, type BrowserContext, type WebSocketRoute, type Page } from '@playwright/test'
import { createClient } from '@supabase/supabase-js'
import * as Y from 'yjs'
import { readCloudRecords } from '../app/cloud/store-binding'
import { openMaterials } from './board-helpers'
import { cloudTestConfig, recordCloudUser, watchCloudSignups } from './cloud-test-config'

/** Records of the board copy the app works on: the generation named in localStorage, never the "-base" copy. */
async function cloudRecordIds(page:Page):Promise<string[]>{
 const updates=await page.evaluate(async()=>{
  let name:string|undefined
  const key=Object.keys(localStorage).find(value=>value.startsWith('physics-board-generation-'))
  try{const stored=key?JSON.parse(localStorage.getItem(key)??'null'):null;if(typeof stored?.name==='string'&&!stored.name.endsWith('-base'))name=stored.name}catch{/* Fall back to the first generation. */}
  const databases=(await indexedDB.databases()).map(db=>db.name).filter((value):value is string=>!!value)
  // Before the first generation is confirmed, the app works on the room's default copy.
  name??=databases.find(value=>value.startsWith('physics-board-cloud-')&&!value.endsWith('-base')&&!/-g\d+$/.test(value))
  // Opening a missing database would create it; wait for the app to write it instead.
  if(!name||!databases.includes(name))return []
  const db=await new Promise<IDBDatabase>((resolve,reject)=>{const request=indexedDB.open(name);request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error)})
  const values=await new Promise<Uint8Array[]>((resolve,reject)=>{const request=db.transaction('updates').objectStore('updates').getAll();request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error)})
  db.close()
  return values.map(value=>Array.from(value))
 })
 const doc=new Y.Doc()
 for(const bytes of updates)Y.applyUpdate(doc,new Uint8Array(bytes))
 const ids=Object.keys(readCloudRecords(doc))
 doc.destroy()
 return ids
}

type CloudPage={context:BrowserContext;page:Page;uploads:Set<string>}
// An upload is a POST to /storage/v1/object/board-materials/<room>/<file>; signed URLs live under /object/sign/.
const uploadPath=/\/storage\/v1\/object\/board-materials\/([0-9a-f-]{36}\/[^/]+)$/

/** A browser of its own, guarded before its first navigation, that remembers the files it uploaded. */
async function cloudPage(browser:Browser,errors:string[]):Promise<CloudPage>{
 const context=await browser.newContext()
 const page=await context.newPage()
 const uploads=new Set<string>()
 page.on('pageerror',e=>errors.push(e.message))
 page.on('response',response=>{
  if(response.request().method()!=='POST'||!response.ok())return
  const path=new URL(response.url()).pathname.match(uploadPath)?.[1]
  if(path)uploads.add(decodeURIComponent(path))
 })
 await watchCloudSignups(page)
 return {context,page,uploads}
}

/** Each test user removes only the files it uploaded itself, while it is still a room member. */
async function closeCloudPage({context,page,uploads}:CloudPage){
 try{
  const session=await page.evaluate(()=>{const key=Object.keys(localStorage).find(value=>value.startsWith('sb-')&&value.endsWith('-auth-token'));return key?JSON.parse(localStorage.getItem(key)||'null'):null}).catch(()=>null)
  if(typeof session?.user?.id!=='string')return
  recordCloudUser(session.user.id)
  if(!uploads.size||!session.access_token||!session.refresh_token)return
  const {url,key}=cloudTestConfig()
  const client=createClient(url,key,{auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false}})
  const {error:sessionError}=await client.auth.setSession({access_token:session.access_token,refresh_token:session.refresh_token})
  if(sessionError){console.warn('cloud cleanup: test session could not be restored');return}
  const {error}=await client.storage.from('board-materials').remove([...uploads])
  if(error)console.warn('cloud cleanup: test uploads were not removed:',error.message)
 }finally{
  await context.close()
 }
}

/**
 * The owner dialog starts on the viewer link. Switch to the editor link,
 * creating it when the room has none, and return it.
 */
async function ownerEditorLink(page:Page):Promise<string>{
 const dialog=page.getByRole('dialog',{name:'Пригласить на доску'})
 await expect(dialog).toBeVisible({timeout:45000})
 const viewer=dialog.getByRole('radio',{name:'Только смотреть'})
 await expect(viewer).toBeVisible({timeout:20000})
 await expect(viewer).toBeChecked()
 await expect(dialog.getByLabel('Ссылка для просмотра').or(dialog.getByRole('button',{name:'Создать ссылку'}))).toBeVisible()
 await dialog.getByRole('radio',{name:'Рисовать и добавлять файлы'}).check()
 const field=dialog.getByLabel('Ссылка для редактирования')
 if(!await field.isVisible())await dialog.getByRole('button',{name:'Создать ссылку'}).click()
 await expect(field).toBeVisible({timeout:20000})
 const url=await field.inputValue()
 expect(url).toContain('#cloud=')
 expect(new URL(url).pathname).toBe('/board')
 await dialog.getByRole('button',{name:'Закрыть',exact:true}).click()
 await expect(dialog).toBeHidden()
 return url
}

test.skip(process.env.RUN_CLOUD_INTEGRATION !== '1', 'Requires RUN_CLOUD_INTEGRATION=1')
test.setTimeout(90000)
test.beforeEach(({baseURL})=>{
 // Only the local app: these tests create rooms and users and must never reach production.
 const host=baseURL?new URL(baseURL).hostname:''
 if(!['localhost','127.0.0.1'].includes(host))throw new Error('Cloud integration tests run only against the local app')
 cloudTestConfig()
})

test('independent browsers share a cloud board and recover after reopening',async({browser})=>{
 const errors:string[]=[]
 const first=await cloudPage(browser,errors),second=await cloudPage(browser,errors)
 const a=first.page,b=second.page
 try{
  await a.goto('/dev-cloud')
  await a.getByRole('button',{name:'Добавить фигуру'}).click()
  await a.getByRole('button',{name:'Создать облачную комнату'}).click()
  await expect(a.getByTestId('status')).toHaveText('saved',{timeout:30000})
  await expect(a.locator('.tl-canvas:visible')).toBeVisible()
  await expect.poll(()=>a.locator('[data-shape-id]:visible').count()).toBe(1)
  const url=a.url()
  await b.goto(url)
  await expect(b.getByTestId('status')).toHaveText('saved',{timeout:30000})
  await expect.poll(()=>b.locator('[data-shape-id]').count()).toBe(1)
  await Promise.all([a.getByRole('button',{name:'Добавить фигуру'}).click(),b.getByRole('button',{name:'Добавить фигуру'}).click()])
  await expect.poll(()=>a.locator('[data-shape-id]:visible').count(),{timeout:20000}).toBe(3)
  await expect.poll(()=>b.locator('[data-shape-id]').count(),{timeout:20000}).toBe(3)
  await expect.poll(()=>a.evaluate(()=>(window as any).testEditor.store.allRecords().filter((r:any)=>r.typeName==='instance_presence').length),{timeout:20000}).toBeGreaterThan(0)
  await a.bringToFront();await a.mouse.move(500,400)
  await expect(b.locator('.tl-collaborator__cursor')).toBeVisible({timeout:10000})
  const oldCursor=await b.locator('.tl-collaborator__cursor').boundingBox()
  for(let i=0;i<10;i++){await a.mouse.move(520+i*15,400);await a.waitForTimeout(140)}
  await expect.poll(async()=>{const bounds=await b.locator('.tl-collaborator__cursor').boundingBox();return bounds&&oldCursor?Math.abs(bounds.x-oldCursor.x):0},{timeout:10000}).toBeGreaterThan(30)
  await expect(a.getByTestId('status')).toHaveText('saved',{timeout:20000})
  await expect(b.getByTestId('status')).toHaveText('saved',{timeout:20000})
  await a.reload()
  await expect(a.getByTestId('status')).toHaveText('saved',{timeout:30000})
  await expect.poll(()=>a.locator('[data-shape-id]:visible').count()).toBe(3)
  expect(errors).toEqual([])
 }finally{await closeCloudPage(first);await closeCloudPage(second)}
})

test('main board shares its existing image and synchronizes another browser',async({browser})=>{
 const errors:string[]=[],failures:string[]=[]
 const first=await cloudPage(browser,errors),second=await cloudPage(browser,errors)
 const a=first.page,b=second.page
 const {url:cloudUrl}=cloudTestConfig()
 let socket:WebSocketRoute|undefined,blockSocket=false
 await a.routeWebSocket(/\/realtime\/v1\/websocket/,ws=>{if(blockSocket){void ws.close();return}socket=ws;ws.connectToServer()})
 for(const page of [a,b]){
  // Status and path only: no query strings, headers or tokens.
  page.on('response',response=>{if(response.status()>=400&&response.url().startsWith(cloudUrl))failures.push(`${response.status()} ${new URL(response.url()).pathname}`)})
 }
 try{
  await a.goto('/board')
  const panel=await openMaterials(a)
  await expect(panel.getByRole('button',{name:'Пружина'})).toBeVisible()
  const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/a4sAAAAASUVORK5CYII=','base64')
  await a.locator('input[type=file]').setInputFiles({name:'task.png',mimeType:'image/png',buffer:png})
  await a.locator('.media-footer').getByRole('button',{name:'На доску'}).click()
  await expect(a.locator('img.tl-image')).toHaveCount(1)
  const before=await a.locator('[data-shape-id]:visible').count()
  await a.getByRole('button',{name:'Поделиться'}).click()
  const url=await ownerEditorLink(a)
  await b.goto(url)
  await expect(b.locator('.session')).toHaveText('Редактирование',{timeout:30000})
  await expect.poll(()=>b.locator('[data-shape-id]').count(),{timeout:30000}).toBe(before)
  const image=b.locator('img.tl-image').first()
  await expect(image).toBeVisible({timeout:20000})
  await expect.poll(()=>image.evaluate((el:HTMLImageElement)=>el.complete&&el.naturalWidth>0),{timeout:15000}).toBe(true)
  await (await openMaterials(b)).getByRole('button',{name:'Резистор'}).click()
  await expect.poll(()=>a.locator('[data-shape-id]:visible').count(),{timeout:20000}).toBeGreaterThan(before)
  await a.bringToFront()
  for(let i=0;i<10;i++){await a.mouse.move(400+i*20,400);await a.waitForTimeout(140)}
  await expect(a.getByText('Сохранено в облаке')).toBeVisible({timeout:10000})
  expect(socket).toBeDefined()
  blockSocket=true
  await socket!.close()
  const beforeIds=await cloudRecordIds(a)
  await a.getByRole('button',{name:'Карандаш'}).click()
  await a.mouse.move(360,550);await a.mouse.down();await a.mouse.move(800,550,{steps:40});await a.mouse.up()
  await expect.poll(async()=> (await cloudRecordIds(a)).filter(id=>id.startsWith('shape:')&&!beforeIds.includes(id)).length,{timeout:10000}).toBe(1)
  const original=(await cloudRecordIds(a)).find(id=>id.startsWith('shape:')&&!beforeIds.includes(id))
  expect(original).toBeTruthy()
  await expect.poll(async()=> (await cloudRecordIds(b)).includes(original!),{timeout:20000}).toBe(true)
  await a.getByRole('button',{name:'Ластик'}).click()
  await a.getByRole('button',{name:'Часть штриха'}).click()
  await expect(a.locator('.tl-canvas:visible')).toBeVisible()
  await a.mouse.move(600,530);await a.mouse.down();await a.mouse.move(600,570,{steps:6});await a.mouse.up()
  try{await expect.poll(async()=> (await cloudRecordIds(a)).filter(id=>id.startsWith('shape:')&&!beforeIds.includes(id)).length,{timeout:10000}).toBe(2)}
  catch(error){console.log('Author board:',(await a.locator('body').innerText()).slice(0,1800),'Canvas:',await a.locator('.tl-canvas:visible').count(),'Browser errors:',errors,'Failed requests:',failures);throw error}
  const fragments=(await cloudRecordIds(a)).filter(id=>id.startsWith('shape:')&&!beforeIds.includes(id))
  expect(fragments).toHaveLength(2)
  try{await expect.poll(async()=>{const ids=await cloudRecordIds(b);return fragments.every(id=>id&&ids.includes(id))},{timeout:20000}).toBe(true)}
  catch(error){console.log('Board status:',await a.locator('.board-name').innerText(),'Failed requests:',failures,'Browser errors:',errors);throw error}
  await a.getByTitle('Отменить').click()
  await expect.poll(async()=>{const ids=await cloudRecordIds(b);return fragments.filter(id=>id&&ids.includes(id)).length},{timeout:20000}).toBe(1)
  try{await expect(a.getByText('Сохранено в облаке')).toBeVisible({timeout:20000})}
  catch(error){console.log('Board status:',await a.locator('.board-name').innerText(),'Failed requests:',failures,'Browser errors:',errors);throw error}
  blockSocket=false
  await a.reload()
  await expect(a.getByText('Сохранено в облаке')).toBeVisible({timeout:30000})
  await expect.poll(()=>a.locator('[data-shape-id]:visible').count()).toBeGreaterThan(before)
  expect(errors).toEqual([])
 }finally{await closeCloudPage(first);await closeCloudPage(second)}
})



test('shared PDF opens on both boards, follows pages and inserts a crop',async({browser})=>{
 const generator=await browser.newPage()
 await watchCloudSignups(generator)
 await generator.setContent('<html><body><h1>First problem</h1><div style="break-before:page"><h1>Second problem</h1></div></body></html>')
 const pdf=await generator.pdf({format:'A4'});await generator.close()
 const errors:string[]=[]
 const first=await cloudPage(browser,errors),second=await cloudPage(browser,errors)
 const a=first.page,b=second.page
 try{
  await a.goto('/board')
  const panel=await openMaterials(a)
  await expect(panel.getByRole('button',{name:'Пружина'})).toBeVisible()
  await a.locator('input[type=file]').setInputFiles({name:'problems.pdf',mimeType:'application/pdf',buffer:pdf})
  const pdfA=a.locator('.board-pdf[aria-label="problems.pdf"]:visible')
  const pdfB=b.locator('.board-pdf[aria-label="problems.pdf"]')
  const toolbarA=a.getByRole('toolbar',{name:'Действия с problems.pdf'})
  const toolbarB=b.getByRole('toolbar',{name:'Действия с problems.pdf'})
  await expect(toolbarA).toContainText('1 / 2',{timeout:20000})
  await a.getByTitle('Следующая страница').click()
  await expect(toolbarA).toContainText('2 / 2')
  await a.getByRole('button',{name:'Поделиться'}).click()
  const url=await ownerEditorLink(a)
  let firstOpenAttempts=0
  await b.route('**/storage/v1/object/sign/**',async route=>{
   firstOpenAttempts++
   if(firstOpenAttempts===1)await route.abort('internetdisconnected')
   else await route.fallback()
  })
  await b.goto(url)
  await expect(b.locator('.session')).toHaveText('Редактирование',{timeout:30000})
  await expect(pdfB.getByText('Не удалось открыть PDF')).toBeVisible({timeout:30000})
  await b.evaluate(()=>window.dispatchEvent(new Event('online')))
  await expect(pdfB.locator('canvas')).toBeVisible({timeout:30000})
  const bounds=await pdfB.locator('canvas').boundingBox()
  expect(bounds).not.toBeNull()
  await b.mouse.click(bounds!.x+bounds!.width/2,bounds!.y+bounds!.height/2)
  await expect(toolbarB).toContainText('2 / 2')
  expect(firstOpenAttempts).toBeGreaterThanOrEqual(2)
  await b.unroute('**/storage/v1/object/sign/**')
  await b.getByTitle('Предыдущая страница').click()
  await expect(pdfA.locator('canvas')).toHaveAttribute('aria-label','problems.pdf, страница 1',{timeout:20000})
  const shapes=await a.locator('[data-shape-id]:visible').count()
  await b.getByTitle('Вырезать фрагмент').click()
  await b.mouse.move(bounds!.x+15,bounds!.y+75);await b.mouse.down();await b.mouse.move(bounds!.x+130,bounds!.y+160);await b.mouse.up()
  await b.getByRole('button',{name:'На доску',exact:true}).click()
  await expect.poll(()=>a.locator('[data-shape-id]:visible').count(),{timeout:20000}).toBeGreaterThan(shapes)
  await b.mouse.click(bounds!.x+bounds!.width/2,bounds!.y+bounds!.height/2)
  await b.getByTitle('Действия с PDF').click()
  await b.getByRole('button',{name:'Удалить PDF'}).click()
  await expect(pdfA).toHaveCount(0,{timeout:20000})
  await b.locator('input[type=file]').setInputFiles({name:'second.pdf',mimeType:'application/pdf',buffer:pdf})
  const secondPdf=a.locator('.board-pdf[aria-label="second.pdf"]:visible canvas')
  await expect(secondPdf).toBeVisible({timeout:30000})
  await expect(secondPdf).toHaveAttribute('aria-label','second.pdf, страница 1')
  await b.getByTitle('Следующая страница').click()
  await expect(secondPdf).toHaveAttribute('aria-label','second.pdf, страница 2',{timeout:20000})
  expect(errors).toEqual([])
 }finally{await closeCloudPage(first);await closeCloudPage(second)}
})

test('viewer follows the teacher, is promoted and demoted live, and the owner keeps access after rotating the link',async({browser})=>{
 test.setTimeout(180000)
 const errors:string[]=[]
 const first=await cloudPage(browser,errors),second=await cloudPage(browser,errors)
 const a=first.page,b=second.page
 const dialog=a.getByRole('dialog',{name:'Пригласить на доску'})
 const closeDialog=async()=>{await dialog.getByRole('button',{name:'Закрыть',exact:true}).click();await expect(dialog).toBeHidden()}
 const zoom=()=>b.evaluate(()=>(window as any).testEditor.getCamera().z as number)
 try{
  await a.goto('/board')
  await a.getByRole('button',{name:'Поделиться'}).click()
  // The new room opens the owner dialog on the viewer link; create it when missing.
  await expect(dialog).toBeVisible({timeout:45000})
  const viewerRole=dialog.getByRole('radio',{name:'Только смотреть'})
  await expect(viewerRole).toBeVisible({timeout:20000})
  await expect(viewerRole).toBeChecked()
  const viewerField=dialog.getByLabel('Ссылка для просмотра')
  if(!await viewerField.isVisible())await dialog.getByRole('button',{name:'Создать ссылку'}).click()
  await expect(viewerField).toBeVisible({timeout:20000})
  const viewerLink=await viewerField.inputValue()
  // Boolean checks keep the links out of failure messages.
  expect(viewerLink.includes('#cloud=')&&new URL(viewerLink).pathname==='/board').toBe(true)
  await closeDialog()
  await expect(a.locator('.session')).toHaveText('Вы ведёте занятие')
  const originalHash=new URL(a.url()).hash
  expect(originalHash.startsWith('#cloud=')&&originalHash!==new URL(viewerLink).hash).toBe(true)

  await b.goto(viewerLink)
  await expect(b.locator('.session')).toHaveText('Просмотр',{timeout:30000})
  await expect(b.locator('.readonly-banner')).toHaveText('Режим просмотра: можно двигать и масштабировать свой вид')
  await expect(b.getByRole('button',{name:'Добавить файл'})).toHaveCount(0)
  await expect.poll(()=>b.locator('[data-shape-id]').count(),{timeout:30000}).toBeGreaterThan(0)
  const shapes=await b.locator('[data-shape-id]').count()
  const files=await b.evaluateHandle(()=>{const data=new DataTransfer();data.items.add(new File(['%PDF-1.4'],'task.pdf',{type:'application/pdf'}));data.items.add(new File(['x'],'notes.txt',{type:'text/plain'}));return data})
  await b.locator('.workspace').dispatchEvent('drop',{dataTransfer:files})
  // Tool shortcuts other than select and hand are ignored, and no control for adding files takes focus.
  await b.keyboard.press('p')
  expect(await b.evaluate(()=>(window as any).testEditor.getCurrentToolId())).toBe('select')
  await expect(b.locator('input[type=file]')).toBeHidden()
  await b.evaluate(()=>{
   const paste=new DataTransfer()
   paste.setData('text/plain','Viewer cannot paste')
   document.querySelector('.tl-canvas')!.dispatchEvent(new ClipboardEvent('paste',{bubbles:true,cancelable:true,clipboardData:paste}))
  })
  await expect(b.locator('[data-shape-id]')).toHaveCount(shapes)
  await expect(b.locator('.board-pdf')).toHaveCount(0)
  expect(second.uploads.size).toBe(0)

  // The owner's camera arrives on its own channel; following is opt-in.
  const follow=b.getByRole('button',{name:/за преподавателем/})
  await expect(follow).toBeVisible({timeout:20000})
  await expect(follow).toHaveAttribute('aria-pressed','false')
  await follow.click()
  await expect(follow).toHaveAttribute('aria-pressed','true')
  await expect(follow).toContainText('Вы следите за преподавателем')
  const followed=await zoom()
  await a.bringToFront()
  await a.getByTitle('Увеличить').click()
  await expect.poll(zoom,{timeout:15000}).toBeGreaterThan(followed*1.01)
  await expect(follow).toHaveAttribute('aria-pressed','true')
  await b.bringToFront()
  await b.getByTitle('Уменьшить').click()
  await expect(follow).toHaveAttribute('aria-pressed','false')
  await expect(follow).toContainText('Следовать за преподавателем')

  // Opened after the student joined, the dialog lists them; the student's browser rechecks its role every few seconds.
  await expect(a.getByText('Сохранено в облаке')).toBeVisible({timeout:20000})
  await a.getByRole('button',{name:'Поделиться'}).click()
  await expect(dialog).toBeVisible()
  const rights=dialog.getByLabel(/^Права участника/)
  await expect(rights).toHaveCount(1,{timeout:20000})
  await expect(rights).toHaveValue('viewer')
  await rights.selectOption('editor')
  await expect(rights).toHaveValue('editor')
  await expect(rights).toBeEnabled()
  await expect(b.locator('.session')).toHaveText('Редактирование',{timeout:15000})
  await expect(b.getByRole('button',{name:'Добавить файл'}).first()).toBeVisible()
  await expect(b.locator('.readonly-banner')).toHaveCount(0)
  await rights.selectOption('viewer')
  await expect(rights).toHaveValue('viewer')
  await expect(rights).toBeEnabled()
  await expect(b.locator('.session')).toHaveText('Просмотр',{timeout:15000})
  await expect(b.locator('.readonly-banner')).toBeVisible()
  await expect(b.getByRole('button',{name:'Добавить файл'})).toHaveCount(0)

  // Rotate the link the room was created with; the owner's cached membership still opens the room.
  await dialog.getByRole('radio',{name:'Рисовать и добавлять файлы'}).check()
  const editorField=dialog.getByLabel('Ссылка для редактирования')
  await expect(editorField).toBeVisible()
  expect(new URL(await editorField.inputValue()).hash===originalHash).toBe(true)
  await dialog.getByRole('button',{name:'Новая ссылка'}).click()
  await expect.poll(async()=>{const value=await editorField.inputValue();return value.includes('#cloud=')&&new URL(value).hash!==originalHash},{timeout:20000}).toBe(true)
  await expect(dialog.getByRole('alert')).toHaveCount(0)
  await closeDialog()
  await a.reload()
  expect(new URL(a.url()).hash===originalHash).toBe(true)
  await expect(a.locator('.session')).toHaveText('Вы ведёте занятие',{timeout:30000})
  await expect(a.getByText('Сохранено в облаке')).toBeVisible({timeout:30000})
  expect(errors).toEqual([])
 }finally{await closeCloudPage(first);await closeCloudPage(second)}
})
