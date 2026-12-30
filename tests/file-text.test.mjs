import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileText, unzip, parts, htmlToText, pdfLines, kindOf, rtfText, mathText } from '../scripts/file-text.mjs';
import { zip, docx, pptx, xlsx, pdf, odt, odp, ods, rtf } from './file-fixtures.mjs';

const dir = mkdtempSync(join(tmpdir(), 'sb-text-'));
const file = (name, data) => { const p = join(dir, name); writeFileSync(p, data); return p; };

test('Word: list numbers are written back in, tables become rows, text boxes count once', async () => {
  const t = await fileText(file('hw.docx', docx()));
  assert.equal(t.kind, 'docx');
  assert.deepEqual(t.pages.map(p => p.label), ['Text']);
  assert.equal(t.text, [
    'Unit 5 Homework & Practice',
    '1. Find the angular momentum.',
    '2. Find the torque.',
    '  (a) when the rod is level',
    '  (b) when it hangs down',
    '3. Explain why.',
    'V. First style item',
    'Quantity | Units',
    'Torque | N m',
    'Box text',
    '',
    'Name:\tPeriod:',
    'Due Friday',
  ].join('\n'));
  assert.equal(t.note, undefined);
});

test('PowerPoint: slides in the order shown, with their speaker notes and without the slide number', async () => {
  const t = await fileText(file('rotation.pptx', pptx()));
  assert.deepEqual(t.pages, [
    { label: 'Slide 1', text: 'Torque\nτ = r × F\nin N·m\n\nSpeaker notes:\nThe lever arm is perpendicular.' },
    { label: 'Slide 2', text: 'Moment of inertia\nI = Σ m r²' },
  ]);
  assert.equal(t.total, 2);
});

test('Excel: each sheet by name, rows as cells with bars between', async () => {
  const t = await fileText(file('lab.xlsx', xlsx()));
  assert.deepEqual(t.pages, [{ label: 'Sheet: Lab data', text: 'Trial | Angle (rad)\n1 | 0.5\ndone | TRUE' }]);
});

test('OpenDocument text: list numbers counted as LibreOffice does, formulas, tables; comments and deleted text left out', async () => {
  const t = await fileText(file('HW Unit 5.odt', odt()));
  assert.equal(t.kind, 'odt');
  assert.deepEqual(t.pages.map(p => p.label), ['Text']);
  assert.equal(t.text, [
    'Unit 5 Homework & Practice',
    '1. Find the speed when v = Δx/Δt.',
    '2. Find the torque.',
    '  (a) when the rod is level',
    '  (b) when it hangs down',
    'Use g = 9.8 m/s².',
    'Show your work.',
    '3. Explain why.',
    '4. Check the units.',
    '',
    '6. Graph it.',
    '7. Bonus: E = m c^2',
    '- point mass',
    '(not counted)',
    'V. First style item',
    'Quantity | Units',
    'Torque | N m',
    'Box text',
    '',
    'Name:\tPeriod:',
    'Due  Friday at noon',
  ].join('\n'));
  assert.equal(t.note, undefined);
  const locked = await fileText(file('locked.odt', odt({ password: true })));
  assert.deepEqual([locked.pages, locked.note], [[], 'the file has a password']);
  assert.equal(mathText('<math><msqrt><mn>2</mn><mi>g</mi><mi>h</mi></msqrt><mo>+</mo><msup><mi>x</mi><mn>2</mn></msup><mo>=</mo>'
    + '<mfrac><mrow><mi>a</mi><mo>+</mo><mi>b</mi></mrow><mn>2</mn></mfrac></math>'), '√(2gh) + x^2 = (a + b)/2');
});

