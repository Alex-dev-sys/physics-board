import { test, expect } from '@playwright/test'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import {
 cloudRole, createCloudInvite, createCloudRoom, getRoomMaterialUrl, joinCloudRoom, listCloudMembers,
 removeCloudMember, setCloudMemberRole, uploadRoomMaterial,
} from '../app/cloud/rooms'
import { createTLSchema, DocumentRecordType, PageRecordType, TLDOCUMENT_ID, type IndexKey } from 'tldraw'
import * as Y from 'yjs'
import { publishCloudUpdate } from '../app/cloud/publish'
import { seedCloudDocument } from '../app/cloud/store-binding'
import { decodeUpdate, encodeUpdate } from '../app/cloud/wire'
import { cloudTestConfig, recordCloudUser } from './cloud-test-config'

test.skip(process.env.RUN_CLOUD_INTEGRATION !== '1', 'Requires RUN_CLOUD_INTEGRATION=1')
test.setTimeout(60000)

/** The local board-sync route. These tests create users and rooms and must never reach production. */
function localEndpoint(baseURL:string|undefined):string {
 const host=baseURL?new URL(baseURL).hostname:''
 if(!['localhost','127.0.0.1'].includes(host))throw new Error('Cloud integration tests run only against the local app')
 return new URL('/api/board-sync',baseURL).href
}

/** Anonymous test users; every ID is recorded before the test can fail, so cleanup finds it. */
async function signInClients(count:number):Promise<{clients:SupabaseClient[];userIds:string[]}> {
 const {url,key}=cloudTestConfig()
 const clients:SupabaseClient[]=[],userIds:string[]=[]
 for(let i=0;i<count;i++){
  const client=createClient(url,key,{auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false}})
  clients.push(client)
  const {data,error}=await client.auth.signInAnonymously()
  expect(error).toBeNull();expect(data.user?.id).toBeTruthy()
  recordCloudUser(data.user!.id)
  userIds.push(data.user!.id)
 }
 return {clients,userIds}
}

function emptySnapshot() {
 const document=DocumentRecordType.create({id:TLDOCUMENT_ID})
 const page=PageRecordType.create({id:PageRecordType.createId('page'),name:'Page 1',index:'a1' as IndexKey})
 return {store:{[document.id]:document,[page.id]:page},schema:createTLSchema().serialize()}
}

function subscribe(client:SupabaseClient, topic:string, onMessage?:(value:string)=>void) {
 const channel=client.channel(topic,{config:{private:true,broadcast:{ack:true}}})
 if(onMessage)channel.on('broadcast',{event:'probe'},({payload})=>onMessage(payload.value))
 const result=new Promise<string>(resolve=>{
  const timeout=setTimeout(()=>resolve('TIMEOUT'),12000)
  channel.subscribe((status,error)=>{if(error)console.log('realtime error',error.message);if(status==='SUBSCRIBED'||status==='CHANNEL_ERROR'||status==='TIMED_OUT'){clearTimeout(timeout);resolve(status)}})
 })
 return {channel,result}
}

