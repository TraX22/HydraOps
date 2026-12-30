import { AfterViewInit, Component, ElementRef, ViewEncapsulation, inject } from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import { renderMarkdown } from '../../pipes/markdown.pipe';
import { watchMermaid } from '../../pipes/mermaid-render';

/**
 * The page a windowless browser prints a document from (see apps/api/src/print-pdf.ts).
 *
 * It draws one print job, read by its ticket, with the chat's own rendering: Markdown,
 * tables, highlighted code and Mermaid diagrams. Then it reports on `window.__hydraPrint`,
 * which is what the API waits for before asking the browser for the PDF.
 *
 * Emojis are drawn once each to a small picture and placed as pictures. A browser saves a
 * colour emoji in a PDF as a font of drawings that some readers cannot import; a picture
 * reads the same everywhere.
 */
interface PrintJobDoc {
  markdown: string; title: string; subtitle?: string; cover: boolean; coverAlways?: boolean; toc: boolean; tocTitle?: string; breakBefore?: string[]; landscape: boolean;
  images: { ref: string; n: number }[];
}
interface PrintReport {
  ready: boolean; error?: string;
  diagrams: number; diagramsFailed: number; images: number; imagesFailed: number; emojis: number; colourEmojis: boolean;
  /** Entries of the index (0: none was made) and page breaks the document asked for. */
  tocEntries: number; breaks: number;
  /** Of the headings the job asked to start a page at, how many the document has. */
  breakHeads: number;
  /** The document's # and ## headings, as written: what a page break or the index can name. */
  headings: string[];
  /** True when the text fits one page and the cover was put at its top, with no page of its own (nor one for the index). */
  folded: boolean;
}

const EMOJI = /\p{Extended_Pictographic}|\p{Regional_Indicator}/u;
const EMOJI_FONT = '"Segoe UI Emoji","Noto Color Emoji","Apple Color Emoji"';
const EMOJI_PX = 128;
const DIAGRAM_WAIT_MS = 30_000;

/** One emoji as a PNG, or null when this machine draws it without colour (a plain glyph, a box). */
function drawEmoji(emoji: string, cache: Map<string, string | null>): string | null {
  const known = cache.get(emoji);
  if (known !== undefined) return known;
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  let url: string | null = null;
  if (ctx) {
    const font = `${EMOJI_PX}px ${EMOJI_FONT}`;
    ctx.font = font;
    canvas.width = Math.ceil(ctx.measureText(emoji).width) || EMOJI_PX;
    canvas.height = Math.ceil(EMOJI_PX * 1.25);
    ctx.font = font;
    ctx.textBaseline = 'middle';
    ctx.fillText(emoji, 0, canvas.height / 2);
    const px = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    for (let i = 0; i < px.length; i += 16) {
      if (px[i + 3] > 40 && (Math.abs(px[i] - px[i + 1]) > 24 || Math.abs(px[i + 1] - px[i + 2]) > 24)) { url = canvas.toDataURL('image/png'); break; }
    }
  }
  cache.set(emoji, url);
  return url;
}

/** Replaces every colour emoji in the text under `root` with its picture. Returns how many. */
function emojisToPictures(root: HTMLElement): number {
  const cache = new Map<string, string | null>();
  const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const texts: Text[] = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const t = n as Text;
    // SVG text cannot hold a picture; a diagram's labels are HTML and are covered.
    if (EMOJI.test(t.data) && !t.parentElement?.closest('script, style, svg text, pre.mermaid-src')) texts.push(t);
  }
  let drawn = 0;
  for (const t of texts) {
    const parts = document.createDocumentFragment();
    let run = '';
    let changed = false;
    for (const { segment } of segmenter.segment(t.data)) {
      const url = EMOJI.test(segment) ? drawEmoji(segment, cache) : null;
      if (!url) { run += segment; continue; }
      if (run) { parts.append(run); run = ''; }
      const img = document.createElement('img');
      img.className = 'emoji';
      img.alt = segment;
      img.src = url;
      parts.append(img);
      drawn++;
      changed = true;
    }
    if (!changed) continue;
    if (run) parts.append(run);
    t.replaceWith(parts);
  }
  return drawn;
}

