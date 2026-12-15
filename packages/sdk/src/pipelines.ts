// Metric pipelines (protocol ctx.pipeline/1) over the public REST API.
// A pipeline holds no credentials and no data. A run has two parts: the result
// (metric values), which stays where it was computed, and the ledger (counts and
// guard outcomes only), which is the only part these methods ever send to the API.

export const PIPELINE_PROTOCOL = 'ctx.pipeline/1';

export type StepOp = 'fetch' | 'query' | 'normalize' | 'filter' | 'join' | 'aggregate' | 'derive' | 'union' | 'sql' | 'report';

export interface PipelineStep {
  id: string;
  op: StepOp;
  guards?: Record<string, unknown>;
  [field: string]: unknown;
}

export interface Pipeline {
  protocol: typeof PIPELINE_PROTOCOL;
  id: string;
  version: number;
  title?: string | undefined;
  derivedFrom?: Array<{ definition: string; version: number }> | undefined;
  params?: Record<string, { type: string; default?: unknown; min?: number; max?: number; timezone?: string }> | undefined;
  sources: Record<string, { kind: string; connector?: string }>;
  steps: PipelineStep[];
  output: { step: string; destinations: string[] };
  guards?: { defaults?: { severity: 'fail' | 'warn' }; rowConservation?: 'fail' | 'warn' } | undefined;
  limits?: { maxRowsPerStep?: number; maxMemoryMb?: number; maxSeconds?: number } | undefined;
  hash?: string | undefined;
  signature?: string | undefined;
}

/** A pipeline's review state, as listed. */
export interface PipelineSummary {
  id: string;
  title: string;
  status: 'draft' | 'certified';
  latestVersion: number;
  currentVersion: number | null;
  metric: string;
  dimensions: string[];
  derivedFrom: Array<{ definition: string; version: number }>;
  /** Definitions this version came from that are no longer certified at that version. */
  outdated: string[];
  opaque: boolean;
  createdAt: string | null;
  certifiedBy: string | null;
  certifiedAt: string | null;
}

/**
 * A version's review: what an API key (an agent) saves is `proposed` and unsigned until
 * a steward approves it (and the workspace key signs it) or rejects it. Only approved
 * versions verify, run or certify.
 */
export type ReviewState = 'proposed' | 'approved' | 'rejected';

export interface PipelineVersionInfo {
  version: number;
  hash: string;
  createdBy: string | null;
  createdAt: string | null;
  certifiedBy: string | null;
  certifiedAt: string | null;
  joins: string[];
  datasets: string[];
  review: ReviewState;
  reviewedBy: string | null;
  reviewedAt: string | null;
  reviewReason: string | null;
}

/** A version under review, with the changes against the version it would replace. */
export interface PipelineReviewDetail {
  version: number;
  review: PipelineVersionInfo;
  /** The version it is compared with: the certified one, else the latest other approved one. */
  against: number | null;
  diff: unknown;
  outdated: string[];
}

export interface SavedPipeline {
  id: string;
  version: number;
  /** False when this metric and these dimensions compile to a version that exists already. */
  created: boolean;
  review: ReviewState;
  /** The rejection reason, when the version was rejected. */
  reason?: string | undefined;
}

/** One pipeline: the served version's document and hash, every version, and what blocks certifying it. */
export interface PipelineRecord {
  summary: PipelineSummary;
  status: 'draft' | 'certified';
  version: number;
  /**
   * `sha256:<hex>` over the JCS (RFC 8785) form of this version's parsed document
   * (defaults applied), without its `hash` and `signature` fields, signed or not. A
   * run's ledger carries it as `pipelineHash`; the runner refuses a mismatch, and the
   * API answers `unknown_pipeline` for a hash that matches no stored version.
   */
  pipelineHash: string;
  pipeline: Pipeline;
  versions: PipelineVersionInfo[];
  outdated: string[];
  certification: { blockers: string[] };
  /** Whether this install runs pipelines itself (tenant mode). */
  tenantRuns: boolean;
}

