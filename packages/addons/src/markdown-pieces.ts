/**
 * A parsed page to Markdown, in pieces.
 *
 * The converter joins what each element gives to everything written so far, and that join
 * reads the whole text again: its time grows with the square of the number of elements, so
 * a flat page of two megabytes takes many seconds and one of eight takes minutes, with the
 * worker busy all the while. Converting the page a piece at a time keeps every join short,
 * and lets the work stop once enough Markdown has been written.
 *
 * A piece is a run of sibling nodes, converted inside empty copies of its ancestors, so a
 * row stays a row of its table and a numbered list goes on counting. A quote or a list item
 * too large for one piece is the exception: what it holds is converted without it, and its
 * mark (the `>` of every line, the bullet and the indent) is written here, once, the way the
 * converter writes it. Otherwise every piece of a long item would get a bullet of its own.
 *
 * The page comes from outside, so nothing here trusts its shape: a piece has a hard size
 * whatever it is made of, the copies of the ancestors carry no attributes, the HTML handed
 * to the converter has a total, and what is written is cut to the limit at every step.
 */

interface PieceNode {
  type?: string;
  name?: string;
  data?: string;
  attribs?: Record<string, string>;
  children?: PieceNode[];
}

/** About how much HTML one piece holds. Small enough for the converter to be quick on it. */
export const PIECE_CHARS = 60_000;

// Where a piece may end without cutting a sentence: before one of the elements the converter
// writes as a block of its own.
const BLOCKS = new Set(("address article aside audio blockquote body canvas center dd dir div dl dt fieldset figcaption figure footer form frameset h1 h2 h3 h4 h5 h6 header hgroup hr html isindex li main menu nav noframes noscript ol output p pre section table tbody td tfoot th thead tr ul").split(" "));
// The parser of the converter puts these around any fragment by itself.
const IMPLIED = new Set(["html", "head", "body"]);
// Never cut inside these: the converter reads them as one text (code, a link, a heading) or not at all.
const WHOLE = new Set(["pre", "code", "a", "h1", "h2", "h3", "h4", "h5", "h6", "script", "style", "textarea", "svg", "math", "button", "select", "title"]);
// Of those, the ones whose text is worth keeping when they are too large to convert as they are.
const WHOLE_AS_TEXT = new Set(["pre", "code", "a", "h1", "h2", "h3", "h4", "h5", "h6", "title"]);
// Containers that change nothing of what the converter writes for what they hold: left out
// of the tags around a piece, so a page nested hundreds of levels deep does not repeat
// hundreds of tags in every piece.
const NEUTRAL = new Set(("address article aside center details dialog div fieldset figure font footer form header hgroup main nav noscript section span summary").split(" "));
const isList = (n: PieceNode | null | undefined): boolean => n?.name === "ol" || n?.name === "ul";

const isElement = (n: PieceNode): boolean => typeof n.name === "string" && Array.isArray(n.children) && n.type !== "root";

