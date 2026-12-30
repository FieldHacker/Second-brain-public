// Image validation (magic bytes + 1 MB limit) and SVG sanitization for attach_image and note rendering.

export const MAX_IMAGE_BYTES = 1024 * 1024;

export const IMAGE_MIME = {
  png: 'image/png',
  jpg: 'image/jpeg',
  webp: 'image/webp',
  svg: 'image/svg+xml',
};

const SVG_ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", '#39': "'" };

function decodeEntities(s) {
  return String(s || '').replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (m, k) => {
    const low = k.toLowerCase();
    if (SVG_ENTITIES[low]) return SVG_ENTITIES[low];
    if (low.startsWith('#x')) {
      const n = Number.parseInt(low.slice(2), 16);
      return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '';
    }
    if (low.startsWith('#')) {
      const n = Number.parseInt(low.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '';
    }
    return m;
  });
}

function escapeAttr(s) {
  return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

function escapeText(s) {
  return String(s).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);
}

/**
 * Detect image format from magic bytes (never by filename extension).
 * Returns 'png' | 'jpg' | 'webp' | 'svg' | null.
 */
export function detectImageType(bytes) {
  if (!bytes || !bytes.length) return null;
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return 'png';
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'jpg';
  if (bytes.length >= 12 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return 'webp';
  if (!bytes.includes(0)) {
    const text = bytes.toString('utf8')
      .replace(/^\uFEFF/, '')
      .replace(/<\?[\s\S]*?\?>/g, '')
      .replace(/<!DOCTYPE[\s\S]*?>/gi, '')
      .replace(/<!--[\s\S]*?-->/g, '')
      .trim();
    if (/^<svg(?:\s|>|\/)/i.test(text) && (/<\/svg\s*>/i.test(text) || /^<svg\b[^>]*\/>/i.test(text))) {
      return 'svg';
    }
  }
  return null;
}

const STRIP_SVG_TAGS = new Set([
  'script', 'foreignobject', 'iframe', 'object', 'embed', 'applet', 'base', 'meta', 'link', 'form',
]);

const HREF_ATTRS = new Set(['href', 'xlink:href']);
const BLOCKED_ATTRS = new Set(['src', 'action', 'formaction', 'poster', 'data', 'srcdoc']);
const FRAGMENT_RE = /^#[A-Za-z_][\w.:-]*$/;

function sanitizeCss(css) {
  return String(css || '')
    .replace(/@import\b[^;]*(?:;|$)/gi, '')
    .replace(/expression\s*\([^)]*\)/gi, '')
    .replace(/(?:javascript|vbscript|data)\s*:/gi, 'blocked:')
    .replace(/url\s*\(\s*(['"]?)([^)'"]*)\1\s*\)/gi, (_m, _q, inner) => {
      const target = decodeEntities(inner).trim();
      return FRAGMENT_RE.test(target) ? `url(${target})` : 'none';
    });
}

function sanitizeSvgAttr(name, rawVal) {
  const lower = name.toLowerCase();
  const local = lower.includes(':') ? lower.split(':').pop() : lower;
  if (local.startsWith('on')) return null;
  if (BLOCKED_ATTRS.has(lower) || BLOCKED_ATTRS.has(local)) return null;

  const decoded = decodeEntities(rawVal).replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  if (HREF_ATTRS.has(lower) || local === 'href') {
    return FRAGMENT_RE.test(decoded) ? decoded : null;
  }
  if (/(?:javascript|vbscript|data)\s*:|expression\s*\(/i.test(decoded)) return null;
  if (lower === 'style') {
    const cleaned = sanitizeCss(decoded).trim();
    return cleaned || null;
  }
  if (/url\s*\(/i.test(decoded)) {
    const replaced = decoded.replace(/url\s*\(\s*(['"]?)([^)'"]*)\1\s*\)/gi, (_m, _q, inner) => {
      const target = decodeEntities(inner).trim();
      return FRAGMENT_RE.test(target) ? `url(${target})` : '';
    }).trim();
    return replaced || null;
  }
  return decoded;
}

/**
 * Sanitize an SVG string: strip <script>, <foreignObject>, other active HTML/embed tags,
 * all on* event attributes, external href/xlink:href (keeping only plain #fragment refs),
 * and dangerous CSS/URI schemes. Returns '' if not a valid SVG.
 */
export function sanitizeAttachedSvg(raw) {
  const src = String(raw || '').replace(/^\uFEFF/, '').trim();
  if (!src) return '';
  const cleaned = src
    .replace(/<\?[\s\S]*?\?>/g, '')
    .replace(/<!DOCTYPE[\s\S]*?>/gi, '')
    .replace(/<!ENTITY[\s\S]*?>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '');
  const start = cleaned.search(/<svg(?:\s|>|\/)/i);
  if (start < 0) return '';

  let i = start;
  const len = cleaned.length;
  const stack = [];
  let root = null;
  let skipDepth = 0;

  while (i < len) {
    const lt = cleaned.indexOf('<', i);
    if (lt < 0) break;
    if (lt > i && stack.length && !skipDepth) {
      const rawText = cleaned.slice(i, lt);
      const top = stack.at(-1);
      if (top.tag.toLowerCase() === 'style') {
        top.children.push({ raw: sanitizeCss(rawText) });
      } else {
        const txt = decodeEntities(rawText);
        if (txt) top.children.push(txt);
      }
    }
    i = lt + 1;
    if (i >= len) break;
    if (cleaned[i] === '!' || cleaned[i] === '?') {
      const end = cleaned.indexOf('>', i);
      if (end < 0) return '';
      i = end + 1;
      continue;
    }

    const closing = cleaned[i] === '/';
    if (closing) i++;
    const nameMatch = /^([A-Za-z][\w:-]*)/.exec(cleaned.slice(i));
    if (!nameMatch) return '';
    const tag = nameMatch[1];
    const tagLower = tag.split(':').pop().toLowerCase();
    i += nameMatch[0].length;

    const attrs = {};
    let selfClosing = false;
    while (i < len) {
      while (i < len && /\s/.test(cleaned[i])) i++;
      if (cleaned[i] === '/' && cleaned[i + 1] === '>') {
        selfClosing = true;
        i += 2;
        break;
      }
      if (cleaned[i] === '>') {
        i++;
        break;
      }
      const attrMatch = /^([A-Za-z_:][\w:.-]*)/.exec(cleaned.slice(i));
      if (!attrMatch) return '';
      const attrName = attrMatch[1];
      i += attrMatch[0].length;
      while (i < len && /\s/.test(cleaned[i])) i++;
      let val = '';
      if (cleaned[i] === '=') {
        i++;
        while (i < len && /\s/.test(cleaned[i])) i++;
        const q = cleaned[i];
        if (q === '"' || q === "'") {
          const endQ = cleaned.indexOf(q, i + 1);
          if (endQ < 0) return '';
          val = cleaned.slice(i + 1, endQ);
          i = endQ + 1;
        } else {
          const endU = cleaned.slice(i).search(/[\s/>]/);
          if (endU < 0) return '';
          val = cleaned.slice(i, i + endU);
          i += endU;
        }
      }
      if (!closing && !skipDepth) {
        const safe = sanitizeSvgAttr(attrName, val);
        if (safe !== null) attrs[attrName] = safe;
      }
    }

    if (closing) {
      if (skipDepth > 0) {
        skipDepth--;
        continue;
      }
      if (STRIP_SVG_TAGS.has(tagLower)) continue;
      if (stack.length && stack.at(-1).tag.toLowerCase() === tag.toLowerCase()) {
        stack.pop();
        if (!stack.length) break;
      }
      continue;
    }

    if (skipDepth > 0) {
      if (!selfClosing) skipDepth++;
      continue;
    }
    if (STRIP_SVG_TAGS.has(tagLower)) {
      if (!selfClosing) skipDepth = 1;
      continue;
    }
    if (!root && tagLower !== 'svg') return '';

    const node = { tag, attrs, children: [] };
    if (!root) root = node;
    else stack.at(-1).children.push(node);
    if (!selfClosing) stack.push(node);
    else if (node === root) break;
  }

  if (!root) return '';
  if (!root.attrs.xmlns) root.attrs.xmlns = 'http://www.w3.org/2000/svg';

  const serialize = node => {
    if (typeof node === 'string') return escapeText(node);
    if (node.raw !== undefined) return node.raw;
    const attrStr = Object.entries(node.attrs).map(([k, v]) => ` ${k}="${escapeAttr(v)}"`).join('');
    if (!node.children.length) return `<${node.tag}${attrStr}/>`;
    return `<${node.tag}${attrStr}>${node.children.map(serialize).join('')}</${node.tag}>`;
  };
  return serialize(root);
}
