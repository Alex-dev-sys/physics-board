import { copyFile, cp, mkdir } from 'node:fs/promises'

await mkdir('public', { recursive: true })
await copyFile('node_modules/pdfjs-dist/build/pdf.worker.min.mjs', 'public/pdf.worker.min.mjs')
// pdf.js 6 loads image decoders (JBIG2, JPEG 2000), colour profiles, standard
// fonts and character maps from these folders. Without them scanned pages render blank.
for (const folder of ['cmaps', 'standard_fonts', 'wasm', 'iccs']) {
 await cp(`node_modules/pdfjs-dist/${folder}`, `public/pdfjs/${folder}`, { recursive: true })
}
