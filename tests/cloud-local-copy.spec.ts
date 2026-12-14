import { expect, test } from '@playwright/test'
import { commitLocalCopy } from '../app/cloud/local-copy'

test('local copy requires a committed write and can recover after an abort', async ({ page }) => {
 await page.goto('/')
 await page.addScriptTag({ content: 'window.commitCopy = ' + commitLocalCopy.toString() })
 const result = await page.evaluate(async () => {
  const commit = (window as unknown as { commitCopy: typeof commitLocalCopy }).commitCopy
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
   const open = indexedDB.open('test-cloud-copy')
   open.onupgradeneeded = () => open.result.createObjectStore('updates', { autoIncrement: true })
   open.onsuccess = () => resolve(open.result)
   open.onerror = () => reject(open.error)
  })
  const add = IDBObjectStore.prototype.add
  IDBObjectStore.prototype.add = function (...args) {
   const request = add.apply(this, args)
   request.onsuccess = () => this.transaction.abort()
   return request
  }
  const rejected = await commit(db, new Uint8Array([1])).then(() => false, () => true)
  IDBObjectStore.prototype.add = add
  await commit(db, new Uint8Array([2]))
  const values = await new Promise<number[]>((resolve, reject) => {
   const read = db.transaction('updates').objectStore('updates').getAll()
   read.onsuccess = () => resolve(read.result.map(update => update[0]))
   read.onerror = () => reject(read.error)
  })
  db.close()
  return { rejected, values }
 })
 expect(result).toEqual({ rejected: true, values: [2] })
})
