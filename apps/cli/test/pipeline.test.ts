import { describe, expect, it, vi } from 'vitest';
import { envVar } from '@ctx/brand';
import type { PipelineRun } from '@ctx/sdk';
import type { PipelineRunner } from '@ctx/sdk/runner';
import { program } from '../src/main.ts';

// `pipeline get|run`: the run's result is printed here; only its ledger goes to the API.

const ID = 'pl:x';
const doc = { protocol: 'ctx.pipeline/1', id: ID, version: 1, sources: {}, steps: [], output: { step: 'r', destinations: ['local'] } };
const run: PipelineRun = {
  result: { schema: 'ctx.pipeline-result/1', run: 'plr_01jabcdefgh', pipeline: `${ID}@1`, format: 'table', columns: [{ name: 'tier', type: 'text' }, { name: 'n', type: 'bigint' }], rows: [['canary-tier-91', 4]] },
  ledger: {
    schema: 'ctx.pipeline-run/1',
    run: 'plr_01jabcdefgh',
    pipeline: `${ID}@1`,
    pipelineHash: `sha256:${'c'.repeat(64)}`,
    executor: 'verified-runner',
    signed: true,
    status: 'ok',
    startedAt: '2026-12-15T10:00:00Z',
    finishedAt: '2026-12-15T10:00:01Z',
    warnings: 0,
    steps: { r: { op: 'report', rows_in: 1, rows_out: 1, dropped: {}, added: {}, counts: {}, ratios: {}, conservation: 'holds', guards: {}, ms: 1 } },
  },
};

function setup(r: PipelineRun, review = 'approved', conformance: { ok: boolean; status: string; problems: string[] } = { ok: true, status: 'conformant', problems: [] }) {
  const bodies: string[] = [];
  const keys: string[] = [];
  vi.stubGlobal('fetch', (async (input: string | URL | Request, init?: RequestInit) => {
    const req = new Request(input, init);
    keys.push(`${req.method} ${decodeURIComponent(new URL(req.url).pathname)}`);
    bodies.push(req.body ? await req.text() : '');
    if (req.method === 'GET') return Response.json({ pipeline: doc, version: 1, versions: [{ version: 1, review }], pipelineHash: `sha256:${'c'.repeat(64)}`, status: 'certified' });
    return Response.json(req.url.endsWith('/runs') ? { run: { id: 'plr_stored0001' }, conformance } : { run: r.ledger.run, ...r, result: r.result && { columns: r.result.columns.map((c) => c.name), rows: r.result.rows } });
  }) as typeof fetch);
  process.env[envVar('API_KEY')] = 'cxk_test';
  process.env[envVar('API_URL')] = 'http://api.test';
  let out = '';
  const runner: PipelineRunner = { run: async () => structuredClone(r) };
  const cli = program((s) => (out += s), () => runner).exitOverride();
  return { cli, keys, bodies, out: () => out };
}

describe('pipeline commands', () => {
  it('get prints the document', async () => {
    const t = setup(run);
    await t.cli.parseAsync(['node', 'cli', 'pipeline', 'get', ID]);
    expect(JSON.parse(t.out())).toEqual(doc);
    expect(t.keys).toEqual([`GET /v1/pipelines/${ID}`]);
  });

  it('run prints the result locally and sends only the ledger', async () => {
    const t = setup(run);
    process.exitCode = undefined;
    await t.cli.parseAsync(['node', 'cli', 'pipeline', 'run', ID, '--param', 'days=7']);
    expect(t.out()).toContain('| canary-tier-91 | 4 |');
    expect(t.out()).toContain(`${ID}@1 run plr_01jabcdefgh: ok`);
    expect(t.keys).toEqual([`GET /v1/pipelines/${ID}`, `POST /v1/pipelines/${ID}/runs`]);
    expect(JSON.parse(t.bodies[1]!)).toEqual({ ledger: run.ledger, executor: 'runner' });
    for (const b of t.bodies) expect(b).not.toContain('canary-tier-91');
    expect(process.exitCode).toBeUndefined();
  });

  it('run exits 1 when the ledger does not conform', async () => {
    const t = setup(run, 'approved', { ok: false, status: 'nonconformant', problems: ['steps.r: missing guard nonEmpty'] });
    const err = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    await t.cli.parseAsync(['node', 'cli', 'pipeline', 'run', ID]);
    expect(String(err.mock.calls.at(-1)?.[0])).toBe('ledger recorded as run plr_stored0001: nonconformant\n- steps.r: missing guard nonEmpty\n');
    expect(process.exitCode).toBe(1);
    err.mockRestore();
    process.exitCode = undefined;
  });

  it('run refuses a version a steward has not approved, without running it', async () => {
    const t = setup(run, 'proposed');
    await expect(t.cli.parseAsync(['node', 'cli', 'pipeline', 'run', ID])).rejects.toThrow(`${ID} v1 is proposed; a steward approves a proposed version before it runs`);
    expect(t.keys).toEqual([`GET /v1/pipelines/${ID}`]);
  });

  it('run exits 1 for a failed run, and --tenant runs in the install', async () => {
    const failed: PipelineRun = { result: null, ledger: { ...run.ledger, status: 'failed', failure: { step: 'r', guard: 'nonEmpty', code: 'guard_failed', message: 'nonEmpty 0 rows' } } };
    const t = setup(failed);
    await t.cli.parseAsync(['node', 'cli', 'pipeline', 'run', ID, '--tenant']);
    expect(t.keys).toEqual([`POST /v1/pipelines/${ID}/run`]);
    expect(t.out()).toContain('failed (nonEmpty on r: nonEmpty 0 rows)');
    expect(process.exitCode).toBe(1);
    process.exitCode = undefined;
  });
});