/** Whether a text's first heading says the cover's title again. */
export function repeatsTitle(heading: string, title: string, onlyOne: boolean): boolean {
  const words = (x: string) => x.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const a = words(heading), b = words(title);
  if (!a.length || !b.length) return false;
  if (a.join(' ') === b.join(' ')) return true;
  if (!onlyOne) return false;
  const [small, big] = a.length <= b.length ? [a, new Set(b)] : [b, new Set(a)];
  return small.length >= 2 && small.every((w) => big.has(w));
}

@Component({
  selector: 'app-print',
  standalone: true,
  template: '',
  styleUrl: './print.component.css',
  encapsulation: ViewEncapsulation.None,
})
export class PrintComponent implements AfterViewInit {
  private host = inject<ElementRef<HTMLElement>>(ElementRef);
  private route = inject(ActivatedRoute);

  ngAfterViewInit(): void {
    const report = (r: Partial<PrintReport>) => {
      (window as unknown as { __hydraPrint: PrintReport }).__hydraPrint = {
        ready: false, diagrams: 0, diagramsFailed: 0, images: 0, imagesFailed: 0, emojis: 0, colourEmojis: true, tocEntries: 0, breaks: 0, breakHeads: 0, headings: [], folded: false, ...r,
      };
    };
    this.draw().then((r) => report({ ...r, ready: true }), (e) => report({ error: String(e?.message ?? e) }));
  }

