import DOMPurify from 'dompurify';
import { sanitizeStoredHtml } from '../../shared/html';

const ALLOWED_TAGS = [
  'a', 'b', 'blockquote', 'br', 'code', 'col', 'colgroup', 'div', 'em', 'h1', 'h2', 'h3',
  'h4', 'h5', 'h6', 'hr', 'i', 'img', 'li', 'ol', 'p', 'pre', 's', 'span', 'strike',
  'strong', 'sub', 'sup', 'table', 'tbody', 'td', 'tfoot', 'th', 'thead', 'tr', 'u', 'ul',
];

const ALLOWED_ATTR = [
  'align', 'alt', 'class', 'colspan', 'data-align', 'data-checked', 'data-type', 'height', 'href',
  'rel', 'rowspan', 'scope', 'span', 'start', 'style', 'target', 'title', 'type', 'valign', 'width', 'src',
];

/** Parser-backed render sanitizer. The shared Worker-safe allowlist runs first
 * so stored and rendered content follow the same tag, URL, and CSS policy. */
export function sanitizeHtml(value: unknown): string {
  return DOMPurify.sanitize(sanitizeStoredHtml(value), {
    ALLOWED_TAGS,
    ALLOWED_ATTR,
    ALLOW_DATA_ATTR: false,
    ALLOW_UNKNOWN_PROTOCOLS: false,
    FORBID_TAGS: ['script', 'style', 'iframe', 'object', 'embed', 'svg', 'math', 'template', 'form'],
    FORBID_ATTR: ['srcset'],
  });
}
