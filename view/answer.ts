// The show_answer view (MCP Apps): draws the answer the server returned in
// structuredContent. Everything it shows comes from that payload; trust labels are
// the server's, never the model's. No network access, no dependencies beyond the
// ext-apps App bridge.
import { App, applyDocumentTheme, applyHostFonts, applyHostStyleVariables } from '@modelcontextprotocol/ext-apps';
import type { AnswerView, Chart } from '../src/answer.ts';
import { formatValue, type NumberFormat } from '../src/format.ts';

type Fmt = NumberFormat | undefined;
type Row = Record<string, string | number | null>;

const app = new App({ name: 'answer-view', version: '0.1.0' }, {});
const root = document.getElementById('root')!;

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const SERIES = ['var(--tl-series-1)', 'var(--tl-series-2)', 'var(--tl-series-3)', 'var(--tl-series-4)'];
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** Short axis labels: 1,250,000 → 1.3M. */
function compact(v: number, f: Fmt): string {
  const a = Math.abs(v);
  const [d, s] = a >= 1e9 ? [1e9, 'B'] : a >= 1e6 ? [1e6, 'M'] : a >= 1e4 ? [1e3, 'k'] : [1, ''];
  if (!s) return formatValue(v, { ...f, decimals: Number.isInteger(v) ? 0 : (f?.decimals ?? 1) });
  const n = v / d;
  return `${v < 0 ? '−' : ''}${f?.prefix ?? ''}${Math.abs(n).toFixed(Math.abs(n) >= 100 || Number.isInteger(n) ? 0 : 1)}${s}${f?.suffix ?? ''}`;
}

/** Round axis bounds and 3–5 ticks covering [lo, hi]. */
function niceScale(lo: number, hi: number): { min: number; max: number; ticks: number[] } {
  if (lo === hi) [lo, hi] = lo === 0 ? [0, 1] : [Math.min(0, lo), Math.max(0, hi)];
  const raw = (hi - lo) / 4;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = ([1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? 10 * mag);
  const min = Math.floor(lo / step) * step;
  const max = Math.ceil(hi / step) * step;
  const ticks: number[] = [];
  for (let t = min; t <= max + step / 2; t += step) ticks.push(Math.round(t / step) * step);
  return { min, max, ticks };
}

function legend(items: Array<[string, string, boolean?]>): string {
  if (items.length < 2) return '';
  return `<div class="legend">${items.map(([label, color, dashed]) => `<span class="key"><i class="${dashed ? 'dash' : 'sw'}" style="--c:${color}"></i>${esc(label)}</span>`).join('')}</div>`;
}

const W = 600;

function lineChart(c: Extract<Chart, { type: 'line' }>): string {
  const H = 220, L = 52, R = 64, T = 12, B = 28;
  const vals = c.rows.flatMap((r) => c.y.map((y) => num(r[y]))).filter((v): v is number => v !== null);
  const refs = c.reference_lines ?? [];
  const s = niceScale(Math.min(...vals, ...refs.map((r) => r.value)), Math.max(...vals, ...refs.map((r) => r.value)));
  const n = c.rows.length;
  const X = (i: number) => L + (n === 1 ? (W - L - R) / 2 : (i / (n - 1)) * (W - L - R));
  const Y = (v: number) => T + (1 - (v - s.min) / (s.max - s.min)) * (H - T - B);
  let svg = s.ticks.map((t) => `<line class="grid" x1="${L}" x2="${W - R}" y1="${Y(t)}" y2="${Y(t)}"/><text class="tick" x="${L - 8}" y="${Y(t) + 4}" text-anchor="end">${esc(compact(t, c.format))}</text>`).join('');
  const every = Math.max(1, Math.ceil(n / 7));
  c.rows.forEach((r, i) => {
    // Always label the last point; drop a regular label too close to it.
    if ((i % every === 0 && n - 1 - i >= every * 0.75) || i === n - 1) svg += `<text class="tick" x="${X(i)}" y="${H - 8}" text-anchor="middle">${esc(String(r[c.x] ?? ''))}</text>`;
  });
  for (const ref of refs) svg += `<line class="ref" x1="${L}" x2="${W - R}" y1="${Y(ref.value)}" y2="${Y(ref.value)}"/>`;
  const ends: Array<{ x: number; y: number; text: string }> = [];
  c.y.forEach((y, k) => {
    const color = SERIES[k]!;
    let d = '';
    let pen = false;
    c.rows.forEach((r, i) => {
      const v = num(r[y]);
      if (v === null) return void (pen = false);
      d += `${pen ? 'L' : 'M'}${X(i).toFixed(1)} ${Y(v).toFixed(1)}`;
      pen = true;
    });
    svg += `<path d="${d}" fill="none" stroke="${color}" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round"/>`;
    const last = [...c.rows.keys()].reverse().find((i) => num(c.rows[i]![y]) !== null);
    if (last !== undefined) {
      const v = num(c.rows[last]![y])!;
      svg += `<circle cx="${X(last)}" cy="${Y(v)}" r="4" fill="${color}"/>`;
      ends.push({ x: X(last) + 8, y: Y(v) + 4, text: compact(v, c.format) });
    }
  });
  // Push end labels apart so lines that finish close together stay readable.
  ends.sort((a, b) => a.y - b.y);
  for (let i = 1; i < ends.length; i++) ends[i]!.y = Math.max(ends[i]!.y, ends[i - 1]!.y + 15);
  for (const e of ends) svg += `<text class="end" x="${e.x}" y="${e.y}">${esc(e.text)}</text>`;
  const keys = legend([...c.y.map((y, k): [string, string] => [y, SERIES[k]!]), ...refs.map((r): [string, string, boolean] => [r.label, 'var(--tl-ref)', true])]);
  return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(c.y.join(', '))} by ${esc(c.x)}">${svg}</svg>${keys}`;
}

