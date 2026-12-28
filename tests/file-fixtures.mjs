// Synthetic Word, PowerPoint, Excel and PDF files for the tests, built from scratch (no real documents).
import { deflateRawSync } from 'node:zlib';

const CRC = Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n >>> 0; });
const crc32 = buf => { let c = 0xffffffff; for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };

// a zip archive: { 'word/document.xml': '<xml…>' } -> Buffer (deflated, as Office writes them)
export function zip(files) {
  const locals = [], central = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const data = Buffer.from(text, 'utf8'), packed = deflateRawSync(data), nameBuf = Buffer.from(name, 'utf8');
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0); head.writeUInt16LE(20, 4); head.writeUInt16LE(8, 8);
    head.writeUInt32LE(crc32(data), 14); head.writeUInt32LE(packed.length, 18); head.writeUInt32LE(data.length, 22); head.writeUInt16LE(nameBuf.length, 26);
    locals.push(head, nameBuf, packed);
    const dir = Buffer.alloc(46);
    dir.writeUInt32LE(0x02014b50, 0); dir.writeUInt16LE(20, 4); dir.writeUInt16LE(20, 6); dir.writeUInt16LE(8, 10);
    dir.writeUInt32LE(crc32(data), 16); dir.writeUInt32LE(packed.length, 20); dir.writeUInt32LE(data.length, 24); dir.writeUInt16LE(nameBuf.length, 28);
    dir.writeUInt32LE(offset, 42);
    central.push(dir, nameBuf);
    offset += 30 + nameBuf.length + packed.length;
  }
  const dirBuf = Buffer.concat(central), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(Object.keys(files).length, 8); end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(dirBuf.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, dirBuf, end]);
}

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"';
const para = (text, { num, ilvl = 0, style } = {}) => `<w:p><w:pPr>${style ? `<w:pStyle w:val="${style}"/>` : ''}${num ? `<w:numPr><w:ilvl w:val="${ilvl}"/><w:numId w:val="${num}"/></w:numPr>` : ''}<w:tabs><w:tab w:val="left" w:pos="720"/></w:tabs></w:pPr><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
// A worksheet: a title, questions numbered by Word (1. 2. with a. b. under 2), a list style, a table, a text box and a tab.
export function docx() {
  const body = [
    para('Unit 5 Homework &amp; Practice'),
    para('Find the angular momentum.', { num: 1 }),
    para('Find the torque.', { num: 1 }),
    para('when the rod is level', { num: 1, ilvl: 1 }),
    para('when it hangs down', { num: 1, ilvl: 1 }),
    para('Explain why.', { num: 1 }),
    para('First style item', { style: 'ListNumber' }),
    '<w:tbl><w:tr><w:tc>' + para('Quantity') + '</w:tc><w:tc>' + para('Units') + '</w:tc></w:tr><w:tr><w:tc>' + para('Torque') + '</w:tc><w:tc>' + para('N m') + '</w:tc></w:tr></w:tbl>',
    '<w:p><w:r><mc:AlternateContent><mc:Choice Requires="wps"><w:txbxContent>' + para('Box text') + '</w:txbxContent></mc:Choice><mc:Fallback><w:txbxContent>' + para('Box text') + '</w:txbxContent></mc:Fallback></mc:AlternateContent></w:r></w:p>',
    '<w:p><w:r><w:t>Name:</w:t></w:r><w:r><w:tab/><w:t>Period:</w:t></w:r><w:r><w:br/><w:t>Due Friday</w:t></w:r></w:p>',
  ].join('');
  const numbering = `<w:numbering ${W}><w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/></w:lvl>`
    + '<w:lvl w:ilvl="1"><w:start w:val="1"/><w:numFmt w:val="lowerLetter"/><w:lvlText w:val="(%2)"/></w:lvl></w:abstractNum>'
    + '<w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0"><w:start w:val="5"/><w:numFmt w:val="upperRoman"/><w:lvlText w:val="%1."/></w:lvl></w:abstractNum>'
    + '<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num><w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num></w:numbering>';
  const styles = `<w:styles ${W}><w:style w:type="paragraph" w:styleId="ListNumber"><w:pPr><w:numPr><w:numId w:val="2"/></w:numPr></w:pPr></w:style></w:styles>`;
  return zip({ '[Content_Types].xml': '<Types/>', 'word/document.xml': `<?xml version="1.0"?><w:document ${W}><w:body>${body}</w:body></w:document>`, 'word/numbering.xml': numbering, 'word/styles.xml': styles });
}

const A = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const shape = lines => `<p:sp><p:txBody>${lines.map(l => `<a:p><a:r><a:t>${l}</a:t></a:r></a:p>`).join('')}</p:txBody></p:sp>`;
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
// Two slides stored in the opposite order to how they're shown; the first shown has speaker notes.
export function pptx() {
  return zip({
    'ppt/presentation.xml': `<p:presentation ${A}><p:sldIdLst><p:sldId id="256" r:id="rId3"/><p:sldId id="257" r:id="rId2"/></p:sldIdLst></p:presentation>`,
    'ppt/_rels/presentation.xml.rels': `<Relationships><Relationship Id="rId2" Type="${REL}/slide" Target="slides/slide1.xml"/><Relationship Id="rId3" Type="${REL}/slide" Target="slides/slide2.xml"/></Relationships>`,
    'ppt/slides/slide1.xml': `<p:sld ${A}><p:cSld><p:spTree>${shape(['Moment of inertia', 'I = Σ m r²'])}</p:spTree></p:cSld></p:sld>`,
    'ppt/slides/slide2.xml': `<p:sld ${A}><p:cSld><p:spTree>${shape(['Torque'])}<p:sp><p:txBody><a:p><a:r><a:t>τ = r × F</a:t></a:r><a:br/><a:r><a:t>in N·m</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`,
    'ppt/slides/_rels/slide2.xml.rels': `<Relationships><Relationship Id="rId1" Type="${REL}/notesSlide" Target="../notesSlides/notesSlide7.xml"/></Relationships>`,
    'ppt/notesSlides/notesSlide7.xml': `<p:notes ${A}><p:cSld><p:spTree>${shape(['The lever arm is perpendicular.'])}${shape(['1'])}</p:spTree></p:cSld></p:notes>`,
  });
}

export function xlsx() {
  const S = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
  return zip({
    'xl/workbook.xml': `<workbook ${S}><sheets><sheet name="Lab data" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': `<Relationships><Relationship Id="rId1" Type="${REL}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
    'xl/sharedStrings.xml': `<sst ${S}><si><t>Trial</t></si><si><r><t>Angle</t></r><r><t xml:space="preserve"> (rad)</t></r></si></sst>`,
    'xl/worksheets/sheet1.xml': `<worksheet ${S}><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>`
      + '<row r="2"><c r="A2"><v>1</v></c><c r="B2"><v>0.5</v></c></row><row r="3"/><row r="4"><c r="A4" t="inlineStr"><is><t>done</t></is></c><c r="B4" t="b"><v>1</v></c></row></sheetData></worksheet>',
  });
}