test('OpenDocument slides and spreadsheets: a section per slide with its speaker notes, and one per sheet', async () => {
  const s = await fileText(file('rotation.odp', odp()));
  assert.deepEqual(s.pages, [
    { label: 'Slide 1', text: 'Torque\n1. τ = r F sin θ\n2. in N·m\nr | lever arm\n\nSpeaker notes:\nThe lever arm is perpendicular.' },
    { label: 'Slide 2', text: 'Moment of inertia\nI = Σ m r²' },
  ]);
  const x = await fileText(file('lab.ods', ods()));
  assert.deepEqual(x.pages, [{ label: 'Sheet: Lab data', text: 'Trial | Angle (rad)\n1 | 0.5 | 0.5 | 0.5\n2 | done' }, { label: 'Sheet: Empty', text: '' }]);
  assert.equal(x.total, 2);
});

test('RTF: text, list numbers, accents and curly quotes, table cells; fonts, pictures, headers and link codes left out', async () => {
  const t = await fileText(file('guided notes.rtf', rtf()));
  assert.equal(t.kind, 'rtf');
  assert.equal(t.text, 'Unit 5 Homework\n1. Find the torque.\n  (a) when the rod is level\n  (b) when it hangs down\nCafé “quoted” see the site\nTorque | N m\nDone now\nnext\ttab');
  assert.equal(rtfText('just text, not RTF'), 'just text, not RTF');
});

test('PDF: a section per page, each line as printed; a page with no text says so', async () => {
  const t = await fileText(file('hw.pdf', pdf([['Physics: Unit 5 Homework', '1. A wheel spins (fast).'], ['5. A uniform rod pivots.', '6. Explain why.']])));
  assert.equal(t.kind, 'pdf');
  assert.deepEqual(t.pages, [
    { label: 'Page 1', text: 'Physics: Unit 5 Homework\n1. A wheel spins (fast).' },
    { label: 'Page 2', text: '5. A uniform rod pivots.\n6. Explain why.' },
  ]);
  const scan = await fileText(file('scan.pdf', pdf([[]])));
  assert.equal(scan.text, '');
  assert.match(scan.note, /no text in it/);
  // runs on one line join with a space where there's a gap, superscripts stay on their line, hasEOL ends a line
  assert.deepEqual(pdfLines([
    { str: 'F', transform: [12, 0, 0, 12, 72, 700], width: 7 }, { str: '=', transform: [12, 0, 0, 12, 84, 700], width: 7 },
    { str: 'ma', transform: [12, 0, 0, 12, 96, 700], width: 14 }, { str: '2', transform: [7, 0, 0, 7, 110, 704], width: 4, hasEOL: true },
    { str: 'next', transform: [12, 0, 0, 12, 72, 680], width: 20 },
  ]), ['F = ma2', 'next']);
});

test('plain text, web pages and old Office files', async () => {
  assert.equal((await fileText(file('readme.txt', '﻿Line one\r\nLine two'))).text, 'Line one\nLine two');
  assert.equal(htmlToText('<html><head><title>x</title></head><body><h1>Lab</h1><p>Step&nbsp;1 &amp; 2</p><script>bad()</script><table><tr><td>a</td><td>b</td></tr></table></body></html>'), 'Lab\nStep 1 & 2\na | b');
  const old = await fileText(file('grades.xls', 'binary'));
  assert.equal(old.kind, 'old');
  assert.match(old.note, /old \.xls files can't be read/);
  assert.equal(kindOf('photo.png'), null);
  assert.match((await fileText(file('broken.docx', 'not a zip'))).note, /couldn't be read/);
});

test('long text comes in parts cut at paragraph ends, and a zip only unpacks what is asked for', () => {
  const text = Array.from({ length: 30 }, (_, i) => `Paragraph ${i} ${'word '.repeat(40).trim()}`).join('\n\n');
  const p = parts(text, 1000);
  assert.ok(p.length > 5 && p.every(x => x.length <= 1000));
  assert.equal(p.join('\n\n'), text.trim());
  const z = unzip(zip({ 'a.xml': '<a/>', 'b/c.xml': '<c/>' }), n => n.startsWith('b/'));
  assert.deepEqual([...z], [['b/c.xml', '<c/>']]);
});
