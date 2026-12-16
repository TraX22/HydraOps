/**
 * drive-edit.ts — what is inside a Google sheet or document, through Google's own MCP servers
 * for Sheets and Docs. They take the same token Drive's does; each has its own APIs to enable
 * in the user's Google Cloud project.
 *
 * Reading: cells (a tab or a range, with its formulas), matches (where a text is in a document).
 * Writing: append (rows or text at the end, over nothing), set_cells, replace_text. Which of
 * them the user approved is the API's to know, as with the rest of Drive.
 * A new sheet is made here too (createSheet), for the numbers a CSV would spoil.
 *
 * Google takes a cell's text as if it were typed, so one that starts with `=` would be a
 * formula, and a formula can go out to an address. Every text is therefore written as text (an
 * apostrophe before it, as a person would type it), and a formula only where the call asks for
 * formulas: the API tells those from the rest by the call's `formulas`.
 */
import { GoogleMcpError, runTool, type GoogleAnswer, type GoogleMcpServer } from "./google-mcp.js";
import { createHash } from "node:crypto";
import { DriveParamError, fileId, info, othersWith, str, writeOp, type DriveFile } from "./drive-mcp.js";

const server = (product: string, name: string, env: string): GoogleMcpServer => ({ product, url: () => (process.env[env] || `https://${name}.googleapis.com/mcp/v1`).replace(/\/$/, "") });
const SHEETS = server("Sheets", "sheetsmcp", "GOOGLE_SHEETS_MCP_BASE");
const DOCS = server("Docs", "docsmcp", "GOOGLE_DOCS_MCP_BASE");
const SHEET = "application/vnd.google-apps.spreadsheet";
const DOC = "application/vnd.google-apps.document";

export const EDIT_READ_OPS = ["cells", "matches"] as const;
export const EDIT_WRITE_OPS = ["append", "set_cells", "replace_text"] as const;
export type EditReadOp = (typeof EDIT_READ_OPS)[number];
export type EditWriteOp = (typeof EDIT_WRITE_OPS)[number];
export const isEditRead = (v: unknown): v is EditReadOp => EDIT_READ_OPS.includes(v as EditReadOp);
export const isEditWrite = (v: unknown): v is EditWriteOp => EDIT_WRITE_OPS.includes(v as EditWriteOp);

/** The most cells one call writes, and the most whose formulas are read. */
const CELLS_MAX = 20_000;
const FORMULA_CELLS_MAX = 5_000;
const FORMULA_BOX_MAX = 30_000;
/** What Google lets a cell hold. */
const CELL_TEXT_MAX = 50_000;

async function call(s: GoogleMcpServer, token: string, name: string, args: Record<string, unknown>, answer?: GoogleAnswer): Promise<any> {
  try { return await runTool(s, token, name, args, { timeoutMs: 90_000, answer }); }
  catch (e) {
    if (!(e instanceof GoogleMcpError)) throw e;
    // These servers are apart from Drive's: one of them refusing says nothing of the account's connection.
    if (e.kind === "refused") throw new DriveParamError("edit_refused", `Google's ${s.product} MCP server refused this: ${e.message.slice(0, 200)} The user has to enable the Google ${s.product} API and the Google ${s.product} MCP API in their Google Cloud project (the manual's Google Drive section says how).`);
    throw e;
  }
}

/** The file, checked to be of the kind that is edited here. */
async function editable(token: string, v: unknown): Promise<DriveFile> {
  const file = await info(token, fileId(v));
  if (file.trashed) throw new DriveParamError("in_the_bin", `"${file.name}" is in the bin.`);
  if (file.type !== SHEET && file.type !== DOC) throw new DriveParamError("not_editable", `"${file.name}" is not a Google sheet or a Google document, the only files edited in place. An uploaded file (.xlsx, .docx, .csv, .txt…) is downloaded, changed and put back with drive_change replace.`);
  return file;
}
function only(file: DriveFile, type: string, what: string): void {
  if (file.type !== type) throw new DriveParamError("other_kind", `"${file.name}" is a Google ${file.type === SHEET ? "sheet" : "document"}: ${what}`);
}