test('anonymous room members have isolated checkpoints, storage, and private realtime',async({baseURL})=>{
 const endpoint=localEndpoint(baseURL)
 const {clients}=await signInClients(3)
 const [owner,member,outsider]=clients
 const snapshot=emptySnapshot()
 let path:string|undefined
 try {
  console.log('cloud: create room')
  const room=await createCloudRoom(snapshot,owner)
  console.log('cloud: outsider read')
  const before=await outsider.from('board_documents').select('room_id').eq('room_id',room.id)
  expect(before.error).toBeNull();expect(before.data).toEqual([])
  console.log('cloud: invalid invite')
  await expect(joinCloudRoom('b'.repeat(64),outsider)).rejects.toThrow()
  console.log('cloud: join')
  const joined=await joinCloudRoom(room.token,member)
  expect(joined.id).toBe(room.id);expect(joined.revision).toBe(0)
  console.log('cloud: upload material')
  path=await uploadRoomMaterial(room.id,new Blob(['test'],{type:'application/pdf'}),owner)
  console.log('cloud: signed URL')
  const signed=await getRoomMaterialUrl(room.id,path,member)
  expect((await fetch(signed)).status).toBe(200)
  const range=await fetch(signed,{headers:{Range:'bytes=0-1'}})
  expect(range.status).toBe(206);expect(await range.text()).toBe('te')
  await expect(getRoomMaterialUrl(room.id,path,outsider)).rejects.toThrow()
  console.log('cloud: concurrent durable updates')
  const docA=new Y.Doc(),docB=new Y.Doc(),restored=new Y.Doc()
  const publish=(client:SupabaseClient,doc:Y.Doc,initialize=false)=>
   publishCloudUpdate(client,room.id,encodeUpdate(Y.encodeStateAsUpdate(doc)),undefined,initialize,endpoint)
  try {
   seedCloudDocument(docA,snapshot)
   expect(await publish(owner,docA,true)).toBe(1)
   Y.applyUpdate(docB,Y.encodeStateAsUpdate(docA))
   docA.getMap('tl_fields').set('document:document\u001fname',['Class'])
   docB.getMap('tl_fields').set('document:document\u001fgridSize',[20])
   await Promise.all([publish(owner,docA),publish(member,docB)])
   const read=await member.from('board_checkpoints').select('revision,payload').eq('room_id',room.id).single()
   expect(read.error).toBeNull();expect(read.data.revision).toBe(3)
   Y.applyUpdate(restored,decodeUpdate(read.data.payload))
   expect(restored.getMap('tl_fields').get('document:document\u001fname')).toEqual(['Class'])
   expect(restored.getMap('tl_fields').get('document:document\u001fgridSize')).toEqual([20])
   const hidden=await outsider.from('board_checkpoints').select('revision').eq('room_id',room.id)
   expect(hidden.error).toBeNull();expect(hidden.data).toEqual([])
  } finally {docA.destroy();docB.destroy();restored.destroy()}
  let resolveMessage:(value:string)=>void=()=>{}
  const received=new Promise<string>(resolve=>{resolveMessage=resolve})
  await Promise.all(clients.map(client=>client.realtime.setAuth()))
  console.log('cloud: realtime')
  const a=subscribe(owner,`board:${room.id}`), b=subscribe(member,`board:${room.id}`,resolveMessage), c=subscribe(outsider,`board:${room.id}`)
  try {
   expect(await a.result).toBe('SUBSCRIBED');expect(await b.result).toBe('SUBSCRIBED');expect(await c.result).not.toBe('SUBSCRIBED')
   expect(await a.channel.send({type:'broadcast',event:'probe',payload:{value:'ok'}})).toBe('ok')
   expect(await Promise.race([received,new Promise(resolve=>setTimeout(()=>resolve('timeout'),8000))])).toBe('ok')
  } finally {await Promise.all(clients.map(client=>client.removeAllChannels()))}
 } finally {
  console.log('cloud: cleanup')
  if(path){const {error}=await owner.storage.from('board-materials').remove([path]);expect(error).toBeNull()}
  await Promise.all(clients.map(client=>client.auth.signOut()))
 }
})

