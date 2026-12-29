import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import type { HydraTool, ToolContext } from "../../types.js";
import type { ReportedFile } from "../../result-files.js";
import { taskFile } from "../image_edit/index.js";

// make_pdf — a document the agent wrote in Markdown, as a PDF file under its reply.
//
// The agent writes the document; the app draws it with the chat's own rendering (tables,
// highlighted code, Mermaid diagrams, pictures of the task, colour emojis) and a browser
// with no window, installed on this machine, prints it. Nothing is fetched from the network
// while it prints, and the browser runs on an empty profile. See apps/api/src/print-pdf.ts.
//
// It only writes into the task's own folder, so no call waits for approval.
const MAX_CHARS = 300_000;
const MAX_IMAGES = 60;
const NAME_RE = /^[\w.\-() ]{1,120}$/;
const PICTURE_RE = /\.(png|jpe?g|gif|webp)$/i;

const apiUrl = () => (process.env.HYDRA_API_URL || `http://127.0.0.1:${process.env.PORT || 3000}`).replace(/\/$/, "");

const schema = z.object({
  markdown: z.string().max(MAX_CHARS).optional().describe("The document, in Markdown: headings, lists, tables, code blocks, ```mermaid diagrams, ![pictures](file of this task), emojis. A line that says only \\newpage starts a new page. Either this or `file`."),
  file: z.string().max(500).optional().describe("A .md or .txt file to print instead of `markdown`: the .md this tool saved for an earlier PDF, an attachment or a file of this task. Use it to print the same document again with other options, without writing it again."),
  title: z.string().min(1).max(300).describe("The document's title: shown on the cover and saved in the PDF."),
  subtitle: z.string().max(300).optional().describe("A second line for the cover: author, date, version."),
  filename: z.string().max(120).optional().describe("Name of the PDF file (default: from the title)."),
  cover: z.boolean().optional().describe("Start with a cover page (title and subtitle). For reports and manuals. When the text fits one page, the title goes at the top of that page instead and no contents page is made."),
  cover_always: z.boolean().optional().describe("Keep the cover on a page of its own even when the text fits one page. Only when the user asks for a separate cover page."),
  toc: z.boolean().optional().describe("Add a table of contents built from the # and ## headings, on a page of its own before the text. For documents of several sections. Do not write an index yourself."),
  toc_title: z.string().max(80).optional().describe("The heading of the table of contents. Set it whenever the document is not in English (Índice, Sommaire, Inhalt…); the default is Contents."),
  new_page_before: z.array(z.string().max(300)).max(40).optional().describe("Headings that must start a new page, each by its exact text (without the #). The way to add a page break to a document printed from `file`."),
  landscape: z.boolean().optional().describe("Landscape pages, for wide tables."),
});
type Args = z.infer<typeof schema>;

