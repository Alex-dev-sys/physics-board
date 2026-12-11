/**
 * The Word viewer page. It is loaded in a frame with `sandbox="allow-scripts"`
 * and repeats the sandbox in its policy, so even when opened directly it has
 * an opaque origin: no access to the board, its storage or its session. The
 * document may not load anything from the network, submit forms or navigate
 * the board.
 */
export function GET(request: Request) {
 const origin = new URL(request.url).origin
 const policy = [
  "default-src 'none'",
  `script-src ${origin}/docx-viewer/`,
  "style-src 'unsafe-inline'",
  'img-src data: blob:',
  'font-src data: blob:',
  "connect-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
  `frame-ancestors ${origin}`,
  'sandbox allow-scripts',
 ].join('; ')
 const html = `<!DOCTYPE html>
<html lang="ru">
<head>
<meta charset="utf-8">
<meta name="referrer" content="no-referrer">
<title>Просмотр документа</title>
<style>
 html, body { margin: 0; background: #e9ecf1; }
 #document > .docx-wrapper { background: #e9ecf1; padding: 24px 12px; }
 #document > .docx-wrapper > section.docx { box-shadow: 0 6px 24px rgba(20, 24, 33, .16); margin-bottom: 24px; }
</style>
</head>
<body>
<div id="document"></div>
<script src="/docx-viewer/vendor/jszip.min.js"></script>
<script src="/docx-viewer/vendor/docx-preview.min.js"></script>
<script src="/docx-viewer/word-extras.js"></script>
<script src="/docx-viewer/viewer.js"></script>
</body>
</html>`
 return new Response(html, {
  headers: {
   'Content-Type': 'text/html; charset=utf-8',
   'Content-Security-Policy': policy,
   'X-Content-Type-Options': 'nosniff',
   'Referrer-Policy': 'no-referrer',
   'Cache-Control': 'no-store',
  },
 })
}