test('the owner changes roles, viewers cannot write, and a removed member cannot rejoin by the same link',async({baseURL})=>{
 const endpoint=localEndpoint(baseURL)
 const {clients,userIds}=await signInClients(3)
 const [owner,student,newcomer]=clients
 const studentId=userIds[1]
 const snapshot=emptySnapshot()
 const doc=new Y.Doc()
 try {
  const room=await createCloudRoom(snapshot,owner)
  seedCloudDocument(doc,snapshot)
  const edit=(name:string)=>{doc.getMap('tl_fields').set('document:document\u001fname',[name]);return encodeUpdate(Y.encodeStateAsUpdate(doc))}
  const publish=(client:SupabaseClient,payload?:string,initialize=false)=>publishCloudUpdate(client,room.id,payload,undefined,initialize,endpoint)
  const revision=async(client:SupabaseClient)=>{
   const {data,error}=await client.from('board_checkpoints').select('revision').eq('room_id',room.id).single()
   expect(error).toBeNull()
   return Number(data!.revision)
  }
  expect(await publish(owner,encodeUpdate(Y.encodeStateAsUpdate(doc)),true)).toBe(1)

  console.log('cloud roles: join by the viewer link')
  const viewerLink=await createCloudInvite(room.id,'viewer',owner)
  expect((await joinCloudRoom(viewerLink,student)).id).toBe(room.id)
  expect(await cloudRole(room.id,student)).toBe('viewer')
  expect(await cloudRole(room.id,owner)).toBe('owner')
  expect((await listCloudMembers(room.id,owner)).find(member=>member.userId===studentId)?.role).toBe('viewer')

  console.log('cloud roles: a viewer reads but cannot write')
  // Reading the confirmed revision is allowed.
  expect(await publish(student)).toBe(1)
  await expect(publish(student,edit('Viewer'))).rejects.toMatchObject({status:403})
  expect(await revision(student)).toBe(1)
  // Staged parts of a large update are refused by row-level security…
  const upload=crypto.randomUUID()
  const staged=await student.from('board_update_parts').insert({room_id:room.id,upload_id:upload,part:0,payload:edit('Viewer staged')})
  expect(staged.error).not.toBeNull()
  // …and the route refuses to commit an upload for a viewer.
  const {data:{session:studentSession}}=await student.auth.getSession()
  expect(studentSession).toBeTruthy()
  const committed=await fetch(endpoint,{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+studentSession!.access_token},body:JSON.stringify({room:room.id,upload,parts:1})})
  expect(committed.status).toBe(403)
  // Storage refuses uploads into the room folder.
  const strayPath=`${room.id}/${crypto.randomUUID()}.pdf`
  const stored=await student.storage.from('board-materials').upload(strayPath,new Blob(['viewer'],{type:'application/pdf'}),{contentType:'application/pdf',upsert:false})
  // If the policy ever lets it through, the uploader removes its own file at once.
  if(!stored.error)await student.storage.from('board-materials').remove([strayPath])
  expect(stored.error).not.toBeNull()
  expect(await revision(owner)).toBe(1)

  console.log('cloud roles: only the owner manages the room')
  await expect(setCloudMemberRole(room.id,studentId,'editor',student)).rejects.toThrow()
  await expect(createCloudInvite(room.id,'editor',student)).rejects.toThrow()
  await expect(removeCloudMember(room.id,userIds[0],student)).rejects.toThrow()

  console.log('cloud roles: promote and demote')
  await setCloudMemberRole(room.id,studentId,'editor',owner)
  expect(await cloudRole(room.id,student)).toBe('editor')
  expect(await publish(student,edit('Editor'))).toBe(2)
  await setCloudMemberRole(room.id,studentId,'viewer',owner)
  expect(await cloudRole(room.id,student)).toBe('viewer')
  await expect(publish(student,edit('Demoted'))).rejects.toMatchObject({status:403})
  expect(await revision(owner)).toBe(2)

  console.log('cloud roles: remove the member')
  await removeCloudMember(room.id,studentId,owner)
  expect((await listCloudMembers(room.id,owner)).some(member=>member.userId===studentId)).toBe(false)
  await expect(cloudRole(room.id,student)).rejects.toThrow()
  await expect(publish(student)).rejects.toMatchObject({status:403})
  const documents=await student.from('board_documents').select('room_id').eq('room_id',room.id)
  expect(documents.error).toBeNull();expect(documents.data).toEqual([])
  const checkpoints=await student.from('board_checkpoints').select('revision').eq('room_id',room.id)
  expect(checkpoints.error).toBeNull();expect(checkpoints.data).toEqual([])

  console.log('cloud roles: the removed account cannot rejoin')
  await expect(joinCloudRoom(viewerLink,student)).rejects.toThrow()
  // The removal applies to the account in this room, not to one link.
  await expect(joinCloudRoom(room.token,student)).rejects.toThrow()
  expect((await listCloudMembers(room.id,owner)).some(member=>member.userId===studentId)).toBe(false)
  await expect(publish(student)).rejects.toMatchObject({status:403})
  // The link itself still works for others.
  expect((await joinCloudRoom(viewerLink,newcomer)).id).toBe(room.id)
  expect(await cloudRole(room.id,newcomer)).toBe('viewer')
  expect(await revision(newcomer)).toBe(2)
 } finally {
  doc.destroy()
  await Promise.all(clients.map(client=>client.auth.signOut()))
 }
})