// ─── Sheets ─────────────────────────────────────────────────────────────────

interface Tab { title: string; rows: number; columns: number }
const tabsOf = async (token: string, id: string): Promise<Tab[]> => (await sheetOf(token, id)).tabs;
async function sheetOf(token: string, id: string): Promise<{ tabs: Tab[]; locale: string }> {
  const out = await call(SHEETS, token, "get_spreadsheet", { spreadsheetId: id, fields: ["properties.locale", "sheets.properties.title", "sheets.properties.gridProperties", "sheets.properties.sheetType"] });
  const tabs = (Array.isArray(out?.content?.sheets) ? out.content.sheets : []).map((s: any) => s?.properties ?? {})
    .filter((p: any) => str(p.title) && (p.sheetType ?? "GRID") === "GRID")
    .map((p: any) => ({ title: p.title, rows: Number(p.gridProperties?.rowCount) || 0, columns: Number(p.gridProperties?.columnCount) || 0 }));
  return { tabs, locale: str(out?.content?.properties?.locale).slice(0, 20) };
}
const quoteTab = (title: string): string => `'${title.replace(/'/g, "''")}'`;
const colName = (n: number): string => { let s = ""; for (let i = n; i > 0; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + ((i - 1) % 26)) + s; return s; };
const colNumber = (s: string): number => [...s.toUpperCase()].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0);

interface Box { col: number; row: number; col2?: number; row2?: number }
/** "B2" or "B2:D9", and the tab it may carry before it ("Sales!B2", "'My tab'!B2"). */
function parseRange(v: unknown): { tab?: string; box: Box } {
  const raw = str(v).trim();
  const m = raw.match(/^(?:(?:'((?:[^']|'')+)'|([^'!]+))!)?\$?([A-Za-z]{1,3})\$?([1-9]\d{0,7})(?::\$?([A-Za-z]{1,3})\$?([1-9]\d{0,7}))?$/);
  if (!m) throw new DriveParamError("bad_range", `"${raw.slice(0, 60)}" is not a range of cells; write it as B2 or B2:D9.`);
  const box: Box = { col: colNumber(m[3]), row: Number(m[4]), ...(m[5] ? { col2: colNumber(m[5]), row2: Number(m[6]) } : {}) };
  if (box.col2 !== undefined && (box.col2 < box.col || box.row2! < box.row)) throw new DriveParamError("bad_range", `"${raw.slice(0, 60)}" goes backwards: write its first cell first.`);
  return { tab: m[1]?.replace(/''/g, "'") ?? m[2], box };
}
/** The tab a call names; the first one when it names none. */
function pickTab(tabs: Tab[], wanted: string | undefined, file: DriveFile): Tab {
  if (!tabs.length) throw new DriveParamError("no_tab", `"${file.name}" has no tab with cells.`);
  const name = str(wanted).trim();
  if (!name) return tabs[0];
  const tab = tabs.find((t) => t.title === name) ?? tabs.find((t) => t.title.toLowerCase() === name.toLowerCase());
  if (!tab) throw new DriveParamError("no_tab", `"${file.name}" has no tab "${name.slice(0, 80)}". It has: ${tabs.slice(0, 30).map((t) => `"${t.title}"`).join(", ")}.`);
  return tab;
}
const a1 = (tab: Tab, b: { col: number; row: number; col2: number; row2: number }): string => `${quoteTab(tab.title)}!${colName(b.col)}${b.row}:${colName(b.col2)}${b.row2}`;

/** What was typed in each cell of a range that is not empty, by its name ("B2"): a formula, or the value, and whether that is a text. */
async function entered(token: string, id: string, range: string): Promise<Map<string, { formula?: string; value?: string; text?: true }>> {
  const out = await call(SHEETS, token, "get_spreadsheet", { spreadsheetId: id, includeGridData: true, ranges: [range], fields: ["sheets.data.startRow", "sheets.data.startColumn", "sheets.data.rowData.values.userEnteredValue", "sheets.data.rowData.values.formattedValue"] });
  const cells = new Map<string, { formula?: string; value?: string; text?: true }>();
  for (const grid of out?.content?.sheets?.[0]?.data ?? []) {
    (grid?.rowData ?? []).forEach((row: any, r: number) => (row?.values ?? []).forEach((cell: any, c: number) => {
      const v = cell?.userEnteredValue;
      if (!v || !Object.keys(v).length) return;
      cells.set(`${colName((grid.startColumn ?? 0) + c + 1)}${(grid.startRow ?? 0) + r + 1}`, { ...(typeof v.formulaValue === "string" ? { formula: v.formulaValue } : {}), ...(typeof v.stringValue === "string" ? { text: true as const } : {}), value: String(cell.formattedValue ?? Object.values(v)[0] ?? "") });
    }));
  }
  return cells;
}