// Run shapes mirror the collector's @ctx/protocol (ctx.pipeline-run/1 and
// ctx.pipeline-result/1).

export const PIPELINE_RUN_SCHEMA = 'ctx.pipeline-run/1';
export const PIPELINE_RESULT_SCHEMA = 'ctx.pipeline-result/1';

/** `sha256:` plus the hex SHA-256 of the definition's JCS form without `hash` and `signature`. */
export const PIPELINE_HASH = /^sha256:[0-9a-f]{64}$/;
export const isPipelineHash = (v: unknown): v is string => typeof v === 'string' && PIPELINE_HASH.test(v);

export type RunStatus = 'ok' | 'ok_with_warnings' | 'failed' | 'unverified';
export type GuardOutcome = 'pass' | 'warn' | 'fail';
/** Who executed a run: the runner, or an agent with its own tools. */
export type Executor = 'verified-runner' | 'self-reported';
export type Conservation = 'holds' | 'violated' | 'unverifiable';

/** One step's accounting: rows_in = rows_out + Σ dropped − Σ added when conservation holds. Never values. */
export interface StepLedger {
  op: StepOp;
  rows_in: number;
  rows_out: number;
  dropped: Record<string, number>;
  added: Record<string, number>;
  /** Step and guard measurements: pages, matched, groups, failed_casts, unknown_values, … */
  counts: Record<string, number>;
  /** Ratios guards measured (match_rate, drop_rate). */
  ratios: Record<string, number>;
  complete?: boolean | undefined;
  opaque?: boolean | undefined;
  conservation: Conservation;
  window?: { from: string; to: string } | undefined;
  guards: Partial<Record<string, GuardOutcome>>;
  /** A fixed template with guard names and numbers, e.g. "matchRate 0.971 >= 0.9". */
  warning?: string | undefined;
  ms: number;
}

export interface RunLedger {
  schema: typeof PIPELINE_RUN_SCHEMA;
  run: string;
  /** `<pipeline id>@<version>` */
  pipeline: string;
  pipelineHash: string;
  executor: Executor;
  signed: boolean;
  status: RunStatus;
  startedAt: string;
  finishedAt: string;
  window?: { from: string; to: string } | undefined;
  failure?: { step?: string | undefined; guard?: string | undefined; code: string; message: string } | undefined;
  /** Number of warnings. */
  warnings: number;
  steps: Record<string, StepLedger>;
  result?: { rows: number; columns: number } | undefined;
  collector?: { version: string } | undefined;
}

export type Cell = string | number | boolean | null;
/** The report step's table: values. It never goes to the API from these methods. */
export interface RunResult {
  schema: typeof PIPELINE_RESULT_SCHEMA;
  run: string;
  pipeline: string;
  format: 'table' | 'series' | 'single';
  columns: Array<{ name: string; type: string; label?: string | undefined }>;
  rows: Cell[][];
}

export interface PipelineRun {
  result: RunResult | null;
  ledger: RunLedger;
}

/** How the API records who executed a run; the ledger says the same as `verified-runner` or `self-reported`. */
export type RunExecutor = 'runner' | 'agent';
export const RUN_EXECUTOR: Record<Executor, RunExecutor> = { 'verified-runner': 'runner', 'self-reported': 'agent' };

/** A run as the API keeps it: its ledger and the conformance problems found, never its result. */
export interface PipelineRunRecord {
  id: string;
  pipelineId: string;
  version: number;
  executor: RunExecutor;
  purpose: 'verify' | 'run' | 'report';
  status: string;
  ledger: RunLedger | null;
  problems: string[];
  requestedBy: string;
  createdAt: string;
  finishedAt: string | null;
}

/** conformant: the ledger matches the stored version; unknown_pipeline: its pipelineHash matches no stored version. */
export interface Conformance {
  ok: boolean;
  status: 'conformant' | 'nonconformant' | 'unknown_pipeline';
  problems: string[];
}