function barChart(c: Extract<Chart, { type: 'bar' }>): string {
  const refs = c.reference_lines ?? [];
  const totals = c.rows.map((r) => (c.stacked ? c.y.reduce((a, y) => a + (num(r[y]) ?? 0), 0) : Math.max(...c.y.map((y) => num(r[y]) ?? 0))));
  const lows = c.rows.map((r) => Math.min(0, ...c.y.map((y) => num(r[y]) ?? 0)));
  const s = niceScale(Math.min(0, ...lows, ...refs.map((r) => r.value)), Math.max(0, ...totals, ...refs.map((r) => r.value)));
  const keys = legend([...c.y.map((y, k): [string, string] => [y, SERIES[k]!]), ...refs.map((r): [string, string, boolean] => [r.label, 'var(--tl-ref)', true])]);
  const groups = c.stacked ? 1 : c.y.length;
  if (c.horizontal) {
    const L = 150, R = 72, rowH = 26 + (groups - 1) * 10, T = 4, H = T + c.rows.length * rowH + 22;
    const X = (v: number) => L + ((v - s.min) / (s.max - s.min)) * (W - L - R);
    let svg = s.ticks.map((t) => `<line class="grid" x1="${X(t)}" x2="${X(t)}" y1="${T}" y2="${H - 22}"/><text class="tick" x="${X(t)}" y="${H - 6}" text-anchor="middle">${esc(compact(t, c.format))}</text>`).join('');
    c.rows.forEach((r, i) => {
      const y0 = T + i * rowH;
      const name = String(r[c.x] ?? '');
      svg += `<text class="name" x="0" y="${y0 + rowH / 2 + 4}">${esc(name.length > 22 ? `${name.slice(0, 21)}…` : name)}</text>`;
      let acc = 0;
      const bh = c.stacked ? rowH - 8 : (rowH - 8) / groups;
      c.y.forEach((y, k) => {
        const v = num(r[y]) ?? 0;
        const a = c.stacked ? acc : 0;
        const x1 = X(Math.min(a, a + v)), x2 = X(Math.max(a, a + v));
        svg += `<rect x="${x1}" y="${y0 + 4 + (c.stacked ? 0 : k * bh)}" width="${Math.max(x2 - x1, 1)}" height="${bh - 1}" rx="3" fill="${SERIES[k]}"/>`;
        acc += v;
      });
      const label = c.stacked ? acc : (num(r[c.y[0]!]) ?? 0);
      svg += `<text class="end" x="${X(Math.max(0, c.stacked ? acc : Math.max(...c.y.map((y) => num(r[y]) ?? 0)))) + 6}" y="${y0 + rowH / 2 + 4}">${esc(formatValue(label, c.format))}</text>`;
    });
    for (const ref of refs) svg += `<line class="ref" x1="${X(ref.value)}" x2="${X(ref.value)}" y1="${T}" y2="${H - 22}"/>`;
    return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(c.y.join(', '))} by ${esc(c.x)}">${svg}</svg>${keys}`;
  }
  const H = 220, L = 52, R = 12, T = 18, B = 28;
  const Y = (v: number) => T + (1 - (v - s.min) / (s.max - s.min)) * (H - T - B);
  const slot = (W - L - R) / c.rows.length;
  const bw = Math.min(64, slot * 0.7) / groups;
  let svg = s.ticks.map((t) => `<line class="grid" x1="${L}" x2="${W - R}" y1="${Y(t)}" y2="${Y(t)}"/><text class="tick" x="${L - 8}" y="${Y(t) + 4}" text-anchor="end">${esc(compact(t, c.format))}</text>`).join('');
  const every = Math.max(1, Math.ceil(c.rows.length / 10));
  c.rows.forEach((r, i) => {
    const cx = L + slot * i + slot / 2;
    let acc = 0;
    c.y.forEach((y, k) => {
      const v = num(r[y]) ?? 0;
      const a = c.stacked ? acc : 0;
      const x = c.stacked ? cx - bw / 2 : cx - (bw * groups) / 2 + k * bw;
      const y1 = Y(Math.max(a, a + v)), y2 = Y(Math.min(a, a + v));
      svg += `<rect x="${x + 1}" y="${y1}" width="${bw - 2}" height="${Math.max(y2 - y1, 1)}" rx="3" fill="${SERIES[k]}"/>`;
      acc += v;
    });
    if (c.rows.length <= 8 && (c.stacked || groups === 1)) svg += `<text class="end" x="${cx}" y="${Y(Math.max(0, c.stacked ? acc : (num(r[c.y[0]!]) ?? 0))) - 6}" text-anchor="middle">${esc(compact(c.stacked ? acc : (num(r[c.y[0]!]) ?? 0), c.format))}</text>`;
    if (i % every === 0) svg += `<text class="tick" x="${cx}" y="${H - 8}" text-anchor="middle">${esc(String(r[c.x] ?? ''))}</text>`;
  });
  for (const ref of refs) svg += `<line class="ref" x1="${L}" x2="${W - R}" y1="${Y(ref.value)}" y2="${Y(ref.value)}"/>`;
  return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(c.y.join(', '))} by ${esc(c.x)}">${svg}</svg>${keys}`;
}

