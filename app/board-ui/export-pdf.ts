import { Box, type Editor, type TLShapeId } from 'tldraw'
import { collectExportProblems } from '../pdf-shape'

export type ExportScope = 'selection' | 'page'
export type ExportOrientation = 'portrait' | 'landscape'
export type ExportOptions = { scope: ExportScope; orientation: ExportOrientation; grid: boolean }
export type ExportSheet = { canvas: HTMLCanvasElement; missing: string[]; orientation: ExportOrientation }

// A4 at 200 dots per inch, with 10 mm margins.
const sheetPortrait = { width: 1654, height: 2339 }
const margin = 79
const padding = 16
const a4 = { width: 595.28, height: 841.89 }

export function exportShapeIds(editor: Editor, scope: ExportScope): TLShapeId[] {
 return scope === 'selection' ? editor.getSelectedShapeIds() : [...editor.getCurrentPageShapeIds()]
}

/** The orientation that best fits the shapes, used until the teacher picks one. */
export function suggestedOrientation(editor: Editor, scope: ExportScope): ExportOrientation {
 const bounds = editor.getShapesPageBounds(exportShapeIds(editor, scope))
 return bounds && bounds.w > bounds.h ? 'landscape' : 'portrait'
}

function withChildren(editor: Editor, ids: TLShapeId[]) {
 const shapes = new Set<TLShapeId>()
 const visit = (id: TLShapeId) => { shapes.add(id); for (const child of editor.getSortedChildIdsForParent(id)) visit(child) }
 ids.forEach(visit)
 return [...shapes]
}

/** Names of pictures whose files cannot be read now; they would be missing from the sheet. */
async function missingImages(editor: Editor, ids: TLShapeId[]): Promise<string[]> {
 const missing: string[] = []
 await Promise.all(withChildren(editor, ids).map(async id => {
  const shape = editor.getShape(id)
  if (shape?.type !== 'image' && shape?.type !== 'video') return
  const assetId = (shape.props as { assetId?: string | null }).assetId
  const asset = assetId ? editor.getAsset(assetId as never) : undefined
  const name = asset && 'name' in asset.props ? String(asset.props.name) || 'Изображение' : 'Изображение'
  try {
   const url = asset && await editor.resolveAssetUrl(asset.id, { shouldResolveToOriginal: true })
   if (!url) throw new Error()
   if (!url.startsWith('data:')) {
    const response = await fetch(url, { signal: AbortSignal.timeout(10_000) })
    if (!response.ok) throw new Error()
    await response.body?.cancel()
   }
  } catch {
   missing.push(name)
  }
 }))
 return missing
}

/**
 * Draw the shapes on one A4 sheet. Cursors, selection and panels are not
 * board shapes, so they never reach the sheet. Fonts load first so that
 * Cyrillic and Greek letters in labels and formulas keep their shapes.
 */
