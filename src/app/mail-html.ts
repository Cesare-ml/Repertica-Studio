import type { MailInlineImage } from './models';

const HTML_NAMESPACE = 'http://www.w3.org/1999/xhtml';
const visibleTags = new Set((
  'a abbr address article b bdi bdo blockquote br caption center cite code col colgroup dd del details div dl dt em figcaption ' +
  'figure font footer h1 h2 h3 h4 h5 h6 header hr i img ins kbd li main mark ol p pre q rp rt ruby s samp section small ' +
  'span strike strong style sub summary sup table tbody td tfoot th thead tr tt u ul var wbr'
).split(' '));
const inertSubtrees = new Set('base embed iframe link math meta noscript object script svg template title'.split(' '));
const presentationAttributes = new Set((
  'alt align bgcolor border cellpadding cellspacing class color colspan dir face height id lang rowspan scope size start ' +
  'style title valign width'
).split(' '));
const imageUrl = /^data:image\/(?:png|jpeg|gif|webp);base64,[a-z0-9+/]+={0,2}$/i;

const previewPolicy = "default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'";

function webUrl(value: string): string | null {
  if (value.length > 4096 || /[\u0000-\u001f\u007f]/.test(value)) return null;
  try {
    const url = new URL(value);
    return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

function cidKey(value: string): string | null {
  try {
    return decodeURIComponent(value.trim()).replace(/^<|>$/g, '').toLowerCase();
  } catch {
    return null;
  }
}

/** Build the document for a script-disabled sandbox. The staging template itself never enters the live DOM. */
export function mailHtmlDocument(html: string, inlineImages: readonly MailInlineImage[]): string {
  const images = new Map<string, string>();
  for (const image of inlineImages) {
    if (imageUrl.test(image.data_uri) && !images.has(image.content_id)) images.set(image.content_id, image.data_uri);
  }
  const template = document.createElement('template');
  template.innerHTML = html;
  for (const element of Array.from(template.content.querySelectorAll('*'))) {
    if (!template.content.contains(element)) continue;
    const tag = element.localName;
    if (element.namespaceURI !== HTML_NAMESPACE || inertSubtrees.has(tag)) {
      element.remove();
      continue;
    }
    if (!visibleTags.has(tag)) {
      const children = document.createDocumentFragment();
      while (element.firstChild) children.appendChild(element.firstChild);
      element.replaceWith(children);
      continue;
    }
    const href = tag === 'a' ? element.getAttribute('href') : null;
    const src = tag === 'img' ? element.getAttribute('src') : null;
    for (const attribute of Array.from(element.attributes)) {
      if (attribute.namespaceURI || !presentationAttributes.has(attribute.localName)) {
        element.removeAttributeNode(attribute);
      }
    }
    if (href) {
      const url = webUrl(href);
      if (url) {
        // The parent handles deliberate clicks. The markup alone cannot navigate to the sender's URL.
        element.setAttribute('href', 'about:srcdoc#');
        element.setAttribute('data-mail-link', url);
        element.setAttribute('title', url);
      }
    }
    if (src) {
      const key = src.toLowerCase().startsWith('cid:') ? cidKey(src.slice(4)) : null;
      const safe = key ? images.get(key) : imageUrl.test(src) ? src : null;
      if (safe) element.setAttribute('src', safe);
    }
  }
  return `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${previewPolicy}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
  body { margin: 0; padding: 14px; font: 14px/1.5 system-ui, sans-serif; color: #23332c; overflow-wrap: anywhere; }
  img { max-width: 100%; }
</style></head><body>${template.innerHTML}</body></html>`;
}
