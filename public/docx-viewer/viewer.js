// Runs inside a sandboxed frame with an opaque origin. It receives only the
// bytes of a Word file. Only page images and status leave this frame.
;(function () {
 'use strict'
 var maxEntries = 4000
 var maxUnpackedBytes = 160 * 1024 * 1024
 // Every participant lays the document out on opening the board, and its text and tables
 // are what takes the time. This is thousands of ordinary pages.
 var maxMarkupBytes = 30 * 1024 * 1024
 var body = document.getElementById('document')
 var started = false
 var pages = []
 var omitted = 0

 function send(message) { parent.postMessage(message, '*') }

 document.addEventListener('keydown', function (event) {
  if (event.key === 'Escape') {
   event.preventDefault()
   send({ type: 'close' })
  }
 }, true)
 // Links inside a document may only move within it.
 document.addEventListener('click', function (event) {
  var link = event.target instanceof Element ? event.target.closest('a[href]') : null
  if (link && (link.getAttribute('href') || '').charAt(0) !== '#') event.preventDefault()
 }, true)
 document.addEventListener('submit', function (event) { event.preventDefault() }, true)

 function checkArchive(zip) {
  var entries = 0, unpacked = 0, markup = 0
  zip.forEach(function (path, file) {
   var size = file._data && typeof file._data.uncompressedSize === 'number' ? file._data.uncompressedSize : 0
   entries++
   unpacked += size
   if (/\.(xml|rels)$/i.test(path)) markup += size
  })
  if (entries > maxEntries || unpacked > maxUnpackedBytes || markup > maxMarkupBytes) throw new Error('too-large')
 }

 // Word often writes both a manual break and a lastRenderedPageBreak at
 // the next line. Keep standalone layout hints, even in mixed documents.
 // docx-preview only splits once per paragraph, so end each fragment with
 // its own break run. This also keeps the text preceding a break in place.
 function normalizeBreaks(root) {
  const blocks = []
  let atBoundary = true
  let previousSection
  function inheritHeaders(props) {
   if (!props) return
   if (previousSection) {
    props.headerRefs ??= previousSection.headerRefs
    props.footerRefs ??= previousSection.footerRefs
   }
   previousSection = props
  }
  const breakRun = () => ({ type: 'run', children: [{ type: 'break', break: 'page' }] })
  for (const block of root.children) {
   if (block.type !== 'paragraph') {
    blocks.push(block)
    atBoundary = false
    continue
   }
   inheritHeaders(block.sectionProps)
   const paragraph = { ...block, children: [] }
   let split = false
   if (paragraph.pageBreakBefore) {
    paragraph.pageBreakBefore = !atBoundary
    atBoundary = true
   }
   for (const run of block.children) {
    if (run.type !== 'run') {
     paragraph.children.push(run)
     if (run.children?.length) atBoundary = false
     continue
    }
    let items = []
    for (const item of run.children) {
     if (item.type !== 'break' || (item.break !== 'page' && item.break !== 'lastRenderedPageBreak')) {
      items.push(item)
      if (!run.fieldRun && (item.type !== 'text' || item.text.trim())) atBoundary = false
      continue
     }
     if (item.break === 'lastRenderedPageBreak' && atBoundary) continue
     if (items.length) paragraph.children.push({ ...run, children: items })
     items = []
     if (item.break === 'lastRenderedPageBreak' && !paragraph.children.length) {
      paragraph.pageBreakBefore = true
     } else {
      paragraph.children.push(breakRun())
      blocks.push({ ...paragraph, sectionProps: undefined })
      split = true
      paragraph.children = []
      paragraph.pageBreakBefore = false
     }
     atBoundary = true
    }
    if (items.length) paragraph.children.push({ ...run, children: items })
   }
   // A section terminator just after a manual break belongs to the page
   // that ended. A separate empty article would push the next text down.
   const previous = blocks.at(-1)
   const endsSection = block.sectionProps && !block.children.length &&
    previous?.children?.at(-1)?.children?.at(-1)?.break === 'page' && !previous.sectionProps
   if (paragraph.children.length || (!split && !endsSection)) {
    blocks.push(paragraph)
   } else if (block.sectionProps) {
    previous.sectionProps = block.sectionProps
   }
  }
  inheritHeaders(root.props)
  root.children = blocks
 }

 // Header/footer fields store the result of the last update. Reusing that
 // value on every sheet would print the same page number throughout.
 function markPageFields(node) {
  if (node.type !== 'paragraph') {
   for (const child of node.children || []) markPageFields(child)
   return
  }
  let instruction = '', field
  for (const run of node.children) {
   for (const item of run.children || []) {
    if (item.type === 'instruction') instruction += item.text
    if (item.type === 'complexField') {
     field = item.charType === 'separate' && /^\s*PAGE\b/i.test(instruction)
     instruction = ''
    }
    if (field && item.type === 'text' && /^\s*\d+\s*$/.test(item.text)) {
     run.className = 'word-page-number'
     field = false
    }
   }
  }
 }

 function numberPage(section, index) {
  for (const field of section.querySelectorAll('.word-page-number')) {
   field.textContent = field.textContent.replace(/\d+/, String(index))
  }
 }

 async function render(bytes, inline) {
  const zip = await window.JSZip.loadAsync(bytes)
  checkArchive(zip)
  const options = {
   keepOrigin: true,
   inWrapper: true,
   ignoreLastRenderedPageBreak: false,
   useBase64URL: inline,
   breakPages: true,
   // Embedded HTML would run in a frame of its own; it is not shown.
   renderAltChunks: false,
  }
  const doc = await window.docx.parseAsync(bytes, options)
  const alignReferences = await window.prepareWordExtras?.(doc, zip, options)
  omitted += window.countMissingCharts?.(doc) || 0
  normalizeBreaks(doc.documentPart.body)
  for (const part of doc.parts) {
   if (part.rootElement) markPageFields(part.rootElement)
  }
  body.replaceChildren(...await window.docx.renderDocument(doc, options))
  alignReferences?.(body)
  body.querySelectorAll('.docx-wrapper > section.docx').forEach((section, i) => numberPage(section, i + 1))
 }

 // Word stores explicit breaks and sometimes the page breaks of its last
 // layout. For flowing text, cut between lines using the browser's layout.
 async function paginate() {
  await Promise.all(Array.from(body.querySelectorAll('img'), img => img.decode().catch(() => { omitted++ })))
  await document.fonts.ready
  for (const section of body.querySelectorAll('.docx-wrapper > section.docx')) {
   if (!section.style.width) section.style.width = '794px'
   if (!section.style.minHeight) section.style.minHeight = '1123px'
   if (!section.style.paddingLeft) section.style.padding = '72px 80px'
   const style = getComputedStyle(section)
   const width = section.offsetWidth, height = Math.round(parseFloat(style.minHeight))
   if (!height || !width || width > 6000 || height > 6000) throw new Error('too-large')
   const top = Math.min(height / 4, parseFloat(style.paddingTop))
   const bottom = Math.min(height / 4, parseFloat(style.paddingBottom))
   const total = section.offsetHeight
   const lines = []
   if (total > height + 2) {
    const origin = section.getBoundingClientRect().top
    const range = document.createRange()
    range.selectNodeContents(section)
    for (const box of range.getClientRects()) {
     if (box.height > 0 && box.height < height / 3) lines.push([box.top - origin, box.bottom - origin])
    }
   }
   let start = 0
   while (start < total) {
    if (pages.length >= 2000) throw new Error('too-large')
    const margin = start ? top : 0
    let end = start + height - margin
    if (end >= total - 2) end = total
    else {
     end -= bottom
     const limit = end
     for (const [y, edge] of lines) {
      if (y < limit && edge > limit && y > start + height / 3) end = Math.min(end, y)
     }
    }
    pages.push({ section, width, height, start, end, margin })
    start = end
   }
  }
  if (!pages.length) throw new Error('invalid')
  send({ type: 'pages', count: pages.length, omitted })
 }

 async function paint(index, request) {
  const { section, width, height, start, end, margin } = pages[index - 1]
  const scale = Math.min(2.5, Math.sqrt(3200000 / (width * height)), 4096 / Math.max(width, height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(width * scale)
  canvas.height = Math.round(height * scale)
  const sheet = document.createElement('div')
  // Font variables and list counters are scoped to the wrapper.
  sheet.className = 'docx-wrapper'
  sheet.style.cssText = 'display:block;padding:0;background:white;overflow:hidden;width:' + width + 'px;height:' + height + 'px'
  for (const style of body.querySelectorAll('style')) sheet.append(style.cloneNode(true))
  const clip = document.createElement('div')
  clip.style.cssText = 'overflow:hidden;margin-top:' + margin + 'px;height:' + (end - start) + 'px'
  const copy = section.cloneNode(true)
  numberPage(copy, index)
  copy.style.transform = 'translateY(-' + start + 'px)'
  clip.append(copy)
  sheet.append(clip)
  // Serialize only inside the sandbox. The board never inserts document HTML.
  const xml = new XMLSerializer().serializeToString(sheet)
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="' + canvas.width + '" height="' + canvas.height +
   '" viewBox="0 0 ' + width + ' ' + height + '"><foreignObject width="100%" height="100%">' + xml + '</foreignObject></svg>'
  const image = new Image()
  image.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg)
  await image.decode()
  canvas.getContext('2d').drawImage(image, 0, 0)
  const bitmap = await createImageBitmap(canvas)
  parent.postMessage({ type: 'page', request, bitmap }, '*', [bitmap])
 }

 window.addEventListener('message', function (event) {
  var data = event.data
  if (event.source !== parent || !data) return
  if (data.type === 'page' && Number.isInteger(data.page) && pages[data.page - 1]) {
   paint(data.page, data.request).catch(() => send({ type: 'failed', request: data.request }))
   return
  }
  if (started || data.type !== 'render' || !(data.bytes instanceof ArrayBuffer)) return
  started = true
  render(data.bytes, data.inline === true).then(function () {
   if (data.inline === true) return paginate()
   send({ type: 'rendered' })
  }).catch(function (error) {
   send({ type: 'failed', reason: error && error.message === 'too-large' ? 'too-large' : 'invalid' })
  })
 })
 send({ type: 'ready' })
})()