export async function renderSheet(editor: Editor, options: ExportOptions): Promise<ExportSheet | null> {
 const ids = exportShapeIds(editor, options.scope)
 // The same bounds the picture has: parts of shapes hidden by a frame do not count.
 const visible = withChildren(editor, ids).flatMap(id => editor.getShapeMaskedPageBounds(id) ?? [])
 if (!visible.length) return null
 const bounds = Box.Common(visible)
 await document.fonts.ready
 const sheet = options.orientation === 'portrait' ? sheetPortrait : { width: sheetPortrait.height, height: sheetPortrait.width }
 const areaWidth = sheet.width - margin * 2, areaHeight = sheet.height - margin * 2
 const contentWidth = bounds.w + padding * 2, contentHeight = bounds.h + padding * 2
 // Small drawings are not stretched to the whole sheet: 4 dots per board unit at 200 dpi is about twice their size on screen.
 const scale = Math.min(areaWidth / contentWidth, areaHeight / contentHeight, 4)
 const [{ result: image, problems }, missing] = await Promise.all([
  collectExportProblems(() => editor.toImage(ids, { format: 'png', background: false, padding, pixelRatio: scale, darkMode: false })),
  missingImages(editor, ids),
 ])
 const bitmap = await createImageBitmap(image.blob)
 // tldraw leaves out the padding around a single frame or a picture that holds everything else.
 const inset = Math.max(0, (image.width - bounds.w) / 2)
 const width = image.width * scale, height = image.height * scale
 const left = (sheet.width - width) / 2, top = (sheet.height - height) / 2
 const canvas = document.createElement('canvas')
 canvas.width = sheet.width
 canvas.height = sheet.height
 const context = canvas.getContext('2d')!
 context.fillStyle = '#ffffff'
 context.fillRect(0, 0, sheet.width, sheet.height)
 if (options.grid && editor.getDocumentSettings().gridSize > 0) {
  // Grid lines follow the board's own cells, so vectors still read in cells on paper.
  const cell = editor.getDocumentSettings().gridSize * scale
  const originX = left - (bounds.minX - inset) * scale, originY = top - (bounds.minY - inset) * scale
  context.save()
  context.beginPath()
  context.rect(margin, margin, areaWidth, areaHeight)
  context.clip()
  context.strokeStyle = '#dfe3ea'
  context.lineWidth = Math.max(1, scale / 2)
  context.beginPath()
  for (let x = originX + Math.ceil((margin - originX) / cell) * cell; x <= sheet.width - margin; x += cell) { context.moveTo(x, margin); context.lineTo(x, sheet.height - margin) }
  for (let y = originY + Math.ceil((margin - originY) / cell) * cell; y <= sheet.height - margin; y += cell) { context.moveTo(margin, y); context.lineTo(sheet.width - margin, y) }
  context.stroke()
  context.restore()
 }
 context.drawImage(bitmap, left, top, width, height)
 bitmap.close()
 return { canvas, missing: [...new Set([...problems, ...missing])], orientation: options.orientation }
}

/** A PDF with one A4 page that holds the sheet as a JPEG picture. */
export async function sheetToPdf(sheet: ExportSheet): Promise<Blob> {
 const blob = await new Promise<Blob>((resolve, reject) => sheet.canvas.toBlob(result => result ? resolve(result) : reject(new Error('Не удалось подготовить PDF')), 'image/jpeg', 0.92))
 const jpeg = new Uint8Array(await blob.arrayBuffer())
 return new Blob([buildPdf(jpeg, sheet.canvas.width, sheet.canvas.height, sheet.orientation)], { type: 'application/pdf' })
}

export function buildPdf(jpeg: Uint8Array, pixelWidth: number, pixelHeight: number, orientation: ExportOrientation): Uint8Array<ArrayBuffer> {
 const page = orientation === 'portrait' ? a4 : { width: a4.height, height: a4.width }
 const size = `${page.width.toFixed(2)} ${page.height.toFixed(2)}`
 const content = `q ${size.split(' ')[0]} 0 0 ${size.split(' ')[1]} 0 0 cm /Sheet Do Q`
 const encoder = new TextEncoder()
 const parts: Uint8Array[] = []
 const offsets: number[] = []
 let length = 0
 const write = (part: string | Uint8Array) => { const bytes = typeof part === 'string' ? encoder.encode(part) : part; parts.push(bytes); length += bytes.length }
 const object = (body: () => void) => { offsets.push(length); write(`${offsets.length} 0 obj\n`); body(); write('\nendobj\n') }
 write('%PDF-1.4\n%\xe2\xe3\xcf\xd3\n')
 object(() => write('<< /Type /Catalog /Pages 2 0 R >>'))
 object(() => write('<< /Type /Pages /Kids [3 0 R] /Count 1 >>'))
 object(() => write(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${size}] /Resources << /XObject << /Sheet 4 0 R >> >> /Contents 5 0 R >>`))
 object(() => { write(`<< /Type /XObject /Subtype /Image /Width ${pixelWidth} /Height ${pixelHeight} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>\nstream\n`); write(jpeg); write('\nendstream') })
 object(() => write(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`))
 object(() => write('<< /Producer (Physics board) >>'))
 const xref = length
 write(`xref\n0 ${offsets.length + 1}\n0000000000 65535 f \n${offsets.map(offset => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}`)
 write(`trailer\n<< /Size ${offsets.length + 1} /Root 1 0 R /Info ${offsets.length} 0 R >>\nstartxref\n${xref}\n%%EOF\n`)
 const result = new Uint8Array(length)
 let at = 0
 for (const part of parts) { result.set(part, at); at += part.length }
 return result
}
