import { isEqual } from '@tldraw/utils'
import type { TLRecord } from 'tldraw'
import * as Y from 'yjs'
import { applyCloudDiff, readCloudRecords, type CloudDiff } from './store-binding'

type Records = Record<string, TLRecord>
type Materials = Record<string, unknown>
export type Side = { records: Records; materials: Materials }

/**
 * The result of moving this browser's edits onto a rebuilt server document.
 * conflicts holds this browser's version of every record that could not be
 * merged; the server version was kept for them.
 */
export type RebaseResult = { records: Records; materials: Materials; conflicts: TLRecord[] }

// Nested objects merged key by key; other values are taken whole.
const nested = new Set(['props', 'meta'])

function mergeValue<T>(base: T, mine: T, theirs: T): { value: T; conflict: boolean } {
 if (isEqual(mine, base)) return { value: theirs, conflict: false }
 if (isEqual(theirs, base) || isEqual(mine, theirs)) return { value: mine, conflict: false }
 return { value: theirs, conflict: true }
}

function mergeObject(base: Record<string, unknown>, mine: Record<string, unknown>, theirs: Record<string, unknown>, depth: number) {
 let conflict = false
 const result: Record<string, unknown> = {}
 for (const key of new Set([...Object.keys(base), ...Object.keys(mine), ...Object.keys(theirs)])) {
  const b = base[key], m = mine[key], t = theirs[key]
  if (depth === 0 && nested.has(key) && [b, m, t].every(value => value && typeof value === 'object' && !Array.isArray(value))) {
   const merged = mergeObject(b as Record<string, unknown>, m as Record<string, unknown>, t as Record<string, unknown>, 1)
   result[key] = merged.value
   conflict ||= merged.conflict
   continue
  }
  const merged = mergeValue(b, m, t)
  conflict ||= merged.conflict
  if (merged.value !== undefined) result[key] = merged.value
 }
 return { value: result, conflict }
}

type Links = { parentId?: string; props?: { assetId?: string | null }; fromId?: string; toId?: string }
const links = (record: TLRecord) => record as unknown as Links

/** What the given records need to be shown, their groups, pages and files, taken from source where records lack them. */
function missingReferences(needed: TLRecord[], records: Records, source: Records): Records {
 const found: Records = {}
 const queue = needed.filter(record => record.typeName === 'shape')
 for (let record = queue.pop(); record; record = queue.pop()) {
  for (const id of [links(record).parentId, links(record).props?.assetId]) {
   if (!id || Object.hasOwn(records, id) || Object.hasOwn(found, id) || !Object.hasOwn(source, id)) continue
   found[id] = source[id]
   if (source[id].typeName === 'shape') queue.push(source[id])
  }
 }
 return found
}

/** Conflicting records with everything needed to rebuild them in a separate copy of the merged board. */
export function recoverableConflicts(conflicts: TLRecord[], records: Records, mine: Records): TLRecord[] {
 const kept = new Map(conflicts.map(record => [record.id as string, record]))
 // Contents of a group or frame the server deleted.
 for (let grown = true; grown;) {
  grown = false
  for (const record of Object.values(mine)) {
   const parent = record.typeName === 'shape' ? links(record).parentId : undefined
   if (!parent || kept.has(record.id) || Object.hasOwn(records, record.id) || !kept.has(parent)) continue
   kept.set(record.id, record)
   grown = true
  }
 }
 for (const [id, record] of Object.entries(missingReferences([...kept.values()], records, mine))) if (!kept.has(id)) kept.set(id, record)
 return [...kept.values()]
}

/**
 * Three-way merge of whole board states. base is the last state the server
 * confirmed to this browser, mine is this browser's copy, theirs is the new
 * server document. Only fields this browser changed move across. When both
 * sides changed the same field, or one side deleted a record the other
 * edited, the server version wins and this browser's version is reported.
 */
export function rebaseBoard(base: Side, mine: Side, theirs: Side): RebaseResult {
 const records: Records = {}
 const conflicts: TLRecord[] = []
 for (const id of new Set([...Object.keys(base.records), ...Object.keys(mine.records), ...Object.keys(theirs.records)])) {
  const b = base.records[id], m = mine.records[id], t = theirs.records[id]
  let value: TLRecord | undefined
  if (isEqual(m, b)) value = t
  else if (isEqual(t, b) || isEqual(m, t)) value = m
  else if (b && m && t) {
   const merged = mergeObject(b as never, m as never, t as never, 0)
   value = merged.value as unknown as TLRecord
   if (merged.conflict) conflicts.push(m)
  } else {
   // Deleted on one side and changed on the other, or added on both sides differently.
   value = t
   if (m) conflicts.push(m)
  }
  if (value) records[id] = value
 }
 // One side may delete a file, group or page the other side has just used again.
 Object.assign(records, missingReferences(Object.values(records), records, { ...base.records, ...mine.records }))
 for (const record of Object.values(records)) {
  if (record.typeName === 'binding' && [links(record).fromId, links(record).toId].some(id => !id || !Object.hasOwn(records, id))) delete records[record.id]
 }
 const materials: Materials = {}
 for (const id of new Set([...Object.keys(base.materials), ...Object.keys(mine.materials), ...Object.keys(theirs.materials)])) {
  const merged = mergeValue(base.materials[id], mine.materials[id], theirs.materials[id])
  if (merged.value !== undefined) materials[id] = merged.value
 }
 return { records, materials, conflicts: recoverableConflicts(conflicts, records, mine.records) }
}

export function readSide(doc: Y.Doc): Side {
 return { records: readCloudRecords(doc) as Records, materials: Object.fromEntries(doc.getMap('materials')) }
}

/**
 * A working document for the new generation: the server document plus this
 * browser's merged edits, written as new operations on top of it.
 */
export function rebasedDocument(server: Uint8Array, base: Side, mine: Side): { doc: Y.Doc; conflicts: TLRecord[]; changed: boolean } {
 const doc = new Y.Doc()
 Y.applyUpdate(doc, server)
 const theirs = readSide(doc)
 const merged = rebaseBoard(base, mine, theirs)
 const diff: CloudDiff = {
  put: Object.values(merged.records).filter(record => !isEqual(record, theirs.records[record.id])),
  remove: Object.keys(theirs.records).filter(id => !Object.hasOwn(merged.records, id)) as TLRecord['id'][],
  materials: Object.entries(merged.materials).filter(([id, value]) => !isEqual(value, theirs.materials[id])),
  removedMaterials: Object.keys(theirs.materials).filter(id => !Object.hasOwn(merged.materials, id)),
 }
 applyCloudDiff(doc, diff)
 return { doc, conflicts: merged.conflicts, changed: !!(diff.put.length || diff.remove.length || diff.materials.length || diff.removedMaterials.length) }
}
