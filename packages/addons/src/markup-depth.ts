// Pages from the web are read with cheerio. Its selectors, its text extraction and the
// HTML-to-markdown step all slow down with the square of how deep the elements are nested,
// or run out of stack: a 1 MB page of 100,000 nested <div> holds each selector for many
// seconds. No real page comes near that, so a page nested deeper than MAX_MARKUP_DEPTH is
// refused before anything walks it. 512 is the depth at which Chromium's own HTML parser
// stops nesting.

import { Parser } from "htmlparser2";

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

const OVER = Symbol("too deep");

/**
 * Whether XML text nests deeper than `limit`. It is counted by the parser cheerio builds the
 * tree with (htmlparser2, in XML mode), so what counts as an opening or a closing tag is what
 * will count when the tree is built; a reading of our own could be told one thing and the
 * parser another. The count stops at the first tag over the limit, before any tree exists:
 * building a tree that deep is already slow.
 */
export function xmlDeeperThan(xml: string, limit = MAX_MARKUP_DEPTH): boolean {
  let depth = 0;
  const parser = new Parser(
    {
      onopentag() { if (++depth > limit) throw OVER; },
      onclosetag() { depth--; },
    },
    { xmlMode: true },
  );
  try {
    parser.write(xml);
    parser.end();
    return false;
  } catch (e) {
    if (e === OVER) return true;
    throw e;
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
  const $ = cheerio.load(xml, { xmlMode: true });
  // The same limit on the tree that was built, should the two ever disagree.
  if (treeDeeperThan($.root()[0] as TreeNode)) throw new MarkupTooDeepError();
  return $;
}