/** The rows a call writes, checked: null leaves a cell as it is. */
function rowsOf(v: unknown): (string | number | boolean | null)[][] {
  const rows = Array.isArray(v) ? v : [];
  if (!rows.length || !rows.every((r) => Array.isArray(r) && r.length)) throw new DriveParamError("bad_rows", "The cells are a list of rows, and each row a list of values.");
  if (rows.reduce((n, r) => n + r.length, 0) > CELLS_MAX) throw new DriveParamError("too_large", `One call writes up to ${CELLS_MAX} cells.`);
  for (const cell of rows.flat()) {
    if (cell !== null && typeof cell !== "boolean" && typeof cell !== "string" && !(typeof cell === "number" && Number.isFinite(cell))) throw new DriveParamError("bad_rows", "A cell is a text, a number, true, false or null.");
    if (typeof cell === "string" && cell.length > CELL_TEXT_MAX) throw new DriveParamError("too_large", `A cell holds up to ${CELL_TEXT_MAX} characters.`);
  }
  return rows;
}
/** A number with decimals as a program writes it. Where the account uses a decimal comma, Google reads 14.99 as a text, 1.234 as 1234 and 1.5 as the first of May. */
const DECIMAL = /^-?(0|[1-9]\d*)\.\d+$/;
/**
 * A value as it is sent: a text stays a text, and a number with decimals is sent as a number. An apostrophe first is how Google is told so, and
 * it is not kept in the cell. A formula goes as it is only when the call asks for formulas.
 */
export function asCell(v: string | number | boolean | null, formulas: boolean): string | number | boolean | null {
  if (typeof v !== "string") return v;
  if (formulas && v.startsWith("=")) return v;
  if (DECIMAL.test(v)) return Number(v);
  const first = v.replace(/^[\s​-‏⁠﻿]+/, "")[0] ?? "";
  if (!"=+-@'＝＋－＠".includes(first) || !first) return v;
  return /^-\d[\d.,]*%?$/.test(v) ? v : `'${v}`; // Google keeps even "+1" as a formula
}

/** A CSV with a mark in the place of every number with decimals, and the numbers: mark i stands for numbers[i]. */
export function decimalsApart(csv: string): { text: string; numbers: string[]; mark: string } {
  // What parts the cells is guessed as Google does, from the first line that has something.
  const first = (csv.split(/\r?\n/).find((l) => l.trim()) ?? "").replace(/"[^"]*"/g, "");
  const [part] = [",", ";", "\t"].map((c) => [c, first.split(c).length] as const).reduce((a, b) => (b[1] > a[1] ? b : a));
  // The same for the same text: a call Google asks the user about is repeated as it was.
  const mark = `HO${createHash("sha256").update(csv).digest("hex").slice(0, 10)}N`;
  const numbers: string[] = [];
  let text = "", cell = "", quoted = false;
  const end = () => {
    const bare = cell.trim().replace(/^"([^"]*)"$/, "$1").trim();
    if (DECIMAL.test(bare)) { text += `${mark}${numbers.length}E`; numbers.push(bare); } else text += cell;
    cell = "";
  };
  for (const ch of csv) {
    if (ch === '"') quoted = !quoted;
    if (!quoted && (ch === part || ch === "\n" || ch === "\r")) { end(); text += ch; } else cell += ch;
  }
  end();
  return { text, numbers, mark };
}

