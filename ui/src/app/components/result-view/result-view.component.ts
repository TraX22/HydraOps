import { Component, Input, computed, signal } from '@angular/core';
import { DecimalPipe } from '@angular/common';
import { TranslatePipe } from '@ngx-translate/core';

// A result with a shape that a tool handed the chat (a table, a list, a chart; see
// result-views.ts in @hydraops/addons), under the reply that delivered it. It is data:
// everything is drawn here with Angular's own bindings, text is never read as markup, and
// a link opens only when it is http or https.

export type ViewCell = string | number | boolean | null;
export interface ViewTable { kind: 'table'; title?: string; columns: string[]; rows: ViewCell[][]; cut?: number }
export interface ViewList { kind: 'list'; title?: string; items: { title: string; subtitle?: string; text?: string; url?: string }[]; cut?: number }
export interface ViewChart { kind: 'chart'; title?: string; type: 'bar' | 'line'; labels: string[]; series: { name: string; values: (number | null)[] }[] }
export type ResultViewData = ViewTable | ViewList | ViewChart;

const W = 560, H = 220, PAD_L = 44, PAD_R = 8, PAD_T = 10, PAD_B = 34;
const COLORS = ['#4f46e5', '#0ea5e9', '#f59e0b', '#10b981', '#ef4444', '#a855f7'];

/** Checked again here: what reaches the template is only what each kind is made of. */
export function asResultView(v: unknown): ResultViewData | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, any>;
  const str = (x: unknown) => (typeof x === 'string' ? x : '');
  const title = str(o['title']) || undefined;
  if (o['kind'] === 'table' && Array.isArray(o['columns']) && Array.isArray(o['rows'])) {
    const columns = o['columns'].map(str);
    const rows = o['rows'].filter(Array.isArray).map((r: unknown[]) => columns.map((_: string, i: number) => {
      const c = r[i]; return typeof c === 'string' || typeof c === 'number' || typeof c === 'boolean' ? c : null;
    }));
    return { kind: 'table', title, columns, rows, cut: typeof o['cut'] === 'number' ? o['cut'] : undefined };
  }
  if (o['kind'] === 'list' && Array.isArray(o['items'])) {
    const items = o['items'].filter((i: any) => i && typeof i.title === 'string').map((i: any) => ({
      title: i.title, subtitle: str(i.subtitle) || undefined, text: str(i.text) || undefined,
      url: typeof i.url === 'string' && /^https?:\/\//i.test(i.url) ? i.url : undefined,
    }));
    return { kind: 'list', title, items, cut: typeof o['cut'] === 'number' ? o['cut'] : undefined };
  }
  if (o['kind'] === 'chart' && Array.isArray(o['labels']) && Array.isArray(o['series'])) {
    const labels = o['labels'].map(str);
    const series = o['series'].filter((s: any) => s && Array.isArray(s.values)).slice(0, COLORS.length).map((s: any) => ({
      name: str(s.name), values: labels.map((_: string, i: number) => (typeof s.values[i] === 'number' && Number.isFinite(s.values[i]) ? s.values[i] : null)),
    }));
    return { kind: 'chart', title, type: o['type'] === 'line' ? 'line' : 'bar', labels, series };
  }
  return null;
}

interface ChartGeometry {
  ticks: { y: number; v: number }[];
  bars: { x: number; y: number; w: number; h: number; color: string; tip: string }[];
  lines: { color: string; points: string; dots: { x: number; y: number; tip: string }[] }[];
  xLabels: { text: string; x: number }[];
  legend: { name: string; color: string }[];
}