export interface RunReport {
  run: PipelineRunRecord;
  conformance: Conformance;
}

/**
 * A run's result in the protocol shape. The in-tenant API returns columns as names;
 * this fills in the rest from the ledger.
 */
export function normalizeResult(raw: unknown, ledger: RunLedger): RunResult | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as { columns?: unknown[]; rows?: unknown[][]; format?: RunResult['format'] };
  if (!Array.isArray(r.columns) || !Array.isArray(r.rows)) return null;
  const columns = r.columns.map((c) => (typeof c === 'string' ? { name: c, type: 'unknown' } : (c as RunResult['columns'][number])));
  return { schema: PIPELINE_RESULT_SCHEMA, run: ledger.run, pipeline: ledger.pipeline, format: r.format ?? 'table', columns, rows: r.rows as Cell[][] };
}

const LEDGER_KEYS = new Set(['schema', 'run', 'pipeline', 'pipelineHash', 'executor', 'signed', 'status', 'startedAt', 'finishedAt', 'window', 'failure', 'warnings', 'steps', 'result', 'collector']);
const MAX_LEDGER_STRING = 300;

/**
 * Why a ledger is not counts-only: unknown top-level fields, arrays (rows, samples,
 * value lists) or long strings anywhere. Empty when it may be sent.
 */
export function ledgerShapeProblems(ledger: unknown): string[] {
  if (!ledger || typeof ledger !== 'object' || Array.isArray(ledger)) return ['the ledger is not an object'];
  const out = Object.keys(ledger)
    .filter((k) => !LEDGER_KEYS.has(k))
    .map((k) => `unknown field ${k}`);
  const walk = (v: unknown, at: string) => {
    if (Array.isArray(v)) out.push(`${at} is a list; ledgers hold counts only`);
    else if (typeof v === 'string' && v.length > MAX_LEDGER_STRING) out.push(`${at} is longer than ${MAX_LEDGER_STRING} characters`);
    else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) walk(x, at ? `${at}.${k}` : k);
  };
  walk(ledger, '');
  return out;
}

/**
 * Places in a ledger that carry a text value of the result: the free-text fields
 * (step warnings, the failure message) containing it, or a count named after it.
 * Ledgers are counts and fixed templates, so a hit means the runner leaked a value;
 * the ledger is then not sent. Values under 4 characters and numbers are not
 * compared: counts legitimately equal some results.
 */
export function ledgerLeaks(ledger: RunLedger, result: RunResult | null): string[] {
  const values = new Set<string>();
  for (const row of result?.rows ?? []) for (const v of row) if (typeof v === 'string' && v.trim().length >= 4) values.add(v.trim().toLowerCase());
  if (values.size === 0) return [];
  const contains = (s: string) => [...values].some((x) => s.toLowerCase().includes(x));
  const hits: string[] = [];
  if (ledger.failure?.message && contains(ledger.failure.message)) hits.push('failure.message');
  for (const [id, step] of Object.entries(ledger.steps ?? {})) {
    if (typeof step.warning === 'string' && contains(step.warning)) hits.push(`steps.${id}.warning`);
    for (const group of ['dropped', 'added', 'counts', 'ratios'] as const) for (const k of Object.keys(step[group] ?? {})) if (values.has(k.toLowerCase())) hits.push(`steps.${id}.${group}.${k}`);
  }
  return hits;
}

type Request = (method: string, path: string, body?: unknown) => Promise<Response>;

const path = (id: string) => `/v1/pipelines/${encodeURIComponent(id)}`;

export class Pipelines {
  private readonly request: Request;

  constructor(request: Request) {
    this.request = request;
  }

  async list(): Promise<Array<PipelineSummary & { lastRun: { id: string; version: number; status: string; purpose: PipelineRunRecord['purpose']; executor: RunExecutor; createdAt: string } | null }>> {
    return ((await (await this.request('GET', '/v1/pipelines')).json()) as { pipelines: Array<PipelineSummary & { lastRun: never }> }).pipelines;
  }