/** Puts the numbers where their marks still are, some rows at a time; `put` is told how many after each. */
async function fillDecimals(token: string, id: string, { numbers, mark }: { numbers: string[]; mark: string }, put: (n: number) => void): Promise<void> {
  const [tab] = await tabsOf(token, id);
  if (!tab) return;
  const got = await call(SHEETS, token, "get_values", { spreadsheetId: id, range: quoteTab(tab.title) });
  const rows: string[][] = (Array.isArray(got?.values) ? got.values : []).map((r: unknown[]) => r.map((v) => String(v ?? "")));
  const marks = new RegExp(`${mark}(\\d+)E`, "g");
  const width = rows.reduce((n, r) => Math.max(n, r.length), 1), step = Math.max(1, Math.floor(10_000 / width));
  for (let at = 0; at < rows.length; at += step) {
    let found = 0;
    // A mark that shares its cell was not a cell of its own for Google: its text goes back as it was.
    const values = rows.slice(at, at + step).map((r) => Array.from({ length: width }, (_, c) => ((r[c] ?? "").includes(mark) ? asCell(r[c].replace(marks, (_m, i) => { found++; return numbers[Number(i)] ?? ""; }), false) : null)));
    if (!found) continue;
    await call(SHEETS, token, "update_values", { spreadsheetId: id, range: a1(tab, { col: 1, row: at + 1, col2: width, row2: at + values.length }), values });
    put(found);
  }
}

/** Whether the Sheets server works for this account, asked with the id of no file: it answers that there is none. */
async function sheetsWork(token: string): Promise<boolean> {
  try { await call(SHEETS, token, "get_spreadsheet", { spreadsheetId: `1${"A".repeat(43)}`, fields: ["properties.locale"] }); return true; }
  catch (e) { return e instanceof GoogleMcpError && e.kind === "not_found"; }
}

/**
 * A new sheet from CSV. Google reads the CSV by the account's country, and a decimal point is
 * not a decimal point everywhere (see DECIMAL): those numbers stay out of the CSV and are
 * written after, as numbers. That takes the Sheets server; without it the sheet is made from
 * the CSV as it is, and the answer says what may be wrong (`decimals`).
 */
export async function createSheet(token: string, p: Record<string, unknown>, me: string, answer?: GoogleAnswer): Promise<any> {
  const apart = decimalsApart(str(p.text));
  if (!apart.numbers.length) return writeOp(token, "create", p, me, answer);
  if (!(await sheetsWork(token))) return { ...(await writeOp(token, "create", p, me, answer)), decimals: "unchecked" };
  const made = await writeOp(token, "create", { ...p, text: apart.text }, me, answer);
  let left = apart.numbers.length;
  for (let attempt = 0; left > 0 && attempt < 3; attempt++) {
    if (attempt) await new Promise((r) => setTimeout(r, 1500));
    try { await fillDecimals(token, made.file.id, apart, (n) => { left -= n; }); }
    catch (e: any) { console.warn(`[key-proxy] drive: writing the decimal numbers of a new sheet failed: ${e?.message ?? e}`); }
  }
  return { ...made, ...(left > 0 ? { decimals: "missing" } : {}) };
}

/** New rows under the last one that has something, in any column: nothing is written over. */
async function appendRows(token: string, file: DriveFile, p: Record<string, unknown>, answer?: GoogleAnswer): Promise<any> {
  const rows = rowsOf(p.rows).map((r) => r.map((c) => asCell(c, p.formulas === true)));
  const tab = pickTab(await tabsOf(token, file.id), str(p.tab), file);
  const now = await call(SHEETS, token, "get_values", { spreadsheetId: file.id, range: quoteTab(tab.title) });
  const last = Array.isArray(now?.values) ? now.values.length : 0;
  const width = Math.max(...rows.map((r) => r.length));
  // A formula that shows nothing counts as an empty cell in what was just read; it is not one.
  if (last < tab.rows) {
    const box = { col: 1, row: last + 1, col2: Math.max(width, 1), row2: Math.min(tab.rows, last + rows.length) };
    if (box.col <= tab.columns) {
      const there = await entered(token, file.id, a1(tab, { ...box, col2: Math.min(box.col2, tab.columns) }));
      if (there.size) throw new DriveParamError("not_empty", `Under the last row of "${tab.title}" there are cells with formulas (${[...there.keys()].slice(0, 5).join(", ")}) that adding rows would write over. Use drive_edit to say which cells to write.`);
    }
  }
  const out = await call(SHEETS, token, "append_values", { spreadsheetId: file.id, range: `${quoteTab(tab.title)}!A${last + 1}`, values: rows }, answer);
  return { file, tab: tab.title, range: str(out?.content?.updates?.updatedRange) || undefined, rows: rows.length };
}

