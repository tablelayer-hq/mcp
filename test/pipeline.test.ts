import { Client as McpClient } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { Client, type PipelineRun, type RunLedger, type StepLedger } from '@ctx/sdk';
import { RunnerError, type PipelineRunner } from '@ctx/sdk/runner';
import { createServer, type Mode } from '../src/server.ts';
import { hashOf, summarize } from '../src/pipeline.ts';
import { Pipeline, PipelineRunLedger } from '../src/protocol/pipeline.ts';

// Pipeline tools: get, propose and report in every mode; run_pipeline only where the
// values stay local (local and tenant). Results go back to the agent; only the ledger
// goes to the API, and never one carrying a result value.

type Result = { isError?: boolean; content: Array<{ text: string }>; structuredContent?: Record<string, any> };

const example = JSON.parse(readFileSync(new URL('./fixtures/support-load-by-usage-tier.json', import.meta.url), 'utf8')) as Record<string, any>;
const ID = 'pl:support_load_by_usage_tier';
const RUN = 'plr_01jabcdefgh';
// A value planted in the result rows: it must never reach the API.
const CANARY = 'canary-tier-7f3a';

const step = (op: StepLedger['op'], rowsIn: number, rowsOut: number, more: Partial<StepLedger> = {}): StepLedger => ({ op, rows_in: rowsIn, rows_out: rowsOut, dropped: {}, added: {}, counts: {}, ratios: {}, conservation: 'holds', guards: {}, ms: 3, ...more });
const ledger: RunLedger = {
  schema: 'ctx.pipeline-run/1',
  run: RUN,
  pipeline: `${ID}@1`,
  pipelineHash: hashOf(example)!,
  executor: 'verified-runner',
  signed: true,
  status: 'ok_with_warnings',
  startedAt: '2026-12-15T10:00:00Z',
  finishedAt: '2026-12-15T10:00:04Z',
  window: { from: '2026-11-15T00:00:00Z', to: '2026-12-15T00:00:00Z' },
  warnings: 1,
  steps: {
    subs: step('fetch', 1840, 1840, { counts: { pages: 19 }, complete: true, guards: { completeness: 'pass', types: 'pass' } }),
    paying: step('filter', 1840, 1412, { dropped: { predicate_false: 428, null_predicate: 0 }, guards: { domain: 'pass' } }),
    cust_tier: step('join', 1412, 1412, { counts: { matched: 1371, no_match: 41 }, ratios: { match_rate: 0.971 }, guards: { matchRate: 'warn' }, warning: 'matchRate 0.971 >= 0.9' }),
    adjust: step('sql', 1412, 1412, { opaque: true, conservation: 'unverifiable' }),
    by_tier: step('aggregate', 1412, 4, { counts: { groups: 4 }, guards: { totalsMatch: 'pass' } }),
  },
  result: { rows: 2, columns: 4 },
  collector: { version: '0.2.0' },
};
const run: PipelineRun = {
  result: {
    schema: 'ctx.pipeline-result/1',
    run: RUN,
    pipeline: `${ID}@1`,
    format: 'table',
    columns: [
      { name: 'usage_tier', type: 'text' },
      { name: 'customers', type: 'bigint' },
      { name: 'conversations', type: 'bigint' },
      { name: 'per_customer', type: 'double', label: 'Per customer' },
    ],
    rows: [
      ['high', 120, 300, 2.5],
      [CANARY, 41, 12, 0.29],
    ],
  },
  ledger,
};

const detail = {
  summary: { id: ID, title: 'Support load', status: 'draft', latestVersion: 1, currentVersion: null, metric: 'support_load_per_customer', dimensions: ['usage_tier'], derivedFrom: [], outdated: [], opaque: false, createdAt: null, certifiedBy: null, certifiedAt: null },
  status: 'draft',
  version: 1,
  pipelineHash: ledger.pipelineHash,
  pipeline: example,
  versions: [{ version: 1, hash: ledger.pipelineHash, createdBy: null, createdAt: null, certifiedBy: null, certifiedAt: null, joins: [], datasets: [], review: 'approved', reviewedBy: 'user:steward', reviewedAt: null, reviewReason: null }],
  outdated: ['dimension:usage_tier@2'],
  certification: { blockers: ['no verify run on the collector yet'] },
  tenantRuns: false,
};

