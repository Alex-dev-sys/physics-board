// Runs inside a sandboxed frame with an opaque origin. It receives only the
// bytes of a Word file and reports back whether the document was rendered.
;(function () {
 'use strict'
 var maxEntries = 4000
 var maxUnpackedBytes = 160 * 1024 * 1024
 var body = document.getElementById('document')
 var started = false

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
  var entries = 0, unpacked = 0
  zip.forEach(function (_path, file) {
   entries++
   unpacked += file._data && typeof file._data.uncompressedSize === 'number' ? file._data.uncompressedSize : 0
  })
  if (entries > maxEntries || unpacked > maxUnpackedBytes) throw new Error('too-large')
 }

 function render(bytes) {
  return window.JSZip.loadAsync(bytes).then(function (zip) {
   checkArchive(zip)
   return window.docx.renderAsync(bytes, body, undefined, {
    inWrapper: true,
    ignoreLastRenderedPageBreak: true,
    breakPages: true,
    // Embedded HTML would run in a frame of its own; it is not shown.
    renderAltChunks: false,
   })
  })
 }

 window.addEventListener('message', function (event) {
  var data = event.data
  if (event.source !== parent || started || !data || data.type !== 'render' || !(data.bytes instanceof ArrayBuffer)) return
  started = true
  render(data.bytes).then(function () {
   send({ type: 'rendered' })
  }, function (error) {
   send({ type: 'failed', reason: error && error.message === 'too-large' ? 'too-large' : 'invalid' })
  })
 })
 send({ type: 'ready' })
})()