/** The cells a set_cells call writes: its range's first cell, and as many as it gives values for. */
async function target(token: string, file: DriveFile, p: Record<string, unknown>): Promise<{ tab: Tab; box: { col: number; row: number; col2: number; row2: number }; rows: (string | number | boolean | null)[][] }> {
  const rows = rowsOf(p.values);
  const { tab: inRange, box } = parseRange(p.range);
  const tab = pickTab(await tabsOf(token, file.id), str(p.tab).trim() || inRange, file);
  const width = Math.max(...rows.map((r) => r.length));
  const to = { col: box.col, row: box.row, col2: box.col + width - 1, row2: box.row + rows.length - 1 };
  if (box.col2 !== undefined && (to.col2 !== box.col2 || to.row2 !== box.row2)) throw new DriveParamError("bad_range", `The range has ${box.row2! - box.row + 1} rows of ${box.col2 - box.col + 1} cells and the values are ${rows.length} rows of ${width}: they must be the same, or give only the first cell.`);
  if (to.col2 > tab.columns || to.row2 > tab.rows) throw new DriveParamError("bad_range", `The tab "${tab.title}" has ${tab.rows} rows and ${tab.columns} columns, up to ${colName(tab.columns)}${tab.rows}. New rows are added with drive_append.`);
  return { tab, box: to, rows: rows.map((r) => [...r, ...Array(width - r.length).fill(null)]) };
}

/** A text a person would take for a number, with its currency or its percent sign. */
const LOOKS_A_NUMBER = /^[-+]?[$€£]?\s?\d[\d.,]*\s?[%$€£]?$/;

async function cells(token: string, file: DriveFile, p: Record<string, unknown>): Promise<any> {
  only(file, SHEET, "read its text without `tab` or `range`.");
  // What a set_cells call would change: the same cells it would write, and what each has now.
  if (p.values !== undefined) {
    const t = await target(token, file, p);
    const there = await entered(token, file.id, a1(t.tab, t.box));
    const changes = t.rows.flatMap((row, r) => row.map((after, c) => ({ cell: `${colName(t.box.col + c)}${t.box.row + r}`, after }))).filter((x) => x.after !== null)
      .map((x) => { const now = there.get(x.cell); return { cell: x.cell, before: now?.formula ?? now?.value ?? "", after: String(x.after), ...(now?.formula ? { wasFormula: true } : {}) }; });
    return { file, tab: t.tab.title, changes };
  }
  const { tabs, locale } = await sheetOf(token, file.id);
  const asked = str(p.range).trim() ? parseRange(p.range) : undefined;
  const tab = pickTab(tabs, str(p.tab).trim() || asked?.tab, file);
  const full = { col: asked?.box.col ?? 1, row: asked?.box.row ?? 1, col2: asked ? asked.box.col2 ?? asked.box.col : tab.columns, row2: asked ? asked.box.row2 ?? asked.box.row : tab.rows };
  if (full.col > tab.columns || full.row > tab.rows) throw new DriveParamError("bad_range", `The tab "${tab.title}" has ${tab.rows} rows and ${tab.columns} columns, up to ${colName(tab.columns)}${tab.rows}.`);
  const box = { ...full, col2: Math.min(full.col2, tab.columns), row2: Math.min(full.row2, tab.rows) };
  const out = await call(SHEETS, token, "get_values", { spreadsheetId: file.id, range: a1(tab, box) });
  const values: unknown[][] = Array.isArray(out?.values) ? out.values : [];
  const width = values.reduce((n, r) => Math.max(n, r.length), 0);
  // The formulas, when they are not too many to ask for. One that shows nothing is not in the
  // values, so every cell asked for is looked at, and only in a very large tab those with values.
  const formulas: Record<string, string> = {}, asText: string[] = [];
  const whole = (box.row2 - box.row + 1) * (box.col2 - box.col + 1) <= FORMULA_BOX_MAX;
  if (values.length * width <= FORMULA_CELLS_MAX && (whole || values.length)) {
    for (const [name, c] of await entered(token, file.id, a1(tab, whole ? box : { ...box, col2: box.col + width - 1, row2: box.row + values.length - 1 }))) {
      if (c.formula) formulas[name] = c.formula;
      else if (c.text && LOOKS_A_NUMBER.test(c.value ?? "")) asText.push(name);
    }
  }
  return { file, tabs, tab: tab.title, first: { col: box.col, row: box.row }, columns: Array.from({ length: width }, (_, i) => colName(box.col + i)), rows: values.map((r) => r.map((x) => String(x ?? ""))), formulas, ...(locale ? { locale } : {}), ...(asText.length ? { asText } : {}), formulasRead: values.length * width <= FORMULA_CELLS_MAX };
}