function api(opts: { conformance?: { ok: boolean; status: string; problems: string[] }; tenant?: boolean; review?: string; saved?: Record<string, unknown> } = {}) {
  const conformance = opts.conformance ?? { ok: true, status: 'conformant', problems: [] };
  const tenant = opts.tenant ?? true;
  const calls: Array<{ key: string; body: string }> = [];
  const f = (async (input: string | URL | Request, init?: RequestInit) => {
    const req = new Request(input, init);
    const url = new URL(req.url);
    const key = `${req.method} ${decodeURIComponent(url.pathname)}`;
    calls.push({ key, body: req.body ? await req.text() : '' });
    if (key === `GET /v1/pipelines/${ID}`) return Response.json(opts.review ? { ...detail, versions: [{ ...detail.versions[0], review: opts.review }] } : detail);
    if (key === 'POST /v1/pipelines') return Response.json(opts.saved ?? { id: ID, version: 2, created: true, review: 'proposed' }, { status: 201 });
    if (key === `POST /v1/pipelines/${ID}/run` && opts.review) return Response.json({ code: 'invalid_state', detail: `version 1 is ${opts.review}; a steward approves a proposed version before it runs`, reason: 'pipeline_not_approved' }, { status: 409 });
    if (key === `POST /v1/pipelines/${ID}/runs`) return Response.json({ run: { id: 'plr_stored0001', executor: 'agent', purpose: 'report' }, conformance }, { status: 201 });
    if (key === `POST /v1/pipelines/${ID}/run`) return tenant ? Response.json({ run: RUN, result: { columns: run.result!.columns.map((c) => c.name), rows: run.result!.rows }, ledger }) : Response.json({ code: 'invalid_state', detail: 'tenant mode only', reason: 'tenant_mode_only' }, { status: 409 });
    if (key.startsWith('GET /v1/definitions/')) return Response.json({ definition: { status: 'certified', currentVersion: 1 }, versions: [{ version: 1, body: { name: 'Support load' } }] });
    return new Response(JSON.stringify({ code: 'not_found', detail: 'no route' }), { status: 404 });
  }) as typeof fetch;
  return { f, calls, keys: () => calls.map((c) => c.key) };
}

const fakeRunner = (out: PipelineRun | Error): PipelineRunner & { seen: unknown[] } => {
  const seen: unknown[] = [];
  return {
    seen,
    async run(p, params) {
      seen.push({ p, params });
      if (out instanceof Error) throw out;
      return structuredClone(out);
    },
  };
};

async function connect(f: typeof fetch, mode: Mode, runner?: PipelineRunner) {
  const server = createServer({ client: new Client({ apiKey: 'cxk_test_x', baseUrl: 'http://api.test', fetch: f }), mode, ...(runner ? { runner } : {}) });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  const client = new McpClient({ name: 't', version: '0' });
  await client.connect(b);
  return client;
}

