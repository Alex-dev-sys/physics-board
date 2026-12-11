import JSZip from 'jszip'

// A 2×2 red PNG.
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFklEQVR42mP8z8DwnwEJMDGgAcICAPj0Af9lIRuyAAAAAElFTkSuQmCC', 'base64')
const namespaces = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" ' +
 'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" ' +
 'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" ' +
 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ' +
 'xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"'

function drawing(relation: string, attribute: 'embed' | 'link' = 'embed') {
 return '<w:p><w:r><w:drawing><wp:inline><wp:extent cx="952500" cy="952500"/><wp:docPr id="1" name="Рисунок"/>' +
  '<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic>' +
  '<pic:nvPicPr><pic:cNvPr id="0" name="picture.png"/><pic:cNvPicPr/></pic:nvPicPr>' +
  `<pic:blipFill><a:blip r:${attribute}="${relation}"/></pic:blipFill>` +
  '<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="952500" cy="952500"/></a:xfrm><a:prstGeom prst="rect"/></pic:spPr>' +
  '</pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>'
}

const paragraph = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`

export type WordFixture = {
 text: string
 nextPage?: string
 paragraphs?: string[]
 table?: string[][]
 picture?: boolean
 /** HTML embedded as an alternative-format chunk. */
 html?: string
 /** A picture whose relationship points to an external address. */
 externalPicture?: string
}

export async function wordDocument(fixture: WordFixture | string): Promise<Buffer> {
 const { text, nextPage, paragraphs, table, picture, html, externalPicture } = typeof fixture === 'string' ? { text: fixture } as WordFixture : fixture
 const zip = new JSZip()
 const relations: string[] = []
 let body = paragraph(text)
 if (table) {
  body += '<w:tbl><w:tblPr><w:tblBorders><w:top w:val="single" w:sz="4"/><w:bottom w:val="single" w:sz="4"/>' +
   '<w:insideH w:val="single" w:sz="4"/><w:insideV w:val="single" w:sz="4"/></w:tblBorders></w:tblPr>' +
   table.map(row => '<w:tr>' + row.map(cell => `<w:tc>${paragraph(cell)}</w:tc>`).join('') + '</w:tr>').join('') + '</w:tbl>'
 }
 if (picture) {
  zip.file('word/media/picture.png', png)
  relations.push('<Relationship Id="rIdPicture" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/picture.png"/>')
  body += drawing('rIdPicture')
 }
 if (externalPicture) {
  relations.push(`<Relationship Id="rIdExternal" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="${externalPicture}" TargetMode="External"/>`)
  body += drawing('rIdExternal', 'link') + drawing('rIdExternal')
 }
 if (html) {
  zip.file('word/chunk.html', html)
  relations.push('<Relationship Id="rIdChunk" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/aFChunk" Target="chunk.html"/>')
  body += '<w:altChunk r:id="rIdChunk"/>'
 }
 if (paragraphs) body += paragraphs.map(paragraph).join('')
 if (nextPage) body += '<w:p><w:r><w:br w:type="page"/></w:r></w:p>' + paragraph(nextPage)
 body += paragraph('Конец документа')

 zip.file('[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
  '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>' +
  '<Default Extension="png" ContentType="image/png"/><Default Extension="html" ContentType="text/html"/>' +
  '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>')
 zip.file('_rels/.rels', '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
  '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>')
 zip.file('word/_rels/document.xml.rels', '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
  relations.join('') + '</Relationships>')
 zip.file('word/document.xml', `<?xml version="1.0" encoding="UTF-8"?><w:document ${namespaces}><w:body>${body}</w:body></w:document>`)
 return zip.generateAsync({ type: 'nodebuffer' })
}

export const docxType = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