@Component({
  selector: 'app-result-view',
  standalone: true,
  imports: [TranslatePipe, DecimalPipe],
  template: `
    <div class="rv" [attr.data-kind]="view.kind">
      @if (view.title) { <div class="rv-title">{{ view.title }}</div> }
      @switch (view.kind) {
        @case ('table') {
          <div class="rv-table-wrap">
            <table class="rv-table">
              <thead><tr>@for (c of table().columns; track $index) { <th [class.num]="numericColumns()[$index]">{{ c }}</th> }</tr></thead>
              <tbody>
                @for (r of table().rows; track $index) {
                  <tr>@for (c of r; track $index) { <td [class.num]="isNum(c)">{{ shown(c) }}</td> }</tr>
                }
              </tbody>
            </table>
          </div>
          @if (table().cut) { <div class="rv-cut">{{ 'chat.resultView.moreRows' | translate:{ n: table().cut } }}</div> }
        }
        @case ('list') {
          <ul class="rv-list">
            @for (it of list().items; track $index) {
              <li>
                <div class="rv-item-title">
                  @if (it.url) { <a [href]="it.url" target="_blank" rel="noopener noreferrer">{{ it.title }}</a> } @else { {{ it.title }} }
                </div>
                @if (it.subtitle) { <div class="rv-item-sub">{{ it.subtitle }}</div> }
                @if (it.text) { <div class="rv-item-text">{{ it.text }}</div> }
              </li>
            }
          </ul>
          @if (list().cut) { <div class="rv-cut">{{ 'chat.resultView.moreItems' | translate:{ n: list().cut } }}</div> }
        }
        @case ('chart') {
          <svg class="rv-chart" [attr.viewBox]="'0 0 ' + W + ' ' + H" role="img" [attr.aria-label]="view.title || ('chat.resultView.chart' | translate)">
            @for (t of chart().ticks; track $index) {
              <line [attr.x1]="PAD_L" [attr.x2]="W - PAD_R" [attr.y1]="t.y" [attr.y2]="t.y" class="grid" />
              <text [attr.x]="PAD_L - 6" [attr.y]="t.y + 4" text-anchor="end" class="axis">{{ t.v | number:'1.0-2' }}</text>
            }
            @for (b of chart().bars; track $index) {
              <rect [attr.x]="b.x" [attr.y]="b.y" [attr.width]="b.w" [attr.height]="b.h" [attr.fill]="b.color"><title>{{ b.tip }}</title></rect>
            }
            @for (l of chart().lines; track $index) {
              <polyline [attr.points]="l.points" fill="none" [attr.stroke]="l.color" stroke-width="2" />
              @for (p of l.dots; track $index) { <circle [attr.cx]="p.x" [attr.cy]="p.y" r="3" [attr.fill]="l.color"><title>{{ p.tip }}</title></circle> }
            }
            @for (x of chart().xLabels; track $index) {
              <text [attr.x]="x.x" [attr.y]="H - PAD_B + 16" text-anchor="middle" class="axis">{{ x.text }}</text>
            }
          </svg>
          @if (chart().legend.length > 1) {
            <div class="rv-legend">@for (s of chart().legend; track $index) { <span><i [style.background]="s.color"></i>{{ s.name }}</span> }</div>
          }
        }
      }
    </div>
  `,
  styles: [`
    :host { display: block; }
    .rv { margin-top: 8px; width: 560px; max-width: 100%; border: 1px solid var(--border-color); border-radius: var(--radius-md); background: var(--bg-secondary, transparent); padding: 10px 12px; }
    .rv-title { font-weight: 600; font-size: 13px; margin-bottom: 6px; }
    .rv-table-wrap { overflow: auto; max-height: 360px; }
    .rv-table { border-collapse: collapse; width: 100%; font-size: 12.5px; }
    .rv-table th, .rv-table td { text-align: left; padding: 4px 8px; border-bottom: 1px solid var(--border-color); vertical-align: top; }
    .rv-table th { position: sticky; top: 0; background: var(--bg-primary, #fff); font-weight: 600; }
    .rv-table td.num, .rv-table th.num { text-align: right; font-variant-numeric: tabular-nums; }
    .rv-item-title a { color: var(--accent, #4f46e5); text-decoration: underline; text-underline-offset: 2px; }
    .rv-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 8px; }
    .rv-item-title { font-weight: 500; font-size: 13px; overflow-wrap: anywhere; }
    .rv-item-sub { font-size: 12px; color: var(--text-secondary); }
    .rv-item-text { font-size: 12.5px; white-space: pre-line; margin-top: 2px; }
    .rv-cut { font-size: 12px; color: var(--text-secondary); margin-top: 6px; }
    .rv-chart { width: 100%; height: auto; display: block; }
    .rv-chart .grid { stroke: var(--border-color); stroke-width: 1; }
    .rv-chart .axis { font-size: 10px; fill: var(--text-secondary, #666); }
    .rv-legend { display: flex; flex-wrap: wrap; gap: 10px; font-size: 12px; margin-top: 4px; }
    .rv-legend i { display: inline-block; width: 10px; height: 10px; border-radius: 2px; margin-right: 4px; vertical-align: -1px; }
  `],
})
export class ResultViewComponent {
  @Input({ required: true }) set data(v: ResultViewData) { this.v.set(v); }
  get view(): ResultViewData { return this.v()!; }
  private v = signal<ResultViewData | null>(null);
  readonly W = W; readonly H = H; readonly PAD_L = PAD_L; readonly PAD_R = PAD_R; readonly PAD_B = PAD_B;