  async get(id: string, opts: { version?: number } = {}): Promise<PipelineRecord> {
    return (await (await this.request('GET', `${path(id)}${opts.version ? `?version=${opts.version}` : ''}`)).json()) as PipelineRecord;
  }

  /**
   * Proposes a pipeline: the API compiles it from a certified metric and dimensions
   * along approved joins. Saved with an API key, the version is `proposed` and unsigned
   * until a steward approves it; only people approve and certify.
   */
  async propose(req: { metric: string; dimensions?: string[] }): Promise<SavedPipeline> {
    return (await (await this.request('POST', '/v1/pipelines', req)).json()) as SavedPipeline;
  }

  /** A version's review state and its changes (default: the latest version). */
  async getReview(id: string, opts: { version?: number } = {}): Promise<PipelineReviewDetail> {
    return (await (await this.request('GET', `${path(id)}/review${opts.version ? `?version=${opts.version}` : ''}`)).json()) as PipelineReviewDetail;
  }

  /** Approves (and signs) or rejects a proposed version. Stewards only; a rejection needs a reason. */
  async review(id: string, version: number, decision: { decision: 'approve' | 'reject'; reason?: string }): Promise<PipelineVersionInfo> {
    return (await (await this.request('POST', `${path(id)}/review`, { version, ...decision })).json()) as PipelineVersionInfo;
  }

  async runs(id: string, opts: { version?: number } = {}): Promise<PipelineRunRecord[]> {
    return ((await (await this.request('GET', `${path(id)}/runs${opts.version ? `?version=${opts.version}` : ''}`)).json()) as { runs: PipelineRunRecord[] }).runs;
  }

  async getRun(id: string, run: string): Promise<PipelineRunRecord> {
    return ((await (await this.request('GET', `${path(id)}/runs/${encodeURIComponent(run)}`)).json()) as { run: PipelineRunRecord }).run;
  }

  /**
   * Posts a run's ledger for the conformance check. The API compares ledgers, never
   * values. A ledger that is not counts-only (see ledgerShapeProblems) is refused here.
   */
  async reportRun(id: string, ledger: RunLedger): Promise<RunReport> {
    const problems = ledgerShapeProblems(ledger);
    if (problems.length) throw new Error(`ledger not sent: ${problems.join('; ')}`);
    return (await (await this.request('POST', `${path(id)}/runs`, { ledger, executor: RUN_EXECUTOR[ledger.executor] })).json()) as RunReport;
  }

  /**
   * Runs a pipeline in this install (tenant mode only; the result stays in the tenant).
   * Elsewhere the API answers 409 with reason `tenant_mode_only`, and for a version that
   * is not approved, 409 with reason `pipeline_not_approved`.
   */
  async run(id: string, opts: { version?: number; params?: Record<string, string | number | boolean | null> } = {}): Promise<PipelineRun & { run: string }> {
    const out = (await (await this.request('POST', `${path(id)}/run`, opts)).json()) as { run: string; result: unknown; ledger: RunLedger };
    return { run: out.run, ledger: out.ledger, result: normalizeResult(out.result, out.ledger) };
  }

  /** Asks the workspace's collector to verify a version (a runner run that certification needs). Session only. */
  async verify(id: string, version: number): Promise<PipelineRunRecord> {
    return ((await (await this.request('POST', `${path(id)}/verify`, { version })).json()) as { run: PipelineRunRecord }).run;
  }

  /** Certifies a version. Stewards only; agents never certify. */
  async certify(id: string, version: number, opts: { reviewedOpaque?: boolean } = {}): Promise<{ id: string; version: number; status: 'certified' }> {
    return (await (await this.request('POST', `${path(id)}/certify`, { version, ...opts })).json()) as { id: string; version: number; status: 'certified' };
  }
}
