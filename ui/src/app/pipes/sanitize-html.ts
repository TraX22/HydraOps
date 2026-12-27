import DOMPurify from 'dompurify';

/**
 * Everything the markdown pipe renders goes through here before it reaches
 * [innerHTML]. Markdown lets raw HTML through, and what an agent writes is not
 * trusted input: a model can be steered by a page it read (prompt injection)
 * into emitting script-bearing tags, a fake "paste your API key" form, a
 * full-screen overlay, or an image whose URL carries conversation data out.
 *
 * Policy:
 *  - DOMPurify's defaults (no script, no event handlers, no javascript: URLs…)
 *  - no embedding or form elements, no <style>, no inline style attribute
 *  - links: web and mail only, always target="_blank" rel="noopener noreferrer"
 *  - images: same-origin or data: only; a remote image becomes a plain link, so
 *    rendering a reply never makes a request to a third-party server
 */
const FORBID_TAGS = [
  'style', 'form', 'input', 'button', 'select', 'option', 'textarea', 'label', 'fieldset',
  'iframe', 'frame', 'frameset', 'object', 'embed', 'applet', 'base', 'link', 'meta',
  'audio', 'video', 'source', 'track', 'dialog', 'marquee', 'portal',
];

// Where the app itself serves pictures from. Same origin alone is not enough: an
// <img> pointing at an API route would make the reader's browser call it.
const MEDIA_PATHS = ['/storage/', '/avatars/', '/img/', '/users/', '/api/docs/img/'];

function isLocalImage(src: string): boolean {
  if (/^data:image\/(png|jpe?g|gif|webp);/i.test(src)) return true;
  try {
    const url = new URL(src, location.href);
    return url.origin === location.origin && MEDIA_PATHS.some((p) => url.pathname.startsWith(p));
  } catch {
    return false;
  }
}

/** Same address → same key: no hash, no trailing slash, host without www., lower-case host. */
export function linkKey(href: string): string | null {
  try {
    const u = new URL(href);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    const path = u.pathname.replace(/\/+$/, '');
    return `${u.hostname.toLowerCase().replace(/^www\./, '')}${path}${u.search}`;
  } catch {
    return null;
  }
}

/** What the agent opened or saw in this conversation, and the tooltip for the rest. */
export interface LinkCheck {
  known: ReadonlySet<string>;
  label: string;
}

// Set by sanitizeHtml for the duration of one (synchronous) sanitize call.
let currentCheck: LinkCheck | null = null;
// For the page that prints a document (views/print): the pictures the document names, each
// with the address its print job serves it at. Only that page passes one, and there it is the
// whole list: a picture that is not in it (or inline data) is not loaded, not even from the
// app's own folders, which the browser that prints could read without being the user.
let currentImages: ReadonlyMap<string, string> | null = null;
function givenImage(src: string): string | undefined {
  if (!currentImages) return undefined;
  let plain = src;
  try { plain = decodeURI(src); } catch { /* not an encoded address */ }
  return currentImages.get(src) ?? currentImages.get(plain);
}