function figure(c: Extract<Chart, { type: 'figure' }>): string {
  let delta = '';
  if (c.compare && c.compare.value !== 0) {
    const pct = ((c.value - c.compare.value) / Math.abs(c.compare.value)) * 100;
    delta = `<span class="delta ${pct >= 0 ? 'up' : 'down'}">${pct >= 0 ? '+' : '−'}${Math.abs(pct).toFixed(1)}%</span><span class="muted">against ${esc(c.compare.label)} (${esc(formatValue(c.compare.value, c.format))})</span>`;
  }
  let spark = '';
  if (c.trend && c.trend.length > 1) {
    const lo = Math.min(...c.trend), hi = Math.max(...c.trend), w = 160, h = 40;
    const pts = c.trend.map((v, i) => `${((i / (c.trend!.length - 1)) * (w - 4) + 2).toFixed(1)},${(h - 4 - ((v - lo) / (hi - lo || 1)) * (h - 8)).toFixed(1)}`).join(' ');
    spark = `<svg class="spark" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" aria-hidden="true"><polyline points="${pts}" fill="none" stroke="var(--tl-series-1)" stroke-width="2" stroke-linejoin="round"/></svg>`;
  }
  return `<div class="figure"><div><div class="big">${esc(formatValue(c.value, c.format))}</div><div class="muted">${esc(c.label)}</div><div class="compare">${delta}</div></div>${spark}</div>`;
}

function table(columns: string[], rows: Row[], f?: Fmt): string {
  const numeric = columns.map((col) => rows.some((r) => typeof r[col] === 'number'));
  const cell = (v: Row[string] | undefined) => (typeof v === 'number' ? formatValue(v, f) : (v ?? ''));
  return `<div class="table-wrap"><table><thead><tr>${columns.map((col, i) => `<th class="${numeric[i] ? 'num' : ''}">${esc(col)}</th>`).join('')}</tr></thead><tbody>${rows
    .map((r) => `<tr>${columns.map((col, i) => `<td class="${numeric[i] ? 'num' : ''}">${esc(String(cell(r[col])))}</td>`).join('')}</tr>`)
    .join('')}</tbody></table></div>`;
}

function chart(c: Chart | null): string {
  if (!c) return '';
  if (c.type === 'line') return lineChart(c);
  if (c.type === 'bar') return barChart(c);
  if (c.type === 'figure') return figure(c);
  return table(c.columns, c.rows);
}

const ICON_OK = '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><circle cx="8" cy="8" r="7" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M5 8.2l2 2 4-4.4" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const ICON_WARN = '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M8 1.8l6.5 11.4H1.5z" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/><path d="M8 6.5v3M8 11.4v.1" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>';

const ICON_FAIL = '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><circle cx="8" cy="8" r="7" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M5.5 5.5l5 5M10.5 5.5l-5 5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>';
const BADGE_ICON = { pass: ICON_OK, warn: ICON_WARN, fail: ICON_FAIL };

