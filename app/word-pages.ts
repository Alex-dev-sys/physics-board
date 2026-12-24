// Keep the parsed document in an opaque frame. The editor receives one
// rasterized page at a time and can use it for crops and board exports.
export const wordViewerPath = '/file-viewer'
export const maxWordBytes = 50 * 1024 * 1024
export const wordTimeout = 20_000

export class WordPages {
 numPages = 0
 /** Pictures and charts of the document that the viewer could not draw. */
 omitted = 0
 private readonly frame = document.createElement('iframe')
 private request = 0
 private closed = false
 private pending?: {
  resolve: (image?: ImageBitmap) => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout>
 }

 async open(blob: Blob) {
  if (blob.size > maxWordBytes) throw new Error('Документ слишком большой')
  const bytes = await blob.arrayBuffer()
  if (this.closed) throw new Error('Просмотр закрыт')
  this.frame.setAttribute('sandbox', 'allow-scripts')
  this.frame.setAttribute('aria-hidden', 'true')
  this.frame.tabIndex = -1
  this.frame.referrerPolicy = 'no-referrer'
  this.frame.style.cssText = 'position:fixed;left:-2000px;top:0;width:1200px;height:1400px;visibility:hidden;pointer-events:none'
  this.frame.src = wordViewerPath
  this.frame.onload = () => {
   this.frame.onload = null
   this.frame.contentWindow?.postMessage({ type: 'render', inline: true, bytes }, '*', [bytes])
  }
  window.addEventListener('message', this.receive)
  const ready = this.wait()
  document.body.append(this.frame)
  try {
   await ready
   return this
  } catch (error) {
   this.destroy()
   throw error
  }
 }

 async page(page: number) {
  if (this.closed) throw new Error('Просмотр закрыт')
  const result = this.wait()
  this.frame.contentWindow?.postMessage({ type: 'page', page, request: ++this.request }, '*')
  const bitmap = await result
  if (!bitmap) throw new Error('Нет страницы')
  return bitmap
 }

 private wait() {
  this.cancel()
  return new Promise<ImageBitmap | undefined>((resolve, reject) => {
   const timer = setTimeout(() => this.cancel(), wordTimeout)
   this.pending = { resolve, reject, timer }
  })
 }

 private receive = ({ source, data }: MessageEvent) => {
  if (source !== this.frame.contentWindow || !data) return
  if (!this.pending || (data.request !== undefined && data.request !== this.request)) {
   if (data.bitmap instanceof ImageBitmap) data.bitmap.close()
   return
  }
  if (data.type === 'pages' && !this.numPages && Number.isInteger(data.count) && data.count > 0 && data.count <= 2000) {
   this.numPages = data.count
   if (Number.isInteger(data.omitted) && data.omitted > 0 && data.omitted < 10_000) this.omitted = data.omitted
   this.pending.resolve()
  } else if (data.type === 'page' && data.request === this.request && data.bitmap instanceof ImageBitmap) {
   this.pending.resolve(data.bitmap)
  } else if (data.type === 'failed') {
   this.cancel()
   return
  } else return
  clearTimeout(this.pending.timer)
  this.pending = undefined
 }

 private cancel() {
  if (!this.pending) return
  clearTimeout(this.pending.timer)
  this.pending.reject(new Error('Страница Word недоступна'))
  this.pending = undefined
 }

 destroy() {
  this.closed = true
  this.cancel()
  window.removeEventListener('message', this.receive)
  this.frame.remove()
 }
}
