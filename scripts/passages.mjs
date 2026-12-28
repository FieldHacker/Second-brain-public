// Passages: a note's opening and each of its sections, as plain text. The page searches them, and the
// builder can save them (--index) for an assistant to search. The page splits notes the same way.

// The builder's HTML as plain text (tags out, the entities Markdown escapes decoded).
const ENTITY = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
export const htmlText = html => html.replace(/<[^>]*>/g, ' ')
  .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => e[0] === '#'
    ? (() => { const c = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); return c > 0 && c < 0x110000 ? String.fromCodePoint(c) : m; })()
    : ENTITY[e.toLowerCase()] ?? m)
  .replace(/\s+/g, ' ').trim();

// A note's passages: its opening (section -1, only if it has text) and each h2/h3 section, split at the
// section ids the builder gives headings. The page splits the same way.
// Lines that only point at other notes ("Related: …", "Branched from …", "In the Claude project …") say nothing
// about the passage itself.
export const NAV_LINE = /<p><em>(?:Related|Branched from|In the Claude project)\b[\s\S]*?<\/em><\/p>/g;
export function passagesOf(html) {
  const out = [];
  const parts = String(html || '').replace(NAV_LINE, '').split(/(?=<h[23] id="section-\d+">)/);
  for (const part of parts) {
    const m = part.match(/^<h[23] id="section-(\d+)">([\s\S]*?)<\/h[23]>/);
    const head = m ? htmlText(m[2]) : '';
    const body = htmlText(m ? part.slice(m[0].length) : part);
    if (!m && !body) continue;
    out.push({ section: m ? Number(m[1]) : -1, head, body });
  }
  return out;
}