const CONSERVATION = {
  holds: { icon: ICON_OK, text: 'rows accounted for' },
  violated: { icon: ICON_FAIL, text: 'rows not accounted for' },
  unverifiable: { icon: ICON_WARN, text: 'row accounting unverifiable (opaque step)' },
};
const count = (n: number) => formatValue(n);

/** The pipeline run behind the answer: its verdict, then each step's row accounting and guard badges. */
function pipeline(p: AnswerView['pipeline']): string {
  if (!p) return '';
  const steps = p.steps
    .map((s) => {
      const c = CONSERVATION[s.conservation];
      const badges = s.badges.map((b) => `<li class="badge ${b.outcome}" title="${esc(b.text ?? `${b.guard}: ${b.outcome}`)}">${BADGE_ICON[b.outcome]}<span>${esc(b.guard)}</span></li>`).join('');
      return `<li class="step"><span class="cons ${s.conservation}" title="${esc(c.text)}" aria-label="${esc(c.text)}">${c.icon}</span><span class="step-name">${esc(s.step)} <span class="muted">${esc(s.op)}</span></span><span class="rows muted">${count(s.rowsIn)} → ${count(s.rowsOut)}</span>${badges ? `<ul class="badges">${badges}</ul>` : ''}</li>`;
    })
    .join('');
  return `<section class="pipeline ${p.tone}" aria-label="Pipeline run">
    <div class="pipeline-head">${p.tone === 'ok' ? ICON_OK : p.tone === 'bad' ? ICON_FAIL : ICON_WARN}<span>${esc(p.label)}</span></div>
    <div class="muted small">${esc(p.pipeline)} · run ${esc(p.run)}${p.window ? ` · ${esc(p.window.from)} to ${esc(p.window.to)}` : ''}</div>
    ${steps ? `<details><summary class="small">Steps and guards</summary><ul class="steps">${steps}</ul></details>` : ''}
  </section>`;
}

function render(v: AnswerView): void {
  const named = v.trust.definitions.filter((d) => d.found).map((d) => d.name);
  root.innerHTML = `<article class="card">
    <header><span class="brand">${esc(v.product)}</span>${v.freshness ? `<span class="muted">${esc(v.freshness)}</span>` : ''}</header>
    <div class="body">
      <h1>${esc(v.title)}</h1>
      ${v.notices.map((n) => `<div class="notice ${n.tone}">${ICON_WARN}<span>${esc(n.text)}</span></div>`).join('')}
      <div class="chart">${chart(v.chart)}</div>
      <p class="answer">${esc(v.answerText)}</p>
      ${pipeline(v.pipeline)}
      ${v.followUps.length ? `<div class="chips">${v.followUps.map((f, i) => `<button class="chip" data-i="${i}">${esc(f)}</button>`).join('')}</div>` : ''}
    </div>
    <footer class="trust ${v.trust.level}">${v.trust.level === 'official' ? ICON_OK : ICON_WARN}<span>${esc(v.trust.label)}</span>${named.length ? '<button class="link" data-how>How it’s calculated</button>' : ''}</footer>
  </article>`;
  root.querySelectorAll<HTMLButtonElement>('.chip').forEach((b) => b.addEventListener('click', () => ask(v.followUps[Number(b.dataset['i'])]!)));
  root.querySelector('[data-how]')?.addEventListener('click', () => ask(`How is ${named.join(' and ')} calculated?`));
}

function ask(text: string): void {
  void app.sendMessage({ role: 'user', content: [{ type: 'text', text }] }).catch(() => {});
}

function pending(): void {
  root.innerHTML = '<article class="card"><div class="body"><div class="skeleton"></div><div class="skeleton short"></div></div></article>';
}

app.ontoolinput = () => pending();
app.ontoolresult = (r) => {
  const d = r.structuredContent as AnswerView | undefined;
  if (d && typeof d === 'object' && 'title' in d) render(d);
  else root.innerHTML = `<article class="card"><div class="body"><p class="answer">${esc(r.content?.map((c: { type: string; text?: string }) => (c.type === 'text' ? (c.text ?? '') : '')).join('\n') ?? '')}</p></div></article>`;
};
function hostContext(ctx: Parameters<NonNullable<typeof app.onhostcontextchanged>>[0]): void {
  if (ctx.theme) applyDocumentTheme(ctx.theme);
  if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
  if (ctx.styles?.css?.fonts) applyHostFonts(ctx.styles.css.fonts);
}
app.onhostcontextchanged = hostContext;

pending();
await app.connect();
const ctx = app.getHostContext();
if (ctx) hostContext(ctx);
