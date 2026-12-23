// Pages from the web are read with cheerio. Its selectors, its text extraction and the
// HTML-to-markdown step all slow down with the square of how deep the elements are nested,
// or run out of stack: a 1 MB page of 100,000 nested <div> holds each selector for many
// seconds. No real page comes near that, so a page nested deeper than MAX_MARKUP_DEPTH is
// refused before anything walks it. 512 is the depth at which Chromium's own HTML parser
// stops nesting.

export const MAX_MARKUP_DEPTH = 512;

export class MarkupTooDeepError extends Error {
  constructor() {
    super(`the page nests its elements more than ${MAX_MARKUP_DEPTH} levels deep, so it was not read`);
    this.name = "MarkupTooDeepError";
  }
}

interface TreeNode { children?: TreeNode[] }

/** Whether a parsed tree goes deeper than `limit`. It keeps its own stack, so depth costs no call stack, and stops at the first branch that is too deep. */
export function treeDeeperThan(root: TreeNode, limit = MAX_MARKUP_DEPTH): boolean {
  const nodes: TreeNode[] = [root];
  const depths: number[] = [0];
  while (nodes.length) {
    const node = nodes.pop()!;
    const depth = depths.pop()!;
    const children = node.children;
    if (!children || !children.length) continue;
    if (depth + 1 > limit) return true;
    for (const child of children) { nodes.push(child); depths.push(depth + 1); }
  }
  return false;
}

const isNameStart = (c: number) => (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95 || c === 58 || c > 127;

/**
 * Whether XML text nests deeper than `limit`, read from the text itself: parsing XML that
 * deep is already slow. Comments and CDATA sections are skipped (a feed's CDATA often holds
 * HTML with tags left open), and so are declarations and self-closing tags.
 */
export function xmlDeeperThan(xml: string, limit = MAX_MARKUP_DEPTH): boolean {
  let depth = 0;
  let i = 0;
  for (;;) {
    const lt = xml.indexOf("<", i);
    if (lt < 0) return false;
    if (xml.startsWith("<!--", lt)) {
      const end = xml.indexOf("-->", lt + 4);
      if (end < 0) return false;
      i = end + 3;
      continue;
    }
    if (xml.startsWith("<![CDATA[", lt)) {
      const end = xml.indexOf("]]>", lt + 9);
      if (end < 0) return false;
      i = end + 3;
      continue;
    }
    const gt = xml.indexOf(">", lt + 1);
    if (gt < 0) return false;
    const c = xml.charCodeAt(lt + 1);
    if (c === 47) { if (depth > 0) depth--; }
    else if (isNameStart(c) && xml.charCodeAt(gt - 1) !== 47 && ++depth > limit) return true;
    i = gt + 1;
  }
}

/** cheerio over an HTML page, refused with MarkupTooDeepError when it nests too deep. */
export async function loadHtml(html: string) {
  const cheerio = await import("cheerio");
  const $ = cheerio.load(html);
  if (treeDeeperThan($.root()[0] as TreeNode)) throw new MarkupTooDeepError();
  return $;
}

/** cheerio over XML (a feed), refused with MarkupTooDeepError when it nests too deep. */
export async function loadXml(xml: string) {
  if (xmlDeeperThan(xml)) throw new MarkupTooDeepError();
  const cheerio = await import("cheerio");
  return cheerio.load(xml, { xmlMode: true });
}