let configured = false;
function configure(): void {
  if (configured) return;
  configured = true;
  // Where a link really goes. The hover tooltip always shows the full address, and a
  // link whose visible text names one site while its address points to another
  // ("unity.com" → hacker.example) is marked as deceptive: a model can be fooled into
  // writing one, or a page it read can plant it.
  const DOMAIN_IN_TEXT = /\b((?:[a-z0-9-]+\.)+[a-z]{2,})\b/i;
  const bareHost = (h: string) => h.toLowerCase().replace(/^www\./, '');
  const sameSite = (a: string, b: string) => a === b || a.endsWith('.' + b) || b.endsWith('.' + a);
  function showDestination(el: Element, href: string): void {
    if (/^mailto:/i.test(href)) {
      el.setAttribute('title', href.slice(7));
      return;
    }
    let host = '';
    try { host = bareHost(new URL(href).hostname); } catch { return; }
    const shown = href.length > 300 ? href.slice(0, 300) + '…' : href;
    const named = (el.textContent ?? '').match(DOMAIN_IN_TEXT)?.[1];
    if (named && !sameSite(bareHost(named), host)) {
      el.classList.add('link-mismatch');
      el.setAttribute('title', `⚠ ${bareHost(named)} → ${host}\n${shown}`);
      return;
    }
    const authorTitle = el.getAttribute('title');
    const key = linkKey(href);
    if (currentCheck && key && !currentCheck.known.has(key)) {
      // The agent never opened this address nor saw it in a tool result: it may be real,
      // but it came from the model's memory (or was built from a pattern), not from a check.
      el.classList.add('link-unverified');
      el.setAttribute('title', `${currentCheck.label}\n${shown}`);
      return;
    }
    el.setAttribute('title', authorTitle ? `${authorTitle}\n${shown}` : shown);
  }

  DOMPurify.addHook('afterSanitizeAttributes', (node) => {
    const el = node as Element;
    if (el.tagName === 'A') {
      const href = el.getAttribute('href') ?? '';
      if (/^(https?:|mailto:)/i.test(href)) {
        el.setAttribute('target', '_blank');
        el.setAttribute('rel', 'noopener noreferrer');
        showDestination(el, href);
      } else if (!href.startsWith('#') && !/^(\.{1,2}\/)?[\w./-]+\.md(#[\w-]*)?$/i.test(href)) {
        // In-page anchors and the manual's own page links (./05-agents.md, handled by
        // the Docs view) stay; any other scheme or app-relative path loses its href,
        // so a reply cannot send the window to an arbitrary route of the app.
        el.removeAttribute('href');
      }
    } else if (el.tagName === 'IMG') {
      const src = el.getAttribute('src') ?? '';
      const given = givenImage(src);
      if (given) {
        el.setAttribute('src', given);
      } else if (currentImages ? !/^data:image\/(png|jpe?g|gif|webp);/i.test(src) : !isLocalImage(src)) {
        // Keep what the author meant (there is an image at this address) without fetching it.
        const link = el.ownerDocument.createElement('a');
        const label = el.getAttribute('alt') || src;
        link.textContent = `🖼 ${label}`;
        if (/^https?:/i.test(src)) {
          link.setAttribute('href', src);
          link.setAttribute('target', '_blank');
          link.setAttribute('rel', 'noopener noreferrer');
        }
        el.replaceWith(link);
      }
    }
  });
}

/**
 * The copy button of code blocks is markup the pipe itself generates, so it is the
 * one <button> allowed back — by exact class, with nothing but its icon inside.
 */
const COPY_BUTTON_CLASS = 'code-copy';

export function sanitizeHtml(html: string, check?: LinkCheck | null, images?: ReadonlyMap<string, string> | null): string {
  configure();
  currentCheck = check ?? null;
  currentImages = images ?? null;
  let clean: DocumentFragment;
  try {
  clean = DOMPurify.sanitize(html, {
    FORBID_TAGS: FORBID_TAGS.filter((t) => t !== 'button'),
    FORBID_ATTR: ['style', 'srcset', 'ping', 'formaction', 'action', 'background', 'poster'],
    ADD_ATTR: ['target'],
    ALLOW_DATA_ATTR: false,
    RETURN_DOM_FRAGMENT: true,
  }) as unknown as DocumentFragment;
  } finally {
    currentCheck = null;
    currentImages = null;
  }

  clean.querySelectorAll('button').forEach((b) => {
    const ours = b.className === COPY_BUTTON_CLASS && b.closest('.code-block') && !b.querySelector(':not(svg):not(svg *)');
    if (!ours) b.replaceWith(...Array.from(b.childNodes));
  });

  const holder = document.createElement('div');
  holder.appendChild(clean);
  return holder.innerHTML;
}