// ─── Docs ───────────────────────────────────────────────────────────────────

const readDoc = async (token: string, id: string): Promise<any> => {
  const doc = (await call(DOCS, token, "read_doc", { documentId: id }))?.content;
  if (!doc || !Array.isArray(doc.tabs) || typeof doc.revisionId !== "string") throw new GoogleMcpError("failed", "Google's Docs MCP server did not give the document in a form HydraOps knows.", 502);
  return doc;
};
const docTabs = (tabs: any[]): any[] => tabs.flatMap((t) => [t, ...docTabs(Array.isArray(t?.childTabs) ? t.childTabs : [])]);
function pickDocTab(doc: any, wanted: unknown, file: DriveFile): any {
  const tabs = docTabs(doc.tabs), name = str(wanted).trim();
  const title = (t: any) => str(t?.tabProperties?.title);
  const tab = name ? tabs.find((t) => title(t) === name) ?? tabs.find((t) => title(t).toLowerCase() === name.toLowerCase()) : tabs[0];
  if (!tab) throw new DriveParamError("no_tab", `"${file.name}" has no tab "${name.slice(0, 80)}". It has: ${tabs.slice(0, 30).map((t) => `"${title(t)}"`).join(", ")}.`);
  return tab;
}
/** The text of every paragraph of a tab: its body, its tables, its headers, footers and footnotes. */
function paragraphs(node: any, out: string[] = []): string[] {
  if (Array.isArray(node)) { for (const x of node) paragraphs(x, out); return out; }
  if (!node || typeof node !== "object") return out;
  if (Array.isArray(node.paragraph?.elements)) { out.push(node.paragraph.elements.map((e: any) => str(e?.textRun?.content) || "￼").join("").replace(/\n$/, "")); return out; }
  for (const v of Object.values(node)) if (v && typeof v === "object") paragraphs(v, out);
  return out;
}
/** How many times a text is in some paragraphs, and the first ones with what is around them. */
function find(parts: string[], text: string): { count: number; samples: { before: string; after: string }[] } {
  let count = 0;
  const samples: { before: string; after: string }[] = [];
  for (const part of parts) {
    for (let i = part.indexOf(text); i >= 0; i = part.indexOf(text, i + text.length)) {
      count++;
      if (samples.length < 20) samples.push({ before: part.slice(Math.max(0, i - 60), i), after: part.slice(i + text.length, i + text.length + 60) });
    }
  }
  return { count, samples };
}
function sought(v: unknown): string {
  const text = str(v);
  if (!text.trim()) throw new DriveParamError("bad_find", "Say in `find` the text to replace.");
  if (/[\r\n]/.test(text)) throw new DriveParamError("bad_find", "`find` is within one paragraph: Google does not look for a text that goes over several.");
  return text;
}
const docPart = (doc: any, p: Record<string, unknown>, file: DriveFile): { tabIds?: string[]; parts: string[] } => {
  if (!str(p.tab).trim()) return { parts: paragraphs(docTabs(doc.tabs).map((t) => t?.documentTab)) };
  const tab = pickDocTab(doc, p.tab, file);
  return { tabIds: [str(tab?.tabProperties?.tabId)], parts: paragraphs(tab?.documentTab) };
};
const NOT_THERE = (file: DriveFile, text: string) => new DriveParamError("text_not_found", `"${text.slice(0, 100)}" is not in "${file.name}" as written: read the document and copy the text exactly, capitals included, from within one paragraph.`);

