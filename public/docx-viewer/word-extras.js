// Elements that docx-preview otherwise drops. Only read the chart's cached
// values in the archive. Never open linked workbooks or insert document HTML.
;(function () {
 'use strict'
 const word = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
 const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
 const chart = 'http://schemas.openxmlformats.org/drawingml/2006/chart'
 const find = (parent, name) => parent?.getElementsByTagNameNS(chart, name)[0]

 function points(series, name) {
  const values = new Map()
  for (const pt of find(series, name)?.getElementsByTagNameNS(chart, 'pt') || []) {
   values.set(pt.getAttribute('idx'), find(pt, 'v')?.textContent)
  }
  return values
 }

 function pieChart(xml, extent) {
  const pie = find(xml, 'pieChart')
  const series = find(pie, 'ser')
  if (!series) return
  const labels = points(series, 'cat')
  const values = Array.from(points(series, 'val'), ([key, value]) => ({
   label: labels.get(key) || String(Number(key) + 1), value: Number(value),
  }))
  const total = values.reduce((sum, item) => sum + item.value, 0)
  if (!Number.isFinite(total) || total <= 0 || values.some(item => item.value < 0) || values.length > 50) return
  const width = Number(extent?.getAttribute('cx')) / 9525 || 480
  const height = Number(extent?.getAttribute('cy')) / 9525 || 260
  if (width < 1 || width > 6000 || height < 1 || height > 6000) return
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('viewBox', '0 0 ' + width + ' ' + height)
  svg.setAttribute('role', 'img')
  svg.setAttribute('aria-label', values.map(v => v.label + ' ' + v.value).join(', '))
  svg.style.cssText = 'vertical-align:middle;max-width:100%;height:auto;font:14px Arial;width:' + width + 'px'
  function draw(tag, props, text) {
   const el = document.createElementNS(svg.namespaceURI, tag)
   for (const [key, value] of Object.entries(props)) el.setAttribute(key, value)
   if (text) el.textContent = text
   svg.append(el)
  }
  const colors = ['#4472c4', '#ed7d31', '#a5a5a5', '#ffc000', '#5b9bd5', '#70ad47']
  const cx = width * 0.36, cy = height / 2, radius = Math.min(cx, cy) * 0.94
  const xy = (angle, r) => [cx + r * Math.sin(angle), cy - r * Math.cos(angle)]
  const step = Math.min(24, height / values.length)
  const percent = find(pie, 'showPercent')?.getAttribute('val') === '1'
  let angle = Number(find(pie, 'firstSliceAng')?.getAttribute('val') || 0) * Math.PI / 180
  values.forEach(({ label, value }, i) => {
   const fill = colors[i % colors.length], fraction = value / total
   const next = angle + 2 * Math.PI * fraction
   if (fraction === 1) draw('circle', { cx, cy, r: radius, fill })
   else if (fraction > 0) {
    const d = ['M', cx, cy, 'L', ...xy(angle, radius), 'A', radius, radius, 0, fraction > 0.5 ? 1 : 0, 1, ...xy(next, radius), 'Z']
    draw('path', { d: d.join(' '), fill, stroke: 'white', 'stroke-width': 2 })
   }
   if (percent && fraction > 0.04) {
    const [x, y] = xy((angle + next) / 2, radius * 0.68)
    draw('text', { x, y: y + 5, fill: 'white', 'text-anchor': 'middle' }, Math.round(fraction * 100) + '%')
   }
   const x = width * 0.75, y = cy + (i - (values.length - 1) / 2) * step
   draw('rect', { x, y: y - 6, width: 12, height: 12, fill })
   draw('text', { x: x + 18, y: y + 5, fill: '#333' }, label)
   angle = next
  })
  return svg
 }

 function alignPageReferences(container) {
  for (const leader of container.querySelectorAll('.word-leader')) {
   const p = leader.closest('p')
   if (!p) continue
   const before = document.createRange(), after = document.createRange()
   before.selectNodeContents(p)
   before.setEndBefore(leader)
   after.selectNodeContents(p)
   after.setStartAfter(leader)
   const title = document.createElement('span'), reference = document.createElement('span')
   title.append(before.cloneContents())
   reference.append(after.cloneContents())
   p.replaceChildren(title, leader, reference)
   p.style.display = 'flex'
   p.style.alignItems = 'baseline'
  }
 }

 /** Charts left in the document after the supported ones were replaced; docx-preview drops them silently. */
 window.countMissingCharts = function (doc) {
  const charts = doc.documentPart._xmlDocument?.getElementsByTagNameNS(chart, 'chart') || []
  return Array.from(charts).filter(ref => !ref.closest('AlternateContent')).length
 }

 window.prepareWordExtras = async function (doc, zip, options) {
  const part = doc.documentPart
  const xml = part._xmlDocument
  if (!xml) return
  const elements = new Map()
  const prefix = 'word-element-' + crypto.getRandomValues(new Uint32Array(4)).join('-') + '-'
  function substitute(node, element) {
   const text = xml.createElementNS(word, 'w:t')
   text.textContent = prefix + elements.size
   elements.set(text.textContent, element)
   node.replaceWith(text)
  }
  for (const tab of Array.from(xml.getElementsByTagNameNS(word, 'ptab'))) {
   if (tab.getAttributeNS(word, 'alignment') !== 'right' || tab.getAttributeNS(word, 'leader') !== 'dot') continue
   const leader = document.createElement('span')
   leader.className = 'word-leader'
   leader.style.cssText = 'flex:1 0 1em;border-bottom:1px dotted currentColor;margin:0 0.2em'
   substitute(tab, leader)
  }
  const charts = new Map()
  for (const ref of Array.from(xml.getElementsByTagNameNS(chart, 'chart'))) {
   const drawing = ref.closest('drawing')
   const path = doc.getPathById(part, ref.getAttributeNS(rel, 'id'))
   const file = path && zip.file(path)
   if (!drawing || !file) continue
   if (!charts.has(path)) {
    const source = await file.async('string').catch(() => '')
    charts.set(path, new DOMParser().parseFromString(source, 'application/xml'))
   }
   const svg = pieChart(charts.get(path), drawing.getElementsByTagNameNS('*', 'extent')[0])
   if (svg) substitute(drawing, svg)
  }
  if (!elements.size) return
  // Re-parse the in-memory main part, leaving the original download intact.
  part.parseXml(xml.documentElement)
  const render = window.docx.defaultOptions.h
  options.h = node => elements.get(node)?.cloneNode(true) ?? render(node)
  return alignPageReferences
 }
})()