describe('pipeline document and ledger', () => {
  it('the worked example (plan §3.4) is a valid ctx.pipeline/1 document, and the test ledger a ctx.pipeline-run/1 ledger', () => {
    expect(Pipeline.safeParse(example).success).toBe(true);
    expect(PipelineRunLedger.safeParse(ledger).success).toBe(true);
  });

  it('summarizes guard outcomes, warnings and conservation per step', () => {
    const s = summarize(ledger, 'runner');
    expect(s.tone).toBe('warn');
    expect(s.label).toBe('Pipeline verified, 4 guards passed, 1 warning: matchRate 0.971 >= 0.9, 1 step unverifiable');
    expect(s.steps.find((x) => x.step === 'cust_tier')).toMatchObject({ op: 'join', conservation: 'holds', badges: [{ guard: 'matchRate', outcome: 'warn', text: 'matchRate 0.971 >= 0.9' }] });
    expect(s.steps.find((x) => x.step === 'adjust')).toMatchObject({ conservation: 'unverifiable', opaque: true });

    const violated = summarize({ ...ledger, steps: { ...ledger.steps, paying: { ...ledger.steps['paying']!, conservation: 'violated' } } }, 'runner');
    expect(violated.tone).toBe('bad');
    expect(violated.label).toContain('rows not accounted for in paying');

    const failed = summarize({ ...ledger, status: 'failed', failure: { step: 'paying', guard: 'domain', code: 'guard_failed', message: 'domain 34 unknown values' } }, 'agent');
    expect(failed.label).toBe('Pipeline failed (self-reported): domain on step paying (domain 34 unknown values)');
    expect(failed.steps.find((x) => x.step === 'paying')!.badges).toContainEqual({ step: 'paying', guard: 'domain', outcome: 'fail', text: 'domain 34 unknown values' });
    expect(summarize({ ...ledger, status: 'failed', failure: { code: 'source_timeout', message: 'source timeout' } }, 'runner').label).toBe('Pipeline failed: source_timeout (source timeout)');
  });
});