/** Runs a change on the document as it was just read; someone else's change in between means reading it again. */
async function onLatest(token: string, id: string, change: (doc: any) => { requests: any[]; result: (out: any) => any }, answer?: GoogleAnswer): Promise<any> {
  for (let turn = 1; ; turn++) {
    const doc = await readDoc(token, id);
    const { requests, result } = change(doc);
    try { return result(await call(DOCS, token, "update_doc", { documentId: id, requests, writeControl: { requiredRevisionId: doc.revisionId } }, answer)); }
    catch (e) { if (turn >= 3 || !(e instanceof GoogleMcpError) || !/revision/i.test(e.message)) throw e; }
  }
}

/**
 * Text as paragraphs of a document: of Markdown, its headings, lists and bold become Google's
 * own; the rest stays as written. An image stays its text too, so Google fetches nothing.
 */
export function toParagraphs(markdown: string): { text: string; heading?: number; list?: "bullet" | "number"; bold: [number, number][] }[] {
  const lines = markdown.replace(/\r\n?/g, "\n").replace(/^\n+|\s+$/g, "").replace(/\n{3,}/g, "\n\n").split("\n");
  // An empty line only separates in Markdown; beside a heading or a list it would be a gap.
  const apart = (line: string | undefined) => /^\s*(#{1,6}|[-*+]|\d{1,3}[.)])\s/.test(line ?? "");
  return lines.filter((line, i) => line.trim() || !(apart(lines[i - 1]) || apart(lines[i + 1]))).map((line) => {
    const h = line.match(/^(#{1,6})\s+(.*)$/), b = h ? null : line.match(/^\s*[-*+]\s+(.*)$/), n = h || b ? null : line.match(/^\s*\d{1,3}[.)]\s+(.*)$/);
    const raw = (h ? h[2] : b ? b[1] : n ? n[1] : line).replace(/^\t+/, "");
    let text = "";
    const bold: [number, number][] = [];
    raw.split(/\*\*([^*\n]+)\*\*/).forEach((piece, i) => { if (i % 2) bold.push([text.length, text.length + piece.length]); text += piece; });
    return { text, ...(h ? { heading: h[1].length } : b ? { list: "bullet" as const } : n ? { list: "number" as const } : {}), bold };
  });
}
async function appendText(token: string, file: DriveFile, p: Record<string, unknown>, answer?: GoogleAnswer): Promise<any> {
  const parts = toParagraphs(str(p.text));
  if (!parts.some((x) => x.text.trim())) throw new DriveParamError("bad_text", "Give in `text` what to add.");
  return onLatest(token, file.id, (doc) => {
    const tab = pickDocTab(doc, p.tab, file);
    const last = (tab?.documentTab?.body?.content ?? []).at(-1);
    const end = Number(last?.endIndex);
    if (!Number.isInteger(end) || end < 2) throw new GoogleMcpError("failed", `The end of "${file.name}" could not be found.`, 502);
    const tabId = str(tab?.tabProperties?.tabId) || undefined;
    // On a line of its own, unless the document already ends in an empty one.
    const lead = end - Number(last?.startIndex) > 1 ? "\n" : "";
    const at = end - 1, start = at + lead.length;
    const text = parts.map((x) => x.text).join("\n");
    const range = (a: number, b: number) => ({ startIndex: a, endIndex: b, ...(tabId ? { tabId } : {}) });
    const all = range(start, start + text.length);
    const requests: any[] = [
      { insertText: { location: { index: at, ...(tabId ? { tabId } : {}) }, text: lead + text } },
      // What is new does not take the look of what was last: its bold, its list, its heading.
      { updateTextStyle: { range: all, textStyle: {}, fields: "bold,italic,underline,strikethrough,link,foregroundColor,backgroundColor,fontSize" } },
      { deleteParagraphBullets: { range: all } },
      { updateParagraphStyle: { range: all, paragraphStyle: { namedStyleType: "NORMAL_TEXT" }, fields: "namedStyleType" } },
    ];
    let pos = start;
    const lists: { kind: string; from: number; to: number }[] = [];
    for (const x of parts) {
      const to = pos + x.text.length;
      if (x.heading && x.text) requests.push({ updateParagraphStyle: { range: range(pos, to), paragraphStyle: { namedStyleType: `HEADING_${x.heading}` }, fields: "namedStyleType" } });
      for (const [a, b] of x.bold) requests.push({ updateTextStyle: { range: range(pos + a, pos + b), textStyle: { bold: true }, fields: "bold" } });
      const open = lists.at(-1);
      if (x.list && x.text) { if (open && open.kind === x.list && open.to + 1 === pos) open.to = to; else lists.push({ kind: x.list, from: pos, to }); }
      pos = to + 1;
    }
    for (const l of lists) requests.push({ createParagraphBullets: { range: range(l.from, l.to), bulletPreset: l.kind === "bullet" ? "BULLET_DISC_CIRCLE_SQUARE" : "NUMBERED_DECIMAL_ALPHA_ROMAN" } });
    return { requests, result: () => ({ file, ...(docTabs(doc.tabs).length > 1 ? { tab: str(tab?.tabProperties?.title) } : {}), characters: text.length }) };
  }, answer);
}

// ─── The operations ─────────────────────────────────────────────────────────

export async function editRead(token: string, op: EditReadOp, p: Record<string, unknown>): Promise<any> {
  const file = await editable(token, p.id);
  if (op === "cells") return cells(token, file, p);
  only(file, DOC, "its cells are changed with `range` and `values`, not with `find`.");
  const text = sought(p.find);
  const found = find(docPart(await readDoc(token, file.id), p, file).parts, text);
  if (!found.count) throw NOT_THERE(file, text);
  return { file, ...found };
}

export async function editWrite(token: string, op: EditWriteOp, p: Record<string, unknown>, me: string, answer?: GoogleAnswer): Promise<any> {
  const file = await editable(token, p.id);
  if (op === "append") {
    const rows = p.rows !== undefined;
    only(file, rows ? SHEET : DOC, rows ? "add to it with `text`." : "add to it with `rows`.");
    // Added where only the user sees it, it asks for nobody's approval; where others do, they would read it.
    if (p.shared !== true) {
      const others = await othersWith(token, file.id, me);
      if (!others || others.length) throw new DriveParamError("shared_file", `"${file.name}" is ${others ? `shared with ${others.slice(0, 10).join(", ")}${others.length > 10 ? ` and ${others.length - 10} more` : ""}` : "a file whose list of people Google does not show"}: what is added is seen by others too, so it waits for the user's approval. Call drive_append again with the same arguments and \`shared: true\`.`);
    }
    return rows ? appendRows(token, file, p, answer) : appendText(token, file, p, answer);
  }
  if (op === "set_cells") {
    only(file, SHEET, "change it with `find` and `replace`.");
    const t = await target(token, file, p);
    const values = t.rows.map((r) => r.map((c) => asCell(c, p.formulas === true)));
    await call(SHEETS, token, "update_values", { spreadsheetId: file.id, range: a1(t.tab, t.box), values }, answer);
    return { file, tab: t.tab.title, range: a1(t.tab, t.box), cells: t.rows.flat().filter((c) => c !== null).length };
  }
  only(file, DOC, "change it with `range` and `values`.");
  const text = sought(p.find);
  return onLatest(token, file.id, (doc) => {
    const { tabIds, parts } = docPart(doc, p, file);
    if (!find(parts, text).count) throw NOT_THERE(file, text);
    return {
      requests: [{ replaceAllText: { containsText: { text, matchCase: true }, replaceText: str(p.replace), ...(tabIds ? { tabsCriteria: { tabIds } } : {}) } }],
      result: (out) => ({ file, replaced: Number(out?.replies?.[0]?.api_replies?.[0]?.replaceAllText?.occurrencesChanged) || 0 }),
    };
  }, answer);
}
