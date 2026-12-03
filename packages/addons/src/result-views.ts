/**
 * result-views.ts — results with a shape, shown to the user under the agent's answer.
 *
 * A tool returns text to the model, as always. When what it found is better seen than read
 * (rows of data, a few items with a link each, numbers over time), it can also hand the
 * chat a view with `context.addResultView(view)`:
 *
 *   { kind: "table", title?, columns: ["Name", "Price"], rows: [["Tea", 3.5], …] }
 *   { kind: "list",  title?, items: [{ title, subtitle?, text?, url? }, …] }
 *   { kind: "chart", title?, type: "bar" | "line", labels: ["Mon", …], series: [{ name, values: [3, …] }] }
 *
 * The chat draws it with HydraOps' own components: a view is data, never markup, and no
 * code of the add-on runs in the browser. A link is kept only when it is http or https.
 * What does not fit is refused with the reason, so the add-on's author sees it while
 * writing the tool; what is too long is cut, and the view says so.
 */

export type ResultCell = string | number | boolean | null;

export interface ResultTableView { kind: 'table'; title?: string; columns: string[]; rows: ResultCell[][]; cut?: number }
export interface ResultListItem { title: string; subtitle?: string; text?: string; url?: string }
export interface ResultListView { kind: 'list'; title?: string; items: ResultListItem[]; cut?: number }
export interface ResultChartSeries { name: string; values: (number | null)[] }
export interface ResultChartView { kind: 'chart'; title?: string; type: 'bar' | 'line'; labels: string[]; series: ResultChartSeries[] }
export type ResultView = ResultTableView | ResultListView | ResultChartView;

export const RESULT_VIEW_LIMITS = {
  viewsPerTask: 6,
  columns: 12, rows: 200, cell: 300,
  items: 50, itemTitle: 200, itemText: 600,
  labels: 60, series: 6,
  title: 120,
};

const L = RESULT_VIEW_LIMITS;
// Control characters out (a cell is one line of text); tabs and newlines become spaces.
const text = (v: unknown, max: number): string => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) : '');
const longText = (v: unknown, max: number): string => (typeof v === 'string' ? v.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000b-\u001f\u007f]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim().slice(0, max) : '');
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** Only a web address is a link: http or https, with a host. */
export function safeUrl(v: unknown): string | undefined {
  if (typeof v !== 'string' || v.length > 2000) return undefined;
  try {
    const u = new URL(v.trim());
    return (u.protocol === 'https:' || u.protocol === 'http:') && u.hostname ? u.href : undefined;
  } catch { return undefined; }
}

function cell(v: unknown): ResultCell {
  if (v === null || v === undefined) return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'boolean') return v;
  if (typeof v === 'string') return text(v, L.cell);
  // An object or a list in a cell is shown as its JSON, cut.
  try { return text(JSON.stringify(v), L.cell); } catch { return null; }
}

/** A view as a tool handed it, checked and tidied; or why it cannot be shown. */
export function resultView(raw: unknown): { view: ResultView } | { error: string } {
  if (!isObj(raw)) return { error: 'a view is an object with its "kind": table, list or chart' };
  const title = text(raw.title, L.title);
  const head = title ? { title } : {};
  switch (raw.kind) {
    case 'table': {
      if (!Array.isArray(raw.columns) || !raw.columns.length) return { error: 'a table needs "columns": the names of its columns' };
      if (raw.columns.length > L.columns) return { error: `a table has at most ${L.columns} columns` };
      const columns = raw.columns.map((c) => text(typeof c === 'number' ? String(c) : c, 60));
      if (columns.some((c) => !c)) return { error: 'every column needs a name' };
      if (!Array.isArray(raw.rows)) return { error: 'a table needs "rows": a list of rows, each a list of cells' };
      if (raw.rows.some((r) => !Array.isArray(r))) return { error: 'each row is a list of cells, in the order of the columns' };
      const rows = (raw.rows as unknown[][]).slice(0, L.rows).map((r) => columns.map((_, i) => cell(r[i])));
      const cut = raw.rows.length - rows.length;
      return { view: { kind: 'table', ...head, columns, rows, ...(cut > 0 ? { cut } : {}) } };
    }
    case 'list': {
      if (!Array.isArray(raw.items)) return { error: 'a list needs "items": each one with at least a "title"' };
      const items: ResultListItem[] = [];
      for (const it of raw.items.slice(0, L.items)) {
        if (!isObj(it)) return { error: 'each item of a list is an object with a "title"' };
        const t = text(it.title, L.itemTitle);
        if (!t) return { error: 'each item of a list needs a "title"' };
        const subtitle = text(it.subtitle, L.itemTitle);
        const body = longText(it.text, L.itemText);
        const url = safeUrl(it.url);
        items.push({ title: t, ...(subtitle ? { subtitle } : {}), ...(body ? { text: body } : {}), ...(url ? { url } : {}) });
      }
      const cut = raw.items.length - items.length;
      return { view: { kind: 'list', ...head, items, ...(cut > 0 ? { cut } : {}) } };
    }
    case 'chart': {
      const type = raw.type === 'line' ? 'line' : raw.type === 'bar' || raw.type === undefined ? 'bar' : null;
      if (!type) return { error: 'a chart\'s "type" is bar or line' };
      if (!Array.isArray(raw.labels) || !raw.labels.length) return { error: 'a chart needs "labels": the name of each point (a day, a month, an item)' };
      if (raw.labels.length > L.labels) return { error: `a chart has at most ${L.labels} labels` };
      const labels = raw.labels.map((x) => text(typeof x === 'number' ? String(x) : x, 40));
      if (!Array.isArray(raw.series) || !raw.series.length) return { error: 'a chart needs "series": each with a "name" and its "values"' };
      if (raw.series.length > L.series) return { error: `a chart has at most ${L.series} series` };
      const series: ResultChartSeries[] = [];
      for (const s of raw.series) {
        if (!isObj(s) || !Array.isArray(s.values)) return { error: 'each series has a "name" and "values", one number per label' };
        if (s.values.length !== labels.length) return { error: `each series has one value per label: ${labels.length}` };
        const values = s.values.map((v) => (typeof v === 'number' && Number.isFinite(v) ? v : null));
        if (values.every((v) => v === null)) return { error: 'a series needs at least one number' };
        series.push({ name: text(s.name, 60) || `Series ${series.length + 1}`, values });
      }
      return { view: { kind: 'chart', ...head, type, labels, series } };
    }
    default:
      return { error: 'a view\'s "kind" is table, list or chart' };
  }
}

/** The views of one task, in the order the tools handed them. */
export function createResultViews(): { add: (raw: unknown) => void; list: () => ResultView[] } {
  const views: ResultView[] = [];
  return {
    add(raw) {
      const r = resultView(raw);
      // Thrown, so the tool's author sees why while writing it; the agent reads the error as the tool's result.
      if ('error' in r) throw new Error(`addResultView: ${r.error}`);
      if (views.length >= L.viewsPerTask) throw new Error(`addResultView: a task shows at most ${L.viewsPerTask} views`);
      views.push(r.view);
    },
    list: () => views.map((v) => JSON.parse(JSON.stringify(v))),
  };
}