// A PDF with one Helvetica line per entry of each page (an empty page has no text at all).
export function pdf(pages) {
  const objs = [];
  const font = 3 + pages.length * 2;
  objs[1] = '<< /Type /Catalog /Pages 2 0 R >>';
  objs[2] = `<< /Type /Pages /Kids [${pages.map((_, i) => `${3 + i * 2} 0 R`).join(' ')}] /Count ${pages.length} >>`;
  pages.forEach((lines, i) => {
    const esc = s => s.replace(/[\\()]/g, '\\$&');
    const stream = lines.length ? `BT /F1 12 Tf 72 720 Td ${lines.map((l, k) => `${k ? '0 -18 Td ' : ''}(${esc(l)}) Tj`).join(' ')} ET` : '';
    objs[3 + i * 2] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${font} 0 R >> >> /Contents ${4 + i * 2} 0 R >>`;
    objs[4 + i * 2] = `<< /Length ${Buffer.byteLength(stream, 'latin1')} >>\nstream\n${stream}\nendstream`;
  });
  objs[font] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>';
  let out = '%PDF-1.4\n';
  const offsets = [];
  for (let n = 1; n < objs.length; n++) { offsets[n] = Buffer.byteLength(out, 'latin1'); out += `${n} 0 obj\n${objs[n]}\nendobj\n`; }
  const xref = Buffer.byteLength(out, 'latin1');
  out += `xref\n0 ${objs.length}\n0000000000 65535 f \n${offsets.slice(1).map(o => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objs.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

// ---- OpenDocument, as LibreOffice writes it ----
const O = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" '
  + 'xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" '
  + 'xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" xmlns:presentation="urn:oasis:names:tc:opendocument:xmlns:presentation:1.0" '
  + 'xmlns:xlink="http://www.w3.org/1999/xlink" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0"';
const odf = (type, body, autoStyles = '', more = {}) => zip({
  mimetype: `application/vnd.oasis.opendocument.${type}`,
  'content.xml': `<?xml version="1.0" encoding="UTF-8"?><office:document-content ${O}><office:automatic-styles>${autoStyles}</office:automatic-styles><office:body>${body}</office:body></office:document-content>`,
  ...more,
});
const p = (text, style = 'P2') => `<text:p text:style-name="${style}">${text}</text:p>`;
const item = (text, extra = '') => `<text:list-item>${p(text)}${extra}</text:list-item>`;
const MATH = 'xmlns="http://www.w3.org/1998/Math/MathML"';
// A worksheet: questions numbered by a list style ((a) (b) under 2), carried on after a paragraph and in two more
// lists, a restart at 7, bullets, a list that takes its style from its paragraphs, a header, an empty item, a table,
// a text box, a footnote, two formulas, and a comment and a deleted change that aren't part of the text.
export function odt({ password = false } = {}) {
  const auto = '<text:list-style style:name="L1"><text:list-level-style-number text:level="1" style:num-suffix="." style:num-format="1"/>'
    + '<text:list-level-style-number text:level="2" style:num-prefix="(" style:num-suffix=")" style:num-format="a"/></text:list-style>'
    + '<text:list-style style:name="L2"><text:list-level-style-bullet text:level="1" text:bullet-char="•"/></text:list-style>'
    + '<style:style style:name="P9" style:family="paragraph" style:parent-style-name="List_20_Number"/>';
  const styles = `<office:document-styles ${O}><office:styles><style:style style:name="List_20_Number" style:family="paragraph" style:list-style-name="Numbering_20_123"/>`
    + '<text:list-style style:name="Numbering_20_123"><text:list-level-style-number text:level="1" text:start-value="5" style:num-suffix="." style:num-format="I"/></text:list-style></office:styles></office:document-styles>';
  const body = '<office:text><text:sequence-decls><text:sequence-decl text:display-outline-level="0" text:name="Figure"/></text:sequence-decls>'
    + '<text:tracked-changes><text:changed-region text:id="c1"><text:deletion><text:p>Old question removed</text:p></text:deletion></text:changed-region></text:tracked-changes>'
    + '<text:h text:outline-level="1">Unit 5 Homework &amp; Practice</text:h>'
    + '<text:list xml:id="list1" text:style-name="L1">'
    + item('Find the speed when <draw:frame text:anchor-type="as-char"><draw:object xlink:href="./Object 1" xlink:type="simple"/><svg:title>Formula</svg:title></draw:frame>.')
    + item('Find the torque.<office:annotation><dc:creator>Teacher</dc:creator><text:p>check the sign</text:p></office:annotation>',
      `<text:list>${item('when the rod is level')}${item('when it hangs <text:change-start text:change-id="c1"/>down')}</text:list>`)
    + '</text:list>'
    + p('Show your work.<text:note text:note-class="footnote"><text:note-citation>1</text:note-citation><text:note-body><text:p>Use g = 9.8 m/s².</text:p></text:note-body></text:note>', 'Standard')
    + `<text:list text:continue-list="list1" text:style-name="L1">${item('Explain why.')}</text:list>`
    + `<text:list text:continue-numbering="true" text:style-name="L1">${item('Check the units.')}<text:list-item><text:p text:style-name="P2"/></text:list-item>${item('Graph it.')}</text:list>`
    + `<text:list text:style-name="L1"><text:list-item text:start-value="7">${p('Bonus: <draw:frame><draw:object xlink:href="Object 2/"/></draw:frame>')}</text:list-item></text:list>`
    + `<text:list text:style-name="L2">${item('point mass')}<text:list-header>${p('(not counted)')}</text:list-header></text:list>`
    + `<text:list><text:list-item>${p('First style item', 'P9')}</text:list-item></text:list>`
    + '<table:table table:name="Table1"><table:table-column table:number-columns-repeated="2"/><table:table-header-rows><table:table-row>'
    + `<table:table-cell office:value-type="string">${p('Quantity')}</table:table-cell><table:table-cell>${p('Units')}</table:table-cell></table:table-row></table:table-header-rows>`
    + `<table:table-row><table:table-cell>${p('Torque')}</table:table-cell><table:table-cell>${p('N')}${p('m')}</table:table-cell></table:table-row></table:table>`
    + p('<draw:frame draw:name="Box"><draw:text-box>' + p('Box text') + '</draw:text-box></draw:frame>')
    + '<text:p text:style-name="Standard">\n    Name:<text:tab/>Period:<text:line-break/>Due<text:s text:c="2"/>Friday <text:span>at  noon</text:span>\n  </text:p>'
    + '</office:text>';
  const math = (rows, typed) => `<math ${MATH}><semantics>${rows}<annotation encoding="StarMath 5.0">${typed}</annotation></semantics></math>`;
  const manifest = password
    ? '<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0"><manifest:file-entry manifest:full-path="content.xml"><manifest:encryption-data manifest:checksum-type="SHA1"/></manifest:file-entry></manifest:manifest>'
    : '<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0"/>';
  return odf('text', body, auto, {
    'styles.xml': styles,
    'META-INF/manifest.xml': manifest,
    'Object 1/content.xml': math('<mrow><mi>v</mi><mo>=</mo><mfrac><mrow><mi>Δ</mi><mi>x</mi></mrow><mrow><mi>Δ</mi><mi>t</mi></mrow></mfrac></mrow>', 'v = {%DELTA x} over {%DELTA t}'),
    'Object 2/content.xml': math('', 'E = m c^2'),
    'Object 3/content.xml': '<chart:chart xmlns:chart="urn:oasis:names:tc:opendocument:xmlns:chart:1.0"><text:p>Chart title</text:p></chart:chart>',
  });
}

// Two slides: a title, a numbered list, a table and speaker notes (with the notes page's slide number), then a shape
// and a footer box.
export function odp() {
  const auto = '<text:list-style style:name="L1"><text:list-level-style-number text:level="1" style:num-suffix="." style:num-format="1"/></text:list-style>';
  const frame = (cls, inner) => `<draw:frame presentation:class="${cls}"><draw:text-box>${inner}</draw:text-box></draw:frame>`;
  const body = '<office:presentation>'
    + '<draw:page draw:name="page1">' + frame('title', p('Torque'))
    + frame('outline', `<text:list text:style-name="L1">${item('τ = r F sin θ')}${item('in N·m')}</text:list>`)
    + `<draw:frame><table:table><table:table-row><table:table-cell>${p('r')}</table:table-cell><table:table-cell>${p('lever arm')}</table:table-cell></table:table-row></table:table></draw:frame>`
    + '<presentation:notes><draw:page-thumbnail draw:page-number="1" presentation:class="page"/>' + frame('notes', p('The lever arm is perpendicular.'))
    + frame('page-number', p('<text:page-number>&lt;number&gt;</text:page-number>')) + '</presentation:notes></draw:page>'
    + '<draw:page draw:name="page2">' + frame('title', p('Moment of inertia')) + `<draw:custom-shape>${p('I = Σ m r²')}</draw:custom-shape>`
    + frame('footer', p('Physics')) + '<presentation:notes>' + frame('notes', '') + '</presentation:notes></draw:page>'
    + '<presentation:settings/></office:presentation>';
  return odf('presentation', body, auto);
}

// Two sheets: a header, a row whose last value repeats over three columns, a value with no text, a comment, a long
// run of empty rows (a million of them, as LibreOffice writes the rest of a sheet), and a sheet with nothing in it.
export function ods() {
  const cell = (text, attrs = '') => `<table:table-cell office:value-type="string"${attrs}>${p(text, 'P1')}</table:table-cell>`;
  const body = '<office:spreadsheet><table:table table:name="Lab data"><table:table-column table:number-columns-repeated="4"/>'
    + `<table:table-row>${cell('Trial')}${cell('Angle (rad)')}<table:table-cell table:number-columns-repeated="16380"/></table:table-row>`
    + `<table:table-row>${cell('1')}<table:table-cell office:value-type="float" office:value="0.5" table:number-columns-repeated="3"><text:p>0.5</text:p></table:table-cell></table:table-row>`
    + '<table:table-row><table:table-cell office:value-type="float" office:value="2"/><table:table-cell office:value-type="string">'
    + '<office:annotation><text:p>teacher note</text:p></office:annotation><text:p>done</text:p></table:table-cell><table:covered-table-cell/></table:table-row>'
    + '<table:table-row table:number-rows-repeated="1048573"><table:table-cell table:number-columns-repeated="16384"/></table:table-row>'
    + '</table:table><table:table table:name="Empty"><table:table-row><table:table-cell/></table:table-row></table:table>'
    + '<table:named-expressions><table:named-range table:name="x"/></table:named-expressions></office:spreadsheet>';
  return odf('spreadsheet', body);
}

// RTF as Word and LibreOffice write it: fonts, colors and the document's info first; list numbers written out
// (\listtext) before or after the list level; accents, curly quotes in \u form; a link; a table; a picture and a header.
export function rtf() {
  return Buffer.from([
    '{\\rtf1\\ansi\\ansicpg1252\\uc1\\deff0{\\fonttbl{\\f0\\froman Times New Roman;}}{\\colortbl;\\red0\\green0\\blue0;}{\\*\\generator Writer;}{\\info{\\title Old title}}',
    '\\pard\\plain {\\b Unit 5 Homework}\\par',
    '\\pard\\plain \\ls1\\ilvl0 {\\listtext\\pard\\plain\\ltrpar \\f0 1.\\tab}Find the torque.\\par',
    '\\pard\\plain {\\listtext\\pard\\plain  (a)\\tab}\\ilvl1\\ls2 when the rod is level\\par',
    '\\pard\\plain \\ls1\\ilvl1 {\\listtext\\pard\\plain\\ltrpar \\f0 (b)\\tab}when it hangs down\\par',
    '\\pard\\plain Caf\\\'e9 \\u8220\\\'93quoted\\u8221\\\'94 {\\field{\\*\\fldinst HYPERLINK "https://example.com"}{\\fldrslt see the site}}\\par',
    '\\trowd\\cellx1000\\cellx2000 \\intbl Torque\\cell N m\\cell\\row',
    '{\\pict\\pngblip 89504e470d0a}{\\header Page header}Done\\~now\\line next\\tab tab\\par}',
  ].join('\n'), 'latin1');
}