  table = computed(() => this.v() as ViewTable);
  /** A column whose cells are all numbers (or empty) is aligned to the right, its header too. */
  numericColumns = computed(() => {
    const t = this.v() as ViewTable;
    if (!t || t.kind !== 'table') return [] as boolean[];
    return t.columns.map((_, i) => t.rows.some((r) => typeof r[i] === 'number') && t.rows.every((r) => r[i] === null || typeof r[i] === 'number'));
  });
  list = computed(() => this.v() as ViewList);

  isNum(c: ViewCell): boolean { return typeof c === 'number'; }
  shown(c: ViewCell): string {
    if (c === null) return '';
    if (typeof c === 'boolean') return c ? '✓' : '✗';
    if (typeof c === 'number') return Number.isInteger(c) ? c.toLocaleString() : c.toLocaleString(undefined, { maximumFractionDigits: 4 });
    return c;
  }

  /** The chart's geometry, from its numbers: a zero line, a few ticks, bars or lines. */
  chart = computed((): ChartGeometry => {
    const c = this.v() as ViewChart;
    const empty: ChartGeometry = { ticks: [], bars: [], lines: [], xLabels: [], legend: [] };
    if (!c || c.kind !== 'chart') return empty;
    const all = c.series.flatMap((s) => s.values).filter((x): x is number => x !== null);
    let lo = Math.min(0, ...all), hi = Math.max(0, ...all);
    if (lo === hi) hi = lo + 1;
    // Round ticks: a step of 1, 2 or 5 times a power of ten, about four of them.
    const raw = (hi - lo) / 4, mag = Math.pow(10, Math.floor(Math.log10(raw)));
    const step = [1, 2, 5, 10].map((m) => m * mag).find((x) => x >= raw) ?? 10 * mag;
    lo = Math.floor(lo / step) * step; hi = Math.ceil(hi / step) * step;
    const plotW = W - PAD_L - PAD_R, plotH = H - PAD_T - PAD_B;
    const y = (v: number) => PAD_T + (hi - v) / (hi - lo) * plotH;
    const n = c.labels.length, slot = plotW / n;
    const count = Math.round((hi - lo) / step);
    const ticks = Array.from({ length: count + 1 }, (_, i) => { const v = lo + step * i; return { v: Math.round(v * 1e6) / 1e6, y: y(v) }; });
    const legend = c.series.map((s, i) => ({ name: s.name, color: COLORS[i % COLORS.length] }));
    const every = Math.ceil(n / 12);
    const xLabels = c.labels.map((t, i) => ({ text: t.length > 10 ? t.slice(0, 9) + '…' : t, x: PAD_L + slot * (i + 0.5) })).filter((_, i) => i % every === 0);
    if (c.type === 'bar') {
      const k = c.series.length, bw = Math.max(2, (slot * 0.8) / k);
      const bars: ChartGeometry['bars'] = [];
      c.series.forEach((s, si) => s.values.forEach((v, i) => {
        if (v === null) return;
        bars.push({
          x: PAD_L + slot * i + slot * 0.1 + bw * si, w: Math.max(1, bw - 1),
          y: Math.min(y(v), y(0)), h: Math.max(1, Math.abs(y(v) - y(0))),
          color: COLORS[si % COLORS.length], tip: `${s.name} · ${c.labels[i]}: ${v}`,
        });
      }));
      return { ...empty, ticks, bars, xLabels, legend };
    }
    const lines = c.series.map((s, si) => {
      const dots = s.values.map((v, i) => v === null ? null : { x: PAD_L + slot * (i + 0.5), y: y(v), tip: `${s.name} · ${c.labels[i]}: ${v}` }).filter((d): d is NonNullable<typeof d> => !!d);
      return { color: COLORS[si % COLORS.length], points: dots.map((d) => `${d.x},${d.y}`).join(' '), dots };
    });
    return { ...empty, ticks, lines, xLabels, legend };
  });
}
