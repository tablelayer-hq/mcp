import { z } from 'zod';
import { ApiError, type Client } from '@ctx/sdk';
import { formatValue, type NumberFormat } from './format.ts';
import { summarize, type PipelineSummary } from './pipeline.ts';
import { PipelineRunLedger } from './protocol/pipeline.ts';

export { formatValue };

// show_answer (docs: "show_answer: answer views"): the agent has already run the query
// through the customer's own warehouse connector; this tool turns its answer into a
// view plus a complete plain-text answer. Trust claims (official, draft, withheld) are
// looked up here by definition slug and never taken from the model.

const Cell = z.union([z.string(), z.number(), z.null()]);
const Rows = z.array(z.record(z.string(), Cell)).min(1).max(500);
const Format = z
  .object({
    prefix: z.string().max(4).optional().describe("Before the number, e.g. '€' or '$'"),
    suffix: z.string().max(6).optional().describe("After the number, e.g. '%' or ' orders'"),
    decimals: z.number().int().min(0).max(3).optional(),
  })
  .optional();
const RefLine = z.object({ value: z.number(), label: z.string().min(1).max(60) });

const LineChart = z.object({
  type: z.literal('line'),
  x: z.string().describe('Column for the x axis, in order (dates or periods as text)'),
  y: z.array(z.string()).min(1).max(4).describe('Numeric columns, one line each'),
  rows: Rows,
  format: Format,
  reference_lines: z.array(RefLine).max(3).optional().describe('Targets or thresholds'),
});
const BarChart = z.object({
  type: z.literal('bar'),
  x: z.string().describe('Column naming each bar or group'),
  y: z.array(z.string()).min(1).max(4).describe('Numeric columns; several = grouped bars'),
  rows: Rows,
  format: Format,
  horizontal: z.boolean().optional().describe('Use for long names or ranked lists'),
  stacked: z.boolean().optional().describe('Only when the y columns add up to a whole'),
  reference_lines: z.array(RefLine).max(3).optional(),
});
const FigureChart = z.object({
  type: z.literal('figure'),
  value: z.number(),
  label: z.string().min(1).max(80),
  format: Format,
  compare: z.object({ value: z.number(), label: z.string().min(1).max(60) }).optional().describe('e.g. last month or the target'),
  trend: z.array(z.number()).max(60).optional().describe('Recent values, oldest first, drawn as a small line'),
});
const TableChart = z.object({
  type: z.literal('table'),
  columns: z.array(z.string()).min(1).max(8),
  rows: Rows,
});

export const Chart = z.discriminatedUnion('type', [LineChart, BarChart, FigureChart, TableChart]);
export type Chart = z.infer<typeof Chart>;

export const NoticeKind = z.enum(['small_sample', 'partial', 'stale', 'outside_source', 'quality_check']);

export const showAnswerShape = {
  question: z.string().min(1).max(2000).describe("The user's question, in their words"),
  title: z.string().min(1).max(200).describe('What the chart shows, e.g. "Net revenue per day, December so far"'),
  answer_text: z.string().min(1).max(4000).describe('The answer in plain words, with the key numbers. Also returned as text for clients without views.'),
  definitions: z.array(z.string().min(1)).max(10).optional().describe('Slugs of the definitions the query used (from get_context). The view states their status; do not describe it yourself.'),
  freshness: z.string().max(80).optional().describe('How current the data is, e.g. "Data to 10 Dec, 23:00"'),
  chart: Chart.optional(),
  notices: z
    .array(z.object({ kind: NoticeKind, text: z.string().min(1).max(240) }))
    .max(3)
    .optional()
    .describe('Caveats you saw in the data: few rows, missing days, outside figures, duplicates'),
  follow_ups: z.array(z.string().min(1).max(60)).max(3).optional().describe('Up to 3 short follow-up questions'),
  pipeline_run: PipelineRunLedger.optional().describe('The run ledger, when the answer came from a metric pipeline (run_pipeline returns it). The view shows its guard badges; counts only, never rows.'),
};
export type ShowAnswerArgs = z.infer<z.ZodObject<typeof showAnswerShape>>;

