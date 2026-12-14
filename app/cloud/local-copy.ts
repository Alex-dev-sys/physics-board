/** Append the full Yjs state without erasing updates from other tabs.
 * Only a successful commit of this write proves the state reached storage. */
export function commitLocalCopy(db: IDBDatabase, update: Uint8Array): Promise<void> {
 return new Promise((resolve, reject) => {
  const tx = db.transaction('updates', 'readwrite', { durability: 'strict' })
  tx.oncomplete = () => resolve()
  tx.onabort = tx.onerror = () => reject(tx.error ?? new Error('Не удалось записать локальную копию'))
  tx.objectStore('updates').add(update)
 })
}