  private async draw(): Promise<Partial<PrintReport>> {
    const ticket = this.route.snapshot.paramMap.get('ticket') ?? '';
    if (!/^[0-9a-f]{64}$/.test(ticket)) throw new Error('no print job');
    const base = `/api/print/job/${ticket}`;
    const res = await fetch(base, { cache: 'no-store' });
    if (!res.ok) throw new Error('no print job');
    const job = (await res.json()) as PrintJobDoc;

    // A document is printed on white, whatever theme the app was last used in.
    document.documentElement.setAttribute('data-theme', 'light');
    document.body.classList.add('print-page');
    document.title = job.title || 'Document';
    const page = document.createElement('style');
    page.textContent =
      `@page { size: A4${job.landscape ? ' landscape' : ''}; margin: 20mm 18mm 22mm 18mm; ` +
      `@bottom-center { content: counter(page) " / " counter(pages); font: 8pt sans-serif; color: #777; } }` +
      (job.cover ? ` @page :first { @bottom-center { content: none; } }` : '');
    document.head.append(page);

    const root = this.host.nativeElement;
    root.classList.add('print-doc');
    let coverEl: HTMLElement | null = null;
    let tocEl: HTMLElement | null = null;
    if (job.cover) {
      const cover = document.createElement('section');
      coverEl = cover;
      cover.className = 'print-cover';
      const h = document.createElement('div');
      h.className = 'print-cover-title';
      h.textContent = job.title;
      cover.append(h);
      if (job.subtitle) {
        const s = document.createElement('div');
        s.className = 'print-cover-sub';
        s.textContent = job.subtitle;
        cover.append(s);
      }
      root.append(cover);
    }
    const body = document.createElement('article');
    body.className = 'print-body';
    const images = new Map(job.images.map((i) => [i.ref, `${base}/img/${i.n}`] as const));
    body.innerHTML = renderMarkdown(job.markdown, null, images);
    // The cover already says the title: a first heading that repeats it would print it again
    // on the next page, and once more in the index, with every section hanging from it. It
    // repeats the title when it says it word for word, or when it is the text's only heading
    // of its level and one of the two holds every word of the other ("Meshy vs Tripo" on the
    // cover, "Meshy AI vs Tripo AI" in the text).
    const first = body.firstElementChild;
    const same = (x: string) => x.replace(/\s+/g, ' ').trim().toLowerCase();
    if (job.cover && first?.tagName === 'H1' && repeatsTitle(first.textContent ?? '', job.title, body.querySelectorAll('h1').length === 1)) first.remove();
    // A line that says only \newpage (or \pagebreak) starts a new page. Markdown has no word
    // for it and the document's own HTML is cleaned of styles, so this is the one way; a code
    // block is not a paragraph and keeps its text.
    let breaks = 0;
    for (const p of [...body.querySelectorAll('p')]) {
      if (!/^\\(newpage|pagebreak)$/.test((p.textContent ?? '').trim()) || p.children.length) continue;
      const br = document.createElement('div');
      br.className = 'print-break';
      p.replaceWith(br);
      breaks++;
    }
    // And the headings the job names start a page each: the same, for a document that is
    // printed again from its file and cannot be written to.
    let breakHeads = 0;
    const wanted = new Set((job.breakBefore ?? []).map(same).filter(Boolean));
    if (wanted.size) for (const h of [...body.querySelectorAll<HTMLElement>('h1, h2, h3')]) {
      if (!wanted.has(same(h.textContent ?? ''))) continue;
      wanted.delete(same(h.textContent ?? ''));
      breakHeads++;
      if (!h.previousElementSibling || h.previousElementSibling.className === 'print-break') continue;
      const br = document.createElement('div');
      br.className = 'print-break';
      h.before(br);
    }
    // The chat's copy button has no use on paper.
    body.querySelectorAll('.code-copy').forEach((b) => b.remove());

    const headings = [...body.querySelectorAll<HTMLElement>('h1, h2')].slice(0, 40).map((h) => (h.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 120)).filter(Boolean);
    let tocEntries = 0;
    if (job.toc) {
      const heads = [...body.querySelectorAll<HTMLElement>('h1, h2')];
      if (heads.length) {
        tocEntries = heads.length;
        // A page of its own, under its own heading: glued to the text it reads as part of it.
        const toc = document.createElement('nav');
        toc.className = 'print-toc';
        const name = document.createElement('div');
        name.className = 'print-toc-title';
        name.textContent = job.tocTitle?.trim() || 'Contents';
        toc.append(name);
        const list = document.createElement('ol');
        heads.forEach((h, i) => {
          h.id = `sec-${i + 1}`;
          const li = document.createElement('li');
          li.className = h.tagName === 'H2' ? 'sub' : '';
          const a = document.createElement('a');
          a.href = `#${h.id}`;
          a.textContent = h.textContent ?? '';
          li.append(a);
          list.append(li);
        });
        toc.append(list);
        root.append(toc);
        tocEl = toc;
      }
    }
    root.append(body);

    // Diagrams measure their labels with the page's font: it must be there first.
    await document.fonts.ready;
    const stop = watchMermaid(body);
    const pending = () => body.querySelector(".mermaid-block:not([data-state='done']):not([data-state='error'])");
    for (const until = Date.now() + DIAGRAM_WAIT_MS; pending() && Date.now() < until;) await new Promise((r) => setTimeout(r, 60));
    stop();
    const diagrams = body.querySelectorAll('.mermaid-block').length;
    const diagramsFailed = diagrams - body.querySelectorAll(".mermaid-block[data-state='done']").length;

    const colourEmojis = drawEmoji('\u{1F600}', new Map()) !== null;
    const emojis = emojisToPictures(root);

    const pictures = [...body.querySelectorAll<HTMLImageElement>('img:not(.emoji)')];
    await Promise.all([...root.querySelectorAll('img')].map((i) => i.decode().catch(() => undefined)));
    const imagesFailed = pictures.filter((i) => !i.naturalWidth).length;

    // A cover for a text of less than a page is a sheet with a title and another half empty:
    // the title goes at the top of the text's own page instead, and an index of one page is
    // left out. Measured now, with diagrams and pictures in place, at the width the paper
    // gives the text. A document that asks for page breaks, or for its cover whatever its
    // length, is left as asked.
    let folded = false;
    if (coverEl && !job.coverAlways && !breaks && !breakHeads) {
      const MM = 96 / 25.4;
      const paper = job.landscape ? { w: 297 - 36, h: 210 - 42 } : { w: 210 - 36, h: 297 - 42 };
      const before = { width: root.style.width, cls: coverEl.className, toc: tocEl?.style.display ?? '' };
      root.style.width = `${paper.w}mm`;
      coverEl.className = 'print-cover print-cover-top';
      if (tocEl) tocEl.style.display = 'none';
      // Short of the whole page: a browser's printed lines are not placed exactly as on screen.
      folded = coverEl.getBoundingClientRect().height + body.getBoundingClientRect().height <= paper.h * MM * 0.9;
      root.style.width = before.width;
      if (folded) {
        tocEl?.remove();
        tocEntries = 0;
        page.textContent = page.textContent!.replace(/ @page :first \{[^]*$/, '');
      } else {
        coverEl.className = before.cls;
        if (tocEl) tocEl.style.display = before.toc;
      }
    }
    return { diagrams, diagramsFailed, images: pictures.length, imagesFailed, emojis, colourEmojis, tocEntries, breaks, breakHeads, headings, folded };
  }
}