export const SHOW_ANSWER_DESCRIPTION = [
  'Show a data answer as a chart, figure or table in the conversation, with its official definition and freshness.',
  'Call it after you have run the query and know the answer. Pick the chart by the question:',
  'a trend over time → line; comparing a few items → bar (horizontal for long names or rankings); one number → figure; a list to read → table.',
  'Pass the definition slugs the query used; never state trust yourself. Keep rows to what the chart needs.',
  'When the answer came from a metric pipeline, pass its run ledger as pipeline_run.',
].join(' ');

export type TrustLevel = 'official' | 'mixed' | 'unofficial' | 'withheld' | 'none';
export interface DefinitionTrust {
  slug: string;
  name: string;
  status: string;
  health: string;
  version: number | null;
  owner: string | null;
  found: boolean;
  withheld: boolean;
}
export interface Notice {
  tone: 'neutral' | 'warn' | 'bad';
  text: string;
}
export interface AnswerView {
  product: string;
  question: string;
  title: string;
  answerText: string;
  freshness: string | null;
  chart: Chart | null;
  trust: { level: TrustLevel; label: string; definitions: DefinitionTrust[] };
  notices: Notice[];
  followUps: string[];
  pipeline: PipelineSummary | null;
}

/** Checks the chart's column references against its rows; returns a readable problem or null. */
export function chartProblem(chart: Chart): string | null {
  if (chart.type === 'figure') return null;
  const cols = new Set(chart.rows.flatMap((r) => Object.keys(r)));
  const wanted = chart.type === 'table' ? chart.columns : [chart.x, ...chart.y];
  const missing = wanted.filter((c) => !cols.has(c));
  if (missing.length) return `chart refers to ${missing.map((m) => `"${m}"`).join(', ')}, which no row has. Columns in the rows: ${[...cols].join(', ')}.`;
  if (chart.type !== 'table') {
    for (const y of chart.y) {
      if (!chart.rows.some((r) => typeof r[y] === 'number')) return `chart column "${y}" has no numbers; y columns must be numeric.`;
    }
  }
  return null;
}

const str = (v: unknown, d = ''): string => (typeof v === 'string' && v ? v : d);

async function lookup(client: Client, slug: string): Promise<DefinitionTrust> {
  try {
    const d = await client.getDefinition(slug);
    const def = (d['definition'] ?? {}) as Record<string, unknown>;
    const versions = (d['versions'] as Array<{ version: number; body: Record<string, unknown> }> | undefined) ?? [];
    const version = (def['currentVersion'] as number | null | undefined) ?? (def['latestVersion'] as number | undefined) ?? null;
    const body = versions.find((v) => v.version === version)?.body ?? {};
    const status = str(def['status'], 'unknown');
    const health = str(def['health'], 'unknown');
    return {
      slug,
      name: str(body['name'], str(def['name'], slug)),
      status,
      health,
      version,
      owner: str(def['owner'], str(body['owner'])) || null,
      found: true,
      withheld: status === 'withheld' || health === 'withheld' || def['withheld'] === true,
    };
  } catch (err) {
    if (err instanceof ApiError && err.code === 'not_found') return { slug, name: slug, status: 'unknown', health: 'unknown', version: null, owner: null, found: false, withheld: false };
    throw err;
  }
}

const list = (names: string[]) => (names.length <= 1 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);