const escapeText = (v: string): string => v.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const escapeAttr = (v: string): string => escapeText(v).replace(/"/g, "&quot;");

/**
 * The opening tag of the copy of an ancestor. It carries no attribute of the page: the
 * converter reads none of them on an ancestor but the number a list starts at, which is
 * given here, and a page could otherwise have a long attribute repeated in every piece.
 */
const openTag = (node: PieceNode, start?: number): string => (start === undefined ? `<${node.name}>` : `<${node.name} start="${start}">`);

/** The text inside a node, up to `max` characters, without recursion. */
function textOf(node: PieceNode, max: number): string {
  let out = "";
  const stack: PieceNode[] = [node];
  while (stack.length && out.length < max) {
    const n = stack.pop()!;
    if (typeof n.data === "string" && n.type === "text") out += n.data;
    const children = n.children ?? [];
    for (let i = children.length - 1; i >= 0; i--) stack.push(children[i]);
  }
  return out.slice(0, max);
}

/** Leading and trailing newlines off, by position: a pattern anchored at the end is slow on long runs of them. */
function trimNewlines(s: string): string {
  let a = 0, b = s.length;
  while (a < b && s.charCodeAt(a) === 10) a++;
  while (b > a && s.charCodeAt(b - 1) === 10) b--;
  return s.slice(a, b);
}

/** About how long each node is as HTML, counted once for the whole tree, without recursion. */
function measure(root: PieceNode): Map<PieceNode, number> {
  const sizes = new Map<PieceNode, number>();
  const stack: Array<{ node: PieceNode; next: number; sum: number }> = [{ node: root, next: 0, sum: 0 }];
  while (stack.length) {
    const top = stack[stack.length - 1];
    const children = top.node.children ?? [];
    if (top.next < children.length) {
      stack.push({ node: children[top.next++], next: 0, sum: 0 });
      continue;
    }
    stack.pop();
    let own = typeof top.node.data === "string" ? top.node.data.length : 0;
    if (typeof top.node.name === "string") {
      own += 2 * top.node.name.length + 5;
      for (const [k, v] of Object.entries(top.node.attribs ?? {})) own += k.length + String(v).length + 4;
    }
    const size = own + top.sum;
    sizes.set(top.node, size);
    if (stack.length) stack[stack.length - 1].sum += size;
  }
  return sizes;
}

export interface PieceTools {
  /** The outer HTML of these sibling nodes, one after the other. */
  serialize: (nodes: PieceNode[]) => string;
  /** HTML to Markdown. */
  convert: (html: string) => string;
  /** The mark of a bullet list item; the converter's default. */
  bullet?: string;
}

interface Part {
  text: string;
  list: PieceNode | null;
  /** Written right under what comes before it, as the converter does with a list that ends an item. */
  tight?: boolean;
  /** Goes on the line of what comes before it: the piece was cut in the middle of running text. */
  inline?: boolean;
}

/** Parts one under the other: items of the same list on consecutive lines, the rest a blank line apart. */
function joinParts(parts: Part[]): string {
  let out = "";
  parts.forEach((p, i) => {
    const prev = parts[i - 1];
    out += i === 0 ? p.text : (p.inline ? " " : p.tight || (prev.list && prev.list === p.list) ? "\n" : "\n\n") + p.text;
  });
  return out;
}

/**
 * The page as Markdown, stopping once `maxChars` have been written (the result may be a
 * little longer; the caller cuts it). A page of one piece is converted exactly as before.
 */
export function markdownInPieces(root: PieceNode, tools: PieceTools, maxChars: number, pieceChars = PIECE_CHARS): string {
  const sizes = measure(root);
  const size = (n: PieceNode) => sizes.get(n) ?? 0;
  if (size(root) <= pieceChars) return tools.convert(tools.serialize(root.children ?? []));

  // One level of the walk: the children of `parent`, converted inside the tags of `chain`.
  interface Level {
    parent: PieceNode;
    chain: PieceNode[];
    /** For each list of the chain, the number its first item here has. */
    starts: Array<number | undefined>;
    /** What the level writes around its parts when it ends: nothing, a quote's marks or an item's. */
    mark: { kind: "none" } | { kind: "quote" } | { kind: "item"; prefix: string; list: PieceNode | null };
    next: number;
    /** Element children seen so far: the place of an item in its list. */
    elements: number;
    batch: PieceNode[];
    batchSize: number;
    batchFirstElement: number;
    /** The next piece of this level continues running text. */
    cutInline: boolean;
    parts: Part[];
  }
  const level = (parent: PieceNode, chain: PieceNode[], starts: Array<number | undefined>, mark: Level["mark"] = { kind: "none" }): Level =>
    ({ parent, chain, starts, mark, next: 0, elements: 0, batch: [], batchSize: 0, batchFirstElement: 0, cutInline: false, parts: [] });
  const firstNumber = (list: PieceNode): number => {
    const raw = list.attribs?.start;
    const n = Number(raw);
    return raw !== undefined && raw !== "" && Number.isFinite(n) ? n : 1;
  };

  // A list that is the last element of an item goes right under the item's text, with no blank line.
  const endsItem = (item: PieceNode, node: PieceNode): boolean => {
    if (!isList(node)) return false;
    const children = item.children ?? [];
    for (let i = children.length - 1; i >= 0; i--) if (typeof children[i].name === "string") return children[i] === node;
    return false;
  };

  let written = 0;
  // All the HTML handed to the converter. Past it the work stops, like at `maxChars`: the
  // tags around the pieces are few, so only a page built to repeat them gets there.
  let handed = 0;
  const handedLimit = 3 * size(root) + 1_000_000;
  const more = () => written < maxChars && handed < handedLimit;
  const add = (lv: Level, html: string, extra: Partial<Part> = {}) => {
    handed += html.length;
    const text = tools.convert(html).trim().slice(0, maxChars);
    if (!text) return;
    lv.parts.push({ text, list: isList(lv.parent) ? lv.parent : null, ...extra });
    written += text.length + 2;
  };
  const around = (lv: Level): [string, string] => {
    let open = "", close = "";
    lv.chain.forEach((node, i) => {
      const ownList = i === lv.chain.length - 1 && node === lv.parent && node.name === "ol";
      open += openTag(node, ownList ? firstNumber(node) + lv.batchFirstElement : lv.starts[i]);
      close = `</${node.name}>` + close;
    });
    return [open, close];
  };
  const flush = (lv: Level, cutInline = false) => {
    if (!lv.batch.length) return;
    const [open, close] = around(lv);
    const extra: Partial<Part> = {};
    if (lv.mark.kind === "item" && endsItem(lv.parent, lv.batch[0])) extra.tight = true;
    if (lv.cutInline) extra.inline = true;
    const html = open + tools.serialize(lv.batch) + close;
    lv.batch = []; lv.batchSize = 0; lv.cutInline = cutInline;
    add(lv, html, extra);
  };
  // An element that is never cut, too large to convert as it is: its text alone, in its own tag.
  const addAsText = (lv: Level, node: PieceNode) => {
    flush(lv);
    if (!WHOLE_AS_TEXT.has(node.name ?? "")) return;
    const [open, close] = around(lv);
    const text = escapeText(textOf(node, maxChars));
    const href = node.name === "a" && typeof node.attribs?.href === "string" && node.attribs.href.length <= 2000 ? ` href="${escapeAttr(node.attribs.href)}"` : "";
    const inner = node.name === "pre" ? `<code>${text}</code>` : text;
    add(lv, `${open}<${node.name}${href}>${inner}</${node.name}>${close}`);
  };
  // A level that ends hands its parts to the one above, inside its mark when it has one.
  const close = (lv: Level, above: Level | undefined, out: Part[]) => {
    flush(lv);
    const into = above ? above.parts : out;
    if (lv.mark.kind === "none") {
      if (lv.parts.length && above?.mark.kind === "item" && endsItem(above.parent, lv.parent)) lv.parts[0].tight = true;
      into.push(...lv.parts);
      return;
    }
    // The marks make the text longer, at every level a quote or an item is nested in: it is
    // cut to the limit before and after them, so the growth is not carried upward.
    const content = trimNewlines(joinParts(lv.parts).slice(0, maxChars));
    if (!content) return;
    if (lv.mark.kind === "quote") { into.push({ text: content.replace(/^/gm, "> ").slice(0, maxChars), list: null }); return; }
    const { prefix, list } = lv.mark;
    into.push({ text: (prefix + content.replace(/\n/g, "\n" + " ".repeat(prefix.length))).slice(0, maxChars), list });
  };

  const done: Part[] = [];
  const stack: Level[] = [level(root, [], [])];
  while (stack.length && more()) {
    const lv = stack[stack.length - 1];
    const children = lv.parent.children ?? [];
    if (lv.next >= children.length) { stack.pop(); close(lv, stack[stack.length - 1], done); continue; }
    const child = children[lv.next++];
    const place = lv.elements;
    if (typeof child.name === "string") lv.elements++;
    const name = child.name ?? "";
    if (size(child) > pieceChars && isElement(child) && (child.children?.length ?? 0) > 0 && !WHOLE.has(name)) {
      // Too large for one piece: its children are walked on their own.
      flush(lv);
      if (name === "blockquote") { stack.push(level(child, lv.chain, lv.starts, { kind: "quote" })); continue; }
      if (name === "li") {
        const list = isList(lv.parent) ? lv.parent : null;
        const prefix = list?.name === "ol" ? `${firstNumber(list) + place}.  ` : `${tools.bullet ?? "*"}   `;
        // Its list is left out of the tags around what it holds: the mark is written here.
        const inList = list && lv.chain[lv.chain.length - 1] === list;
        stack.push(level(child, inList ? lv.chain.slice(0, -1) : lv.chain, inList ? lv.starts.slice(0, -1) : lv.starts, { kind: "item", prefix, list }));
        continue;
      }
      if (IMPLIED.has(name) || NEUTRAL.has(name)) { stack.push(level(child, lv.chain, lv.starts)); continue; }
      stack.push(level(child, [...lv.chain, child], [...lv.starts, undefined]));
      continue;
    }
    if (size(child) > pieceChars && WHOLE.has(name)) { addAsText(lv, child); continue; }
    if (lv.batch.length && lv.batchSize + size(child) > pieceChars) {
      // A piece ends before a block; in running text it ends anyway at twice the size.
      if (BLOCKS.has(name)) flush(lv);
      else if (lv.batchSize + size(child) > 2 * pieceChars) flush(lv, true);
    }
    if (!lv.batch.length) lv.batchFirstElement = place;
    lv.batch.push(child);
    lv.batchSize += size(child);
  }
  // Stopped with enough written: what is open is closed as it stands.
  while (stack.length) { const lv = stack.pop()!; close(lv, stack[stack.length - 1], done); }
  return joinParts(done);
}
