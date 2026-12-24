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
const isList = (n: PieceNode | null | undefined): boolean => n?.name === "ol" || n?.name === "ul";

const isElement = (n: PieceNode): boolean => typeof n.name === "string" && Array.isArray(n.children) && n.type !== "root";

const escapeAttr = (v: string): string => v.replace(/&/g, "&amp;").replace(/"/g, "&quot;");

/** The opening tag of an element, without its children; `start` replaces that attribute. */
function openTag(node: PieceNode, start?: number): string {
  let out = `<${node.name}`;
  for (const [k, v] of Object.entries(node.attribs ?? {})) {
    if (start !== undefined && k.toLowerCase() === "start") continue;
    out += ` ${k}="${escapeAttr(String(v))}"`;
  }
  if (start !== undefined) out += ` start="${start}"`;
  return out + ">";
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

interface Part { text: string; list: PieceNode | null; /** Written right under what comes before it, as the converter does with a list that ends an item. */ tight?: boolean }

/** Parts one under the other: items of the same list on consecutive lines, the rest a blank line apart. */
function joinParts(parts: Part[]): string {
  let out = "";
  parts.forEach((p, i) => {
    const prev = parts[i - 1];
    out += i === 0 ? p.text : (p.tight || (prev.list && prev.list === p.list) ? "\n" : "\n\n") + p.text;
  });
  return out;
}

const trimNewlines = (s: string): string => s.replace(/^\n+|\n+$/g, "");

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
    parts: Part[];
  }
  const level = (parent: PieceNode, chain: PieceNode[], starts: Array<number | undefined>, mark: Level["mark"] = { kind: "none" }): Level =>
    ({ parent, chain, starts, mark, next: 0, elements: 0, batch: [], batchSize: 0, batchFirstElement: 0, parts: [] });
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
  const flush = (lv: Level) => {
    if (!lv.batch.length) return;
    let open = "", close = "";
    lv.chain.forEach((node, i) => {
      const ownList = i === lv.chain.length - 1 && node === lv.parent && node.name === "ol";
      open += openTag(node, ownList ? firstNumber(node) + lv.batchFirstElement : lv.starts[i]);
      close = `</${node.name}>` + close;
    });
    const text = tools.convert(open + tools.serialize(lv.batch) + close).trim();
    const tight = lv.mark.kind === "item" && endsItem(lv.parent, lv.batch[0]);
    lv.batch = []; lv.batchSize = 0;
    if (!text) return;
    lv.parts.push({ text, list: isList(lv.parent) ? lv.parent : null, ...(tight ? { tight } : {}) });
    written += text.length + 2;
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
    const content = trimNewlines(joinParts(lv.parts));
    if (!content) return;
    if (lv.mark.kind === "quote") { into.push({ text: content.replace(/^/gm, "> "), list: null }); return; }
    const { prefix, list } = lv.mark;
    into.push({ text: prefix + content.replace(/\n/g, "\n" + " ".repeat(prefix.length)), list });
  };

  const done: Part[] = [];
  const stack: Level[] = [level(root, [], [])];
  while (stack.length && written < maxChars) {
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
      if (IMPLIED.has(name)) { stack.push(level(child, lv.chain, lv.starts)); continue; }
      stack.push(level(child, [...lv.chain, child], [...lv.starts, undefined]));
      continue;
    }
    if (lv.batch.length && lv.batchSize + size(child) > pieceChars && BLOCKS.has(name)) flush(lv);
    if (!lv.batch.length) lv.batchFirstElement = place;
    lv.batch.push(child);
    lv.batchSize += size(child);
  }
  // Stopped with enough written: what is open is closed as it stands.
  while (stack.length) { const lv = stack.pop()!; close(lv, stack[stack.length - 1], done); }
  return joinParts(done);
}