export function trustOf(defs: DefinitionTrust[]): AnswerView['trust'] {
  const withheld = defs.filter((d) => d.withheld);
  const official = defs.filter((d) => d.found && !d.withheld && d.status === 'certified');
  const other = defs.filter((d) => !d.withheld && !(d.found && d.status === 'certified'));
  const owners = [...new Set(official.map((d) => d.owner).filter((o): o is string => Boolean(o)))];
  if (defs.length === 0) return { level: 'none', label: 'No official definition was used', definitions: defs };
  if (withheld.length) return { level: 'withheld', label: `${list(withheld.map((d) => d.name))} can’t be answered reliably yet`, definitions: defs };
  if (other.length === 0) {
    const noun = official.length === 1 ? 'definition' : 'definitions';
    return { level: 'official', label: `Official ${noun} of ${list(official.map((d) => d.name))}${owners.length ? ` · ${owners.join(', ')}` : ''}`, definitions: defs };
  }
  const label = other.map((d) => (d.found ? `${d.name} is ${d.status === 'unknown' ? 'not certified' : d.status}` : `no official definition of ${d.slug}`)).join('; ');
  return { level: official.length ? 'mixed' : 'unofficial', label: label.charAt(0).toUpperCase() + label.slice(1), definitions: defs };
}

const TONE: Record<z.infer<typeof NoticeKind>, Notice['tone']> = { small_sample: 'warn', partial: 'warn', stale: 'warn', outside_source: 'neutral', quality_check: 'warn' };

/**
 * `executorOf` tells whether this server ran the ledger's pipeline (runner) or the agent
 * passed in a ledger of its own (agent, labelled self-reported).
 */
export async function buildAnswer(client: Client, a: ShowAnswerArgs, product: string, executorOf: (ledger: NonNullable<ShowAnswerArgs['pipeline_run']>) => 'runner' | 'agent' = () => 'agent'): Promise<AnswerView> {
  const slugs = [...new Set(a.definitions ?? [])];
  const defs = await Promise.all(slugs.map((s) => lookup(client, s)));
  const trust = trustOf(defs);
  const notices: Notice[] = (a.notices ?? []).map((n) => ({ tone: TONE[n.kind], text: n.text }));
  if (trust.level === 'withheld') notices.unshift({ tone: 'bad', text: `${trust.label}: its definition is under review, so no chart is shown.` });
  const pipeline = a.pipeline_run ? summarize(a.pipeline_run, executorOf(a.pipeline_run)) : null;
  if (pipeline?.status === 'failed') notices.unshift({ tone: 'bad', text: `${pipeline.label}. No chart is shown.` });
  return {
    product,
    question: a.question,
    title: a.title,
    answerText: a.answer_text,
    freshness: a.freshness ?? null,
    chart: trust.level === 'withheld' || pipeline?.status === 'failed' ? null : (a.chart ?? null),
    trust,
    notices,
    followUps: a.follow_ups ?? [],
    pipeline,
  };
}

const cellText = (v: string | number | null | undefined, f?: NumberFormat) => (typeof v === 'number' ? formatValue(v, f) : (v ?? ''));
const esc = (s: string) => s.replace(/\|/g, '\\|').replace(/\n/g, ' ');

/** The complete answer as text: what clients without views show, and what the model reads. */
export function answerText(v: AnswerView): string {
  const out = [v.answerText];
  for (const n of v.notices) out.push(`Note: ${n.text}`);
  const c = v.chart;
  if (c && c.type !== 'figure') {
    const cols = c.type === 'table' ? c.columns : [c.x, ...c.y];
    const fmt = c.type === 'table' ? undefined : c.format;
    const shown = c.rows.slice(0, 12);
    out.push(
      [`| ${cols.map(esc).join(' | ')} |`, `| ${cols.map(() => '---').join(' | ')} |`, ...shown.map((r) => `| ${cols.map((col, i) => esc(String(cellText(r[col], i === 0 ? undefined : fmt)))).join(' | ')} |`)].join('\n') +
        (c.rows.length > shown.length ? `\n(${c.rows.length - shown.length} more rows)` : ''),
    );
  }
  if (v.pipeline && v.pipeline.status !== 'failed') out.push(`${v.pipeline.label} (${v.pipeline.pipeline}, run ${v.pipeline.run})`);
  out.push(`Source: ${v.product} · ${v.trust.label}${v.freshness ? ` · ${v.freshness}` : ''}`);
  return out.join('\n\n');
}