describe('pipeline tools', () => {
  it('offers run_pipeline only in local and tenant modes', async () => {
    const names = async (mode: Mode) => (await (await connect(api().f, mode, fakeRunner(run))).listTools()).tools.map((t) => t.name);
    const hosted = await names('hosted');
    expect(hosted).toEqual(expect.arrayContaining(['get_pipeline', 'propose_pipeline', 'report_pipeline_run']));
    expect(hosted).not.toContain('run_pipeline');
    expect(hosted).not.toContain('show_answer');
    expect(await names('local')).toEqual(expect.arrayContaining(['run_pipeline', 'show_answer']));
    expect(await names('tenant')).toEqual(expect.arrayContaining(['run_pipeline', 'show_answer']));
  });

  it('get_pipeline reads one pipeline with one REST call', async () => {
    const { f, keys } = api();
    const c = await connect(f, 'hosted');
    const res = (await c.callTool({ name: 'get_pipeline', arguments: { id: ID } })) as Result;
    expect(keys()).toEqual([`GET /v1/pipelines/${ID}`]);
    const t = res.content[0]!.text;
    expect(t).toContain(`### ${ID}@1 (draft, unsigned)\npipelineHash: ${ledger.pipelineHash} (copy it into the ledger`);
    expect(t).toContain('Review: approved\n');
    expect(t).toContain('Versions: 1 (none certified)');
    expect(t).toContain('Outdated: dimension:usage_tier@2 is no longer certified');
    expect(t).toContain('Not certifiable yet: no verify run on the collector yet');
    expect(res.structuredContent!['pipelineHash']).toBe(ledger.pipelineHash);
    expect(res.content[0]!.text).toContain('4. paying_customers (join), guards: fanout, matchRate');
  });

  it('propose_pipeline asks the control plane to compile a pipeline from certified definitions', async () => {
    const { f, calls, keys } = api();
    const c = await connect(f, 'hosted');
    const res = (await c.callTool({ name: 'propose_pipeline', arguments: { metric: 'support_load_per_customer', dimensions: ['usage_tier'] } })) as Result;
    expect(keys()).toEqual(['POST /v1/pipelines']);
    expect(JSON.parse(calls[0]!.body)).toEqual({ metric: 'support_load_per_customer', dimensions: ['usage_tier'] });
    expect(res.content[0]!.text).toBe(`Proposed ${ID} v2. It awaits a steward's review; run_pipeline refuses it until a steward approves it, and only then can it be verified and certified.`);
    expect(res.structuredContent).toEqual({ id: ID, version: 2, created: true, review: 'proposed' });
  });

  it('propose_pipeline says when the version was approved or rejected already', async () => {
    const approved = (await (await connect(api({ saved: { id: ID, version: 1, created: false, review: 'approved' } }).f, 'hosted')).callTool({ name: 'propose_pipeline', arguments: { metric: 'm' } })) as Result;
    expect(approved.content[0]!.text).toBe(`${ID} v1 already exists and is approved. It needs a verify run on the collector and a steward's certification before it is official.`);
    const rejected = (await (await connect(api({ saved: { id: ID, version: 1, created: false, review: 'rejected', reason: 'wrong join' } }).f, 'hosted')).callTool({ name: 'propose_pipeline', arguments: { metric: 'm' } })) as Result;
    expect(rejected.content[0]!.text).toBe(`${ID} v1 was rejected in review: wrong join. Change the metric or dimensions, or ask a steward.`);
  });

  it('run_pipeline refuses a version a steward has not approved', async () => {
    const runner = fakeRunner(run);
    const local = api({ review: 'proposed' });
    const res = (await (await connect(local.f, 'local', runner)).callTool({ name: 'run_pipeline', arguments: { id: ID } })) as Result;
    expect(res.isError).toBe(true);
    expect(res.content[0]!.text).toBe(`Not run: ${ID} v1 awaits a steward's review. run_pipeline refuses until a steward approves it.`);
    expect(runner.seen).toEqual([]);
    expect(local.keys()).toEqual([`GET /v1/pipelines/${ID}`]);
    const got = (await (await connect(local.f, 'local', runner)).callTool({ name: 'get_pipeline', arguments: { id: ID } })) as Result;
    expect(got.content[0]!.text).toContain('Review: proposed (awaits a steward; it cannot run, verify or be certified until approved)');

    const tenant = (await (await connect(api({ review: 'proposed' }).f, 'tenant')).callTool({ name: 'run_pipeline', arguments: { id: ID } })) as Result;
    expect(tenant.content[0]!.text).toBe("Not run: version 1 is proposed; a steward approves a proposed version before it runs. run_pipeline refuses until a steward approves this version.");
  });

  it('report_pipeline_run sends the ledger as self-reported, whatever it claims', async () => {
    const { f, calls } = api();
    const c = await connect(f, 'hosted');
    const res = (await c.callTool({ name: 'report_pipeline_run', arguments: { id: ID, ledger: { ...ledger, executor: 'self-reported' } } })) as Result;
    expect(res.content[0]!.text).toBe('Ledger recorded as run plr_stored0001 (self-reported). Conformance: conformant.');
    expect(res.structuredContent).toEqual({ run: 'plr_stored0001', conformance: { ok: true, status: 'conformant', problems: [] } });
    expect(JSON.parse(calls[0]!.body)).toEqual({ ledger: { ...ledger, executor: 'self-reported' }, executor: 'agent' });
    const { executor: _, ...unclaimed } = ledger;
    await c.callTool({ name: 'report_pipeline_run', arguments: { id: ID, ledger: unclaimed } });
    expect(JSON.parse(calls[1]!.body)).toMatchObject({ executor: 'agent', ledger: { executor: 'self-reported' } });
    const claimed = (await c.callTool({ name: 'report_pipeline_run', arguments: { id: ID, ledger } })) as Result;
    expect(claimed.isError).toBe(true);
    expect(calls).toHaveLength(2);
  });

  it('report_pipeline_run surfaces nonconformant and unknown_pipeline', async () => {
    const self = { ...ledger, executor: 'self-reported' };
    const bad = api({ conformance: { ok: false, status: 'nonconformant', problems: ['steps.paying: missing guard domain'] } });
    const r1 = (await (await connect(bad.f, 'hosted')).callTool({ name: 'report_pipeline_run', arguments: { id: ID, ledger: self } })) as Result;
    expect(r1.content[0]!.text).toBe('Ledger recorded as run plr_stored0001 (self-reported). Conformance: nonconformant.\n- steps.paying: missing guard domain');
    const unknown = api({ conformance: { ok: false, status: 'unknown_pipeline', problems: [] } });
    const r2 = (await (await connect(unknown.f, 'hosted')).callTool({ name: 'report_pipeline_run', arguments: { id: ID, ledger: self } })) as Result;
    expect(r2.content[0]!.text).toContain(`Conformance: unknown_pipeline. The ledger's pipelineHash matches no stored version of ${ID}; read it again with get_pipeline`);
  });

  it('report_pipeline_run refuses ledgers that carry rows, free text or belong to another pipeline', async () => {
    const { f, calls } = api();
    const c = await connect(f, 'hosted');
    const self = { ...ledger, executor: 'self-reported' };
    const rows = (await c.callTool({ name: 'report_pipeline_run', arguments: { id: ID, ledger: { ...self, rows: [['high', 1]] } } })) as Result;
    expect(rows.isError).toBe(true);
    const text = (await c.callTool({ name: 'report_pipeline_run', arguments: { id: ID, ledger: { ...self, steps: { paying: { ...ledger.steps['paying'], warning: 'unknown value "a@x.com"' } } } } })) as Result;
    expect(text.isError).toBe(true);
    const other = (await c.callTool({ name: 'report_pipeline_run', arguments: { id: 'pl:other', ledger: self } })) as Result;
    expect(other.content[0]!.text).toBe(`Not reported: the ledger is for ${ID}@1, not pl:other.`);
    expect(calls).toEqual([]);
  });

  it('run_pipeline (local) returns the result to the agent and sends only the ledger', async () => {
    const { f, calls, keys } = api();
    const runner = fakeRunner(run);
    const c = await connect(f, 'local', runner);
    const res = (await c.callTool({ name: 'run_pipeline', arguments: { id: ID, params: { window_days: 30 } } })) as Result;
    expect(res.isError).toBeFalsy();
    expect(runner.seen).toEqual([{ p: example, params: { window_days: 30 } }]);
    expect(keys()).toEqual([`GET /v1/pipelines/${ID}`, `POST /v1/pipelines/${ID}/runs`]);
    expect(JSON.parse(calls[1]!.body)).toEqual({ ledger, executor: 'runner' });
    for (const call of calls) expect(call.body).not.toContain(CANARY);
    const t = res.content[0]!.text;
    expect(t).toContain('| usage_tier | customers | conversations | Per customer |');
    expect(t).toContain(`| ${CANARY} | 41 | 12 | 0.29 |`);
    expect(t).toContain('- cust_tier (join): 1412 → 1412 rows, conservation ok; warn matchRate: matchRate 0.971 >= 0.9');
    expect(t).toContain('- adjust (sql): 1412 → 1412 rows, conservation unverifiable');
    expect(t).toContain('Ledger recorded as run plr_stored0001. Conformance: conformant.');
    expect(res.structuredContent!['result'].rows).toHaveLength(2);
  });

  it('run_pipeline (local) does not send a ledger that carries a result value', async () => {
    const { f, calls, keys } = api();
    const leaky = structuredClone(run);
    leaky.ledger.steps['cust_tier']!.warning = `matchRate unmatched ${CANARY}`;
    const c = await connect(f, 'local', fakeRunner(leaky));
    const res = (await c.callTool({ name: 'run_pipeline', arguments: { id: ID } })) as Result;
    expect(keys()).toEqual([`GET /v1/pipelines/${ID}`]);
    expect(res.content[0]!.text).toContain('The ledger was not sent: it carries result values at steps.cust_tier.warning.');
    for (const call of calls) expect(call.body).not.toContain(CANARY);
  });

  it('run_pipeline (local) does not send a ledger outside the protocol, or one not marked verified-runner', async () => {
    const rows = structuredClone(run);
    (rows.ledger as unknown as Record<string, unknown>)['rows'] = rows.result!.rows;
    const a = api();
    const res = (await (await connect(a.f, 'local', fakeRunner(rows))).callTool({ name: 'run_pipeline', arguments: { id: ID } })) as Result;
    expect(a.keys()).toEqual([`GET /v1/pipelines/${ID}`]);
    expect(res.content[0]!.text).toContain('The ledger was not sent: it is not a counts-only ledger.');

    const self = structuredClone(run);
    self.ledger.executor = 'self-reported';
    const b = api();
    const res2 = (await (await connect(b.f, 'local', fakeRunner(self))).callTool({ name: 'run_pipeline', arguments: { id: ID } })) as Result;
    expect(b.keys()).toEqual([`GET /v1/pipelines/${ID}`]);
    expect(res2.content[0]!.text).toContain('the runner did not mark it verified-runner');
  });

  it('run_pipeline (local) does not send a ledger for another version of the pipeline', async () => {
    const other = structuredClone(run);
    other.ledger.pipelineHash = `sha256:${'f'.repeat(64)}`;
    const { f, keys } = api();
    const res = (await (await connect(f, 'local', fakeRunner(other))).callTool({ name: 'run_pipeline', arguments: { id: ID } })) as Result;
    expect(keys()).toEqual([`GET /v1/pipelines/${ID}`]);
    expect(res.content[0]!.text).toContain(`The ledger was not sent: its pipelineHash is not the hash of ${ID}@1.`);
  });

  it('flags a stored hash that is not the hash of the document served', async () => {
    const wrong = `sha256:${'9'.repeat(64)}`;
    const f = (async (input: string | URL | Request, init?: RequestInit) => {
      const req = new Request(input, init);
      return req.method === 'GET' ? Response.json({ ...detail, pipelineHash: wrong }) : new Response('{}', { status: 500 });
    }) as typeof fetch;
    const local = await connect(f, 'local', fakeRunner({ ...run, ledger: { ...ledger, pipelineHash: wrong } }));
    const got = (await local.callTool({ name: 'get_pipeline', arguments: { id: ID } })) as Result;
    expect(got.content[0]!.text).toContain(`pipelineHash: ${wrong} does not match this document (${ledger.pipelineHash})`);
    const ran = (await local.callTool({ name: 'run_pipeline', arguments: { id: ID } })) as Result;
    expect(ran.content[0]!.text).toContain("The ledger was not sent: the API's pipelineHash is not the hash of the document it served.");
  });

  it('expects the sha256: prefix on the stored hash', async () => {
    const bare = ledger.pipelineHash.slice('sha256:'.length);
    const f = (async (input: string | URL | Request, init?: RequestInit) => {
      const req = new Request(input, init);
      return req.method === 'GET' ? Response.json({ ...detail, pipelineHash: bare }) : new Response('{}', { status: 500 });
    }) as typeof fetch;
    const local = await connect(f, 'local', fakeRunner(run));
    const got = (await local.callTool({ name: 'get_pipeline', arguments: { id: ID } })) as Result;
    expect(got.content[0]!.text).toContain('pipelineHash: not available');
    const ran = (await local.callTool({ name: 'run_pipeline', arguments: { id: ID } })) as Result;
    expect(ran.content[0]!.text).toContain('The ledger was not sent: the API returned no valid pipelineHash for this version.');
  });

  it('run_pipeline (local) shows a failed run (runner exit 7) and still sends its ledger', async () => {
    const failed = structuredClone(run);
    failed.result = null;
    failed.ledger.status = 'failed';
    failed.ledger.failure = { step: 'paying', guard: 'domain', code: 'guard_failed', message: 'domain 34 unknown values' };
    const { f, keys } = api();
    const res = (await (await connect(f, 'local', fakeRunner(failed))).callTool({ name: 'run_pipeline', arguments: { id: ID } })) as Result;
    expect(keys()).toEqual([`GET /v1/pipelines/${ID}`, `POST /v1/pipelines/${ID}/runs`]);
    expect(res.content[0]!.text).toMatch(/^Pipeline failed: domain on step paying \(domain 34 unknown values\)/);
    expect(res.content[0]!.text).toContain('No result: the run did not produce one.');
  });

  it('run_pipeline (local) reports a runner that is missing', async () => {
    const c = await connect(api().f, 'local', fakeRunner(new RunnerError('the local runner (x-collector) is not installed or not on PATH')));
    const res = (await c.callTool({ name: 'run_pipeline', arguments: { id: ID } })) as Result;
    expect(res.isError).toBe(true);
    expect(res.content[0]!.text).toMatch(/not installed/);
  });

  it('run_pipeline (tenant) runs through the in-tenant API', async () => {
    const { f, calls, keys } = api();
    const c = await connect(f, 'tenant');
    const res = (await c.callTool({ name: 'run_pipeline', arguments: { id: ID, version: 1, params: { window_days: 7 } } })) as Result;
    expect(keys()).toEqual([`POST /v1/pipelines/${ID}/run`]);
    expect(JSON.parse(calls[0]!.body)).toEqual({ version: 1, params: { window_days: 7 } });
    expect(res.content[0]!.text).toContain('Ledger recorded by this install.');
    expect(res.content[0]!.text).toContain(`| ${CANARY} | 41 | 12 | 0.29 |`);
    expect(res.structuredContent!['result'].columns[0]).toEqual({ name: 'usage_tier', type: 'unknown' });
  });

  it('run_pipeline explains a server that is not in tenant mode', async () => {
    const res = (await (await connect(api({ tenant: false }).f, 'tenant')).callTool({ name: 'run_pipeline', arguments: { id: ID } })) as Result;
    expect(res.isError).toBe(true);
    expect(res.content[0]!.text).toMatch(/runs pipelines only in tenant mode\. Run it with your collector \(`.+ pipeline run`/);
  });
});

describe('show_answer with a pipeline run', () => {
  const answer = {
    question: 'Support load by usage tier?',
    title: 'Conversations per paying customer, by usage tier',
    answer_text: 'High-usage customers open 2.5 conversations each.',
    definitions: ['metric:support_load_per_customer'],
    chart: { type: 'bar', x: 'usage_tier', y: ['per_customer'], rows: [{ usage_tier: 'high', per_customer: 2.5 }] },
  };

  it('shows guard badges and conservation per step, and tells a run of this server from a ledger the agent passes in', async () => {
    const c = await connect(api().f, 'local', fakeRunner(run));
    await c.callTool({ name: 'run_pipeline', arguments: { id: ID } });
    const ran = (await c.callTool({ name: 'show_answer', arguments: { ...answer, pipeline_run: ledger } })) as Result;
    const p = ran.structuredContent!['pipeline'];
    expect(p).toMatchObject({ executor: 'runner', tone: 'warn', label: 'Pipeline verified, 4 guards passed, 1 warning: matchRate 0.971 >= 0.9, 1 step unverifiable' });
    expect(p.steps.map((s: { step: string; conservation: string }) => `${s.step}:${s.conservation}`)).toEqual(['subs:holds', 'paying:holds', 'cust_tier:holds', 'adjust:unverifiable', 'by_tier:holds']);
    expect(ran.content[0]!.text).toContain(`(${ID}@1, run ${RUN})`);

    const forged = { ...ledger, steps: { ...ledger.steps, by_tier: { ...ledger.steps['by_tier']!, rows_out: 5 } } };
    const passed = (await c.callTool({ name: 'show_answer', arguments: { ...answer, pipeline_run: forged } })) as Result;
    expect(passed.structuredContent!['pipeline']).toMatchObject({ executor: 'agent' });
    expect(passed.structuredContent!['pipeline'].label).toMatch(/^Pipeline verified \(self-reported\)/);
  });

  it('shows no chart for a failed run', async () => {
    const c = await connect(api().f, 'local', fakeRunner(run));
    const failed = { ...ledger, status: 'failed', failure: { step: 'paying', guard: 'domain', code: 'guard_failed', message: 'domain 34 unknown values' } };
    const res = (await c.callTool({ name: 'show_answer', arguments: { ...answer, pipeline_run: failed } })) as Result;
    expect(res.structuredContent!['chart']).toBeNull();
    expect(res.structuredContent!['notices'][0]).toMatchObject({ tone: 'bad' });
    expect(res.content[0]!.text).toContain('Note: Pipeline failed (self-reported): domain on step paying (domain 34 unknown values). No chart is shown.');
  });
});