/** The picture addresses a Markdown document names: ![alt](ref) and <img src="ref">. */
export function pictureRefs(markdown: string): string[] {
  const refs = new Set<string>();
  // Code is not a place a picture is shown from.
  const prose = markdown.replace(/^(`{3,}|~{3,})[^\n]*\n[\s\S]*?^\1[ \t]*$/gm, "").replace(/`[^`\n]*`/g, "");
  for (const m of prose.matchAll(/!\[[^\]]*\]\(\s*(?:<([^>\n]+)>|([^\s)]+))(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)/g)) refs.add((m[1] ?? m[2]).trim());
  for (const m of prose.matchAll(/<img\b[^>]*?\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)) refs.add((m[1] ?? m[2] ?? "").trim());
  refs.delete("");
  return [...refs];
}

/**
 * A file the document names. Besides what every tool takes (a name in the task's folder, an
 * attachment's name, a path the conversation shows), the way an attachment is listed to the
 * agent: storage/uploads/<name>, with or without a leading slash.
 */
async function documentFile(ref: string, ctx: ToolContext): Promise<string | null> {
  const found = await taskFile(ref, ctx);
  if (typeof found === "string") return found;
  const listed = ref.replace(/\\/g, "/").match(/^\/?storage\/((?:uploads|results)\/.+)$/);
  const storage = ctx.uploadsDir ? path.dirname(ctx.uploadsDir) : ctx.filesDir ? path.dirname(path.dirname(ctx.filesDir)) : "";
  if (!listed || !storage) return null;
  // Absolute, so taskFile checks it sits inside the task's folder or the attachments.
  const again = await taskFile(path.join(storage, listed[1]), ctx);
  return typeof again === "string" ? again : null;
}

function pdfName(name: string | undefined, title: string): string | null {
  const base = (name ?? title).trim().replace(/\.pdf$/i, "").replace(name ? /$^/ : /[^\w.\-() ]+/g, "_").slice(0, 100).trim();
  return NAME_RE.test(base) && base !== "." && base !== ".." ? base : null;
}

function explain(status: number, data: any): string {
  const said = String(data?.message ?? data?.error ?? "unknown");
  if (status === 503 && data?.error === "no_browser") return `The PDF was not made: this machine has no browser to print it with. ${said}, then ask again. Tell the user.`;
  if (status === 504) return "The PDF was not made: the document did not finish drawing in a minute. Make it shorter or split it in two documents.";
  return `The PDF was not made: ${said}.`;
}

/** What the tool can say for certain about the pages, for an agent that cannot see them. */
export function layout(o: { cover: boolean; toc: boolean; tocEntries: number; breaks: number; heads?: number; headsFound?: number; folded?: boolean }): string {
  // A text of less than a page: one sheet, whatever was asked for around it.
  if (o.folded) return `the whole text fits one page, so the document is that one page: the title${o.toc ? " and subtitle head it, as its cover, and it has no table of contents (there is nothing to look up in one page)" : " and subtitle head it, as its cover"}. This is the finished document: tell the user it is a single page headed by its title.`;
  const parts: string[] = [];
  if (o.cover) parts.push("page 1 is the cover");
  if (o.toc && o.tocEntries) parts.push(`the table of contents (${o.tocEntries} entries) is on a page of its own ${o.cover ? "after the cover" : "at the start"}, and the text begins on the page after it`);
  else if (o.toc) parts.push("no table of contents was made: the document has no # or ## heading");
  else parts.push(o.cover ? "the text begins on page 2, with no table of contents" : "the text begins on page 1, with no cover and no table of contents");
  parts.push(o.breaks ? `${o.breaks} page break${o.breaks === 1 ? "" : "s"} asked for with \\newpage ${o.breaks === 1 ? "was" : "were"} applied` : o.heads ? "no \\newpage line in the text" : "no \\newpage line was found, so pages break only where the text fills them");
  if (o.heads) parts.push(o.headsFound === o.heads ? `${o.heads === 1 ? "the heading" : `the ${o.heads} headings`} named in new_page_before ${o.heads === 1 ? "starts" : "start"} a new page` : `only ${o.headsFound ?? 0} of the ${o.heads} headings named in new_page_before ${o.heads === 1 ? "is" : "are"} in the document (write each exactly as its heading)`);
  return parts.join("; ") + ".";
}

export const makePdfTool: HydraTool = {
  name: "make_pdf",
  title: "Make PDF",
  risk: {},
  description:
    "Make a PDF document from Markdown you write (a report, a manual, a summary to hand over): it is saved in this task and shown under your reply with a download button. " +
    "The Markdown is drawn as the chat draws it: headings, lists, tables, code blocks, ```mermaid diagrams, colour emojis and pictures. A picture is `![caption](file)` with a file of this task, an attachment or a file from earlier in the conversation; pictures from the web are not loaded, save them to the task first. " +
    "`cover` adds a cover page and `toc` a table of contents on a page of its own; `landscape` turns the pages for wide tables. Pages are A4 and numbered. A line that says only \\newpage starts a new page; HTML and styles do not. " +
    "Write the whole document in one call. Its Markdown is saved beside the PDF as a .md file: to change only the cover, the contents page, the orientation or where a page starts (`new_page_before`), pass that file in `file` and do not write the document again. You cannot see the PDF: tell the user what this tool reports, not what you expect.",
  schema,
  execute: async (args: Args, ctx?: ToolContext) => {
    if (!ctx?.filesDir) return "make_pdf: this task has no folder to write the PDF to.";
    let markdown = args.markdown ?? "";
    let source = "";
    if (args.file) {
      if (markdown.trim()) return "make_pdf: give `markdown` or `file`, not both.";
      const found = await documentFile(args.file, ctx);
      if (!found) return `make_pdf: "${path.basename(args.file)}" is not a file of this task, one the user attached, or one from earlier in this conversation.`;
      if (!/\.(md|markdown|txt)$/i.test(found)) return "make_pdf: `file` must be a .md or .txt file.";
      const st = await stat(found);
      if (st.size > MAX_CHARS * 4) return `make_pdf: "${path.basename(found)}" is too long (${MAX_CHARS} characters at most).`;
      markdown = await readFile(found, "utf-8");
      source = found;
    }
    if (!markdown.trim()) return "make_pdf: the document is empty. Pass it in `markdown`, or a file in `file`.";
    if (markdown.length > MAX_CHARS) return `make_pdf: the document has ${markdown.length} characters; ${MAX_CHARS} at most. Split it in two documents.`;

    const base = pdfName(args.filename, args.title);
    if (!base) return `make_pdf: "${args.filename}" is not a valid file name (letters, digits, spaces, . _ - ( ) only).`;

    // The pictures the document names. One that is not a file of the task is left to the
    // page, which shows its caption as text: nothing is loaded from the network.
    const images: { ref: string; absPath: string }[] = [];
    const left: string[] = [];
    for (const ref of pictureRefs(markdown)) {
      if (/^data:/i.test(ref)) continue;
      // A network path is not a file of the task, and is not looked up (see taskFile).
      if (/^[\\/]{2}/.test(ref)) { left.push(ref); continue; }
      let plain = ref;
      try { plain = decodeURI(ref); } catch { /* not an encoded address */ }
      const found = /^[a-z][a-z0-9+.-]*:/i.test(ref) && !/^[a-z]:[\\/]/i.test(ref) ? null : await documentFile(plain, ctx);
      if (found && PICTURE_RE.test(found)) images.push({ ref, absPath: found }); else left.push(ref);
    }
    if (images.length > MAX_IMAGES) return `make_pdf: the document has ${images.length} pictures; ${MAX_IMAGES} at most.`;

    await mkdir(ctx.filesDir, { recursive: true });
    // A name whose PDF and whose Markdown are both free: neither file of an earlier call, nor
    // one the task already holds under that name, is written over.
    const taken = (f: string) => stat(f).then(() => true, () => false);
    let out = path.join(ctx.filesDir, `${base}.pdf`);
    for (let i = 2; (await taken(out)) || (!source && (await taken(out.replace(/\.pdf$/i, ".md")))); i++) out = path.join(ctx.filesDir, `${base}_${i}.pdf`);

    let status = 0;
    let data: any = {};
    try {
      const res = await fetch(`${apiUrl()}/api/print/pdf`, {
        method: "POST", headers: { "content-type": "application/json" }, signal: AbortSignal.timeout(170_000),
        body: JSON.stringify({ markdown, title: args.title, subtitle: args.subtitle, cover: !!args.cover, coverAlways: !!args.cover_always, toc: !!args.toc, tocTitle: args.toc_title, breakBefore: args.new_page_before, landscape: !!args.landscape, images, out }),
      });
      status = res.status;
      data = await res.json().catch(() => ({}));
    } catch {
      return "The PDF was not made: the app did not answer in time. Try again.";
    }
    if (status !== 200) return explain(status, data);

    const size = Number(data.size) || 0;
    ctx.addResultFile?.({ absPath: out, kind: "file", size } as ReportedFile);
    const r = data.report ?? {};
    const lines = [`PDF made: ${path.basename(out)} (${data.pages || "?"} pages, ${Math.max(1, Math.round(size / 1024))} KB). It is shown under your reply with a download button: do not paste its contents or a link to it.`];
    lines.push(`How it is laid out: ${layout({ cover: !!args.cover, toc: !!args.toc, tocEntries: Number(r.tocEntries) || 0, breaks: Number(r.breaks) || 0, heads: args.new_page_before?.length ?? 0, headsFound: Number(r.breakHeads) || 0, folded: r.folded === true })}`);
    if (args.toc && Number(r.tocEntries) > 0) lines.push(`The table of contents is headed "${args.toc_title?.trim() || "Contents"}"${args.toc_title?.trim() ? "" : " (set toc_title if the document is in another language)"}.`);
    const heads = Array.isArray(r.headings) ? r.headings.filter((h: unknown) => typeof h === "string").slice(0, 40) : [];
    if (heads.length) {
      // Headings of a file are text this call did not write (an attachment, a file a
      // connection brought): they go back marked as such, like any text read from outside.
      const list = heads.map((h: string) => JSON.stringify(h)).join(", ");
      lines.push(`Its headings, as new_page_before takes them: ${source && ctx.external ? ctx.external("make_pdf", path.basename(source), list) : list}.`);
    }
    // The document as written, beside its PDF: the user can take it, and a second PDF with
    // other options is made from it without the model writing the document again.
    if (source) lines.push(`Printed from ${path.basename(source)}.`);
    else {
      const md = out.replace(/\.pdf$/i, ".md");
      const kept = await writeFile(md, markdown, { encoding: "utf-8", flag: "wx" }).then(() => true, () => false);
      if (kept) {
        ctx.addResultFile?.({ absPath: md, kind: "file", size: Buffer.byteLength(markdown, "utf-8") } as ReportedFile);
        lines.push(`Its Markdown is saved as ${path.basename(md)}, also under your reply. To print it again with other options, call make_pdf with file "${path.basename(md)}" and no \`markdown\`.`);
      }
    }
    if (r.diagramsFailed) lines.push(`${r.diagramsFailed} of ${r.diagrams} diagrams could not be drawn and were left as their source text: fix the Mermaid syntax and make the PDF again.`);
    const missing = [...left, ...(r.imagesFailed ? [`${r.imagesFailed} picture(s) that could not be read`] : [])];
    if (missing.length) lines.push(`NOT in the PDF as pictures (${missing.slice(0, 8).join(", ")}${missing.length > 8 ? ", …" : ""}): only files of this task, attachments and files from earlier in the conversation can be. Name each by its file name and make the PDF again, or tell the user it is missing.`);
    if (r.emojis === 0 && r.colourEmojis === false && /\p{Extended_Pictographic}/u.test(markdown)) lines.push("This machine has no colour emoji font, so the emojis are plain or missing. Tell the user (on Linux: install fonts-noto-color-emoji).");
    return lines.join("\n");
  },
};
