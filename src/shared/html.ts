export function escapeHtml(value: unknown): string {
  return String(value ?? '').replace(/[&<>"']/g, (character) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[character] || character);
}

const ALLOWED_TAGS = new Set([
  'a', 'b', 'blockquote', 'br', 'code', 'col', 'colgroup', 'div', 'em', 'h1', 'h2', 'h3',
  'h4', 'h5', 'h6', 'hr', 'i', 'img', 'li', 'ol', 'p', 'pre', 's', 'span', 'strike',
  'strong', 'sub', 'sup', 'table', 'tbody', 'td', 'tfoot', 'th', 'thead', 'tr', 'u', 'ul',
]);

const VOID_TAGS = new Set(['br', 'col', 'hr', 'img']);
const DROP_CONTENT_TAGS = ['script', 'style', 'iframe', 'object', 'embed', 'svg', 'math', 'template', 'form'];
const GLOBAL_ATTRIBUTES = new Set(['class', 'style', 'title']);
const TAG_ATTRIBUTES: Record<string, Set<string>> = {
  a: new Set(['href', 'target', 'rel']),
  col: new Set(['span', 'width']),
  img: new Set(['src', 'alt', 'width', 'height']),
  ol: new Set(['start', 'type']),
  td: new Set(['colspan', 'rowspan', 'align', 'valign', 'width', 'height']),
  th: new Set(['colspan', 'rowspan', 'align', 'valign', 'scope', 'width', 'height']),
  ul: new Set(['type']),
};

const ALLOWED_STYLE_PROPERTIES = new Set([
  'background', 'background-color', 'border', 'border-bottom', 'border-collapse', 'border-color',
  'border-left', 'border-radius', 'border-right', 'border-style', 'border-top', 'border-width',
  'color', 'display', 'font-family', 'font-size', 'font-style', 'font-weight', 'height',
  'letter-spacing', 'line-height', 'margin', 'margin-bottom', 'margin-left', 'margin-right',
  'margin-top', 'max-width', 'min-height', 'min-width', 'padding', 'padding-bottom',
  'padding-left', 'padding-right', 'padding-top', 'text-align', 'text-decoration', 'vertical-align',
  'white-space', 'width',
]);

function escapeHtmlAttribute(value: string): string {
  return value.replace(/[&"<>]/g, (character) => ({
    '&': '&amp;',
    '"': '&quot;',
    '<': '&lt;',
    '>': '&gt;',
  })[character] || character);
}

function decodeUrlForSafety(value: string): string {
  return value
    .replace(/&#(\d+);?/g, (_match, decimal: string) => String.fromCharCode(Number(decimal)))
    .replace(/&#x([\da-f]+);?/gi, (_match, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)))
    .replace(/&colon;?/gi, ':')
    .split('')
    .filter((character) => {
      const code = character.charCodeAt(0);
      return code > 0x20 && (code < 0x7f || code > 0x9f);
    })
    .join('')
    .toLowerCase();
}

function isSafeUrl(value: string, imageSource = false): boolean {
  const normalized = decodeUrlForSafety(value.trim());
  if (!normalized || normalized.startsWith('#') || normalized.startsWith('/') || normalized.startsWith('./') || normalized.startsWith('../')) return true;
  if (/^(https?:|mailto:|tel:)/.test(normalized)) return true;
  if (imageSource && /^data:image\/(?:png|jpe?g|gif|webp);base64,/.test(normalized)) return true;
  return false;
}

export function sanitizeInlineStyle(value: string): string {
  return value.split(';').map((declaration) => {
    const separator = declaration.indexOf(':');
    if (separator <= 0) return '';
    const property = declaration.slice(0, separator).trim().toLowerCase();
    const propertyValue = declaration.slice(separator + 1).trim();
    if (!ALLOWED_STYLE_PROPERTIES.has(property) || !propertyValue || propertyValue.length > 300) return '';
    if (/(?:url\s*\(|expression\s*\(|@import|javascript\s*:|vbscript\s*:|behavior\s*:|-moz-binding)/i.test(propertyValue)) return '';
    return `${property}:${propertyValue}`;
  }).filter(Boolean).join(';');
}

/**
 * Worker-compatible allowlist sanitizer used before rich HTML is persisted.
 * Browser rendering still applies DOMPurify as a second, parser-backed layer.
 */
export function sanitizeStoredHtml(value: unknown): string {
  let html = String(value ?? '');
  html = html.replace(/<!--[\s\S]*?-->/g, '');
  for (const tag of DROP_CONTENT_TAGS) {
    html = html.replace(new RegExp(`<${tag}\\b[^>]*>[\\s\\S]*?<\\/${tag}\\s*>`, 'gi'), '');
    html = html.replace(new RegExp(`<\\/?${tag}\\b[^>]*>`, 'gi'), '');
  }

  return html.replace(/<\s*(\/?)\s*([a-z][\w:-]*)([^>]*)>/gi, (_match, closing: string, rawTag: string, rawAttributes: string) => {
    const tag = rawTag.toLowerCase();
    if (!ALLOWED_TAGS.has(tag)) return '';
    if (closing) return VOID_TAGS.has(tag) ? '' : `</${tag}>`;

    const attributes: string[] = [];
    const attributePattern = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
    let match: RegExpExecArray | null;
    while ((match = attributePattern.exec(rawAttributes)) !== null) {
      const name = match[1].toLowerCase();
      let attributeValue = match[2] ?? match[3] ?? match[4] ?? '';
      const allowedForTag = TAG_ATTRIBUTES[tag]?.has(name) || false;
      const allowedDataAttribute = name === 'data-type' || name === 'data-align' || name === 'data-checked';
      if (!GLOBAL_ATTRIBUTES.has(name) && !allowedForTag && !allowedDataAttribute) continue;
      if (name === 'style') {
        attributeValue = sanitizeInlineStyle(attributeValue);
        if (!attributeValue) continue;
      }
      if (name === 'href' && !isSafeUrl(attributeValue)) continue;
      if (name === 'src' && !isSafeUrl(attributeValue, tag === 'img')) continue;
      if (name === 'target' && attributeValue !== '_blank' && attributeValue !== '_self') continue;
      attributes.push(`${name}="${escapeHtmlAttribute(attributeValue)}"`);
    }
    if (tag === 'a' && attributes.some((attribute) => attribute === 'target="_blank"') && !attributes.some((attribute) => attribute.startsWith('rel='))) {
      attributes.push('rel="noopener noreferrer"');
    }
    return `<${tag}${attributes.length ? ` ${attributes.join(' ')}` : ''}>`;
  });
}

export function sanitizeDocumentContent(value: unknown): string {
  const raw = String(value ?? '');
  const trimmed = raw.trim();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(raw);
      const sanitizeValue = (entry: unknown): unknown => {
        if (typeof entry === 'string') return sanitizeStoredHtml(entry);
        if (Array.isArray(entry)) return entry.map(sanitizeValue);
        if (entry && typeof entry === 'object') {
          return Object.fromEntries(Object.entries(entry as Record<string, unknown>).map(([key, child]) => [key, sanitizeValue(child)]));
        }
        return entry;
      };
      return JSON.stringify(sanitizeValue(parsed));
    } catch {
      // Invalid JSON is treated as ordinary rich HTML/text below.
    }
  }
  return sanitizeStoredHtml(raw);
}
