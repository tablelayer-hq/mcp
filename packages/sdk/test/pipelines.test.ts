import { chmod, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { Client, isPipelineHash, ledgerLeaks, ledgerShapeProblems, type Pipeline, type RunLedger, type RunResult } from '../src/index.ts';
import { RunnerError, collectorRunner } from '../src/runner.ts';

const ledger: RunLedger = {
  schema: 'ctx.pipeline-run/1',
  run: 'plr_01jabcdefgh',
  pipeline: 'pl:x@1',
  pipelineHash: `sha256:${'b'.repeat(64)}`,
  executor: 'verified-runner',
  signed: true,
  status: 'ok',
  startedAt: '2026-12-15T10:00:00Z',
  finishedAt: '2026-12-15T10:00:01Z',
  warnings: 0,
  steps: { a: { op: 'filter', rows_in: 3, rows_out: 2, dropped: { predicate_false: 1 }, added: {}, counts: {}, ratios: {}, conservation: 'holds', guards: {}, ms: 1 } },
};
const pipeline = { protocol: 'ctx.pipeline/1', id: 'pl:x', version: 1, sources: {}, steps: [], output: { step: 'r', destinations: ['local'] } } as Pipeline;

describe('client.pipelines', () => {
  it('maps each method to one REST call and sends the ledger with its executor', async () => {
    const seen: string[] = [];
    const f = (async (input: string | URL | Request, init?: RequestInit) => {
      const req = new Request(input, init);
      seen.push(`${req.method} ${new URL(req.url).pathname}${new URL(req.url).search} ${req.body ? await req.text() : ''}`.trim());
      return Response.json({ run: { id: 'plr_1' }, conformance: { ok: true, status: 'conformant', problems: [] }, pipeline, ledger, result: { columns: ['n'], rows: [[1]] }, status: 'certified', pipelines: [] });
    }) as typeof fetch;
    const c = new Client({ apiKey: 'k', baseUrl: 'http://api.test', fetch: f });
    await c.pipelines.list();
    await c.pipelines.get('pl:x', { version: 3 });
    await c.pipelines.reportRun('pl:x', { ...ledger, executor: 'self-reported' });
    const out = await c.pipelines.run('pl:x', { params: { days: 7 } });
    await c.pipelines.verify('pl:x', 2);
    await c.pipelines.certify('pl:x', 2, { reviewedOpaque: true });
    await c.pipelines.getRun('pl:x', 'plr_1');
    expect(seen).toEqual([
      'GET /v1/pipelines',
      'GET /v1/pipelines/pl%3Ax?version=3',
      `POST /v1/pipelines/pl%3Ax/runs ${JSON.stringify({ ledger: { ...ledger, executor: 'self-reported' }, executor: 'agent' })}`,
      'POST /v1/pipelines/pl%3Ax/run {"params":{"days":7}}',
      'POST /v1/pipelines/pl%3Ax/verify {"version":2}',
      'POST /v1/pipelines/pl%3Ax/certify {"version":2,"reviewedOpaque":true}',
      'GET /v1/pipelines/pl%3Ax/runs/plr_1',
    ]);
    expect(out.result).toEqual({ schema: 'ctx.pipeline-result/1', run: ledger.run, pipeline: 'pl:x@1', format: 'table', columns: [{ name: 'n', type: 'unknown' }], rows: [[1]] });
  });

  it('recognises pipeline hashes by their sha256: prefix', () => {
    expect(isPipelineHash(`sha256:${'0'.repeat(64)}`)).toBe(true);
    expect(isPipelineHash('0'.repeat(64))).toBe(false);
    expect(isPipelineHash(`sha256:${'A'.repeat(64)}`)).toBe(false);
    expect(isPipelineHash(undefined)).toBe(false);
  });

  it('refuses to send a ledger that is not counts-only', async () => {
    const f = (async () => Response.json({})) as unknown as typeof fetch;
    const c = new Client({ apiKey: 'k', baseUrl: 'http://api.test', fetch: f });
    const rows = { ...ledger, rows: [{ email: 'a@x.com' }] } as unknown as RunLedger;
    await expect(c.pipelines.reportRun('pl:x', rows)).rejects.toThrow('ledger not sent: unknown field rows; rows is a list; ledgers hold counts only');
    expect(ledgerShapeProblems(ledger)).toEqual([]);
  });

  it('finds result values in free text and count names, ignoring numbers, short strings and timestamps', () => {
    const result: RunResult = { schema: 'ctx.pipeline-result/1', run: ledger.run, pipeline: 'pl:x@1', format: 'table', columns: [{ name: 'tier', type: 'text' }, { name: 'n', type: 'bigint' }], rows: [['Enterprise', 2], ['eu', 3], ['past_due', 1], ['2026-12-15', 4]] };
    expect(ledgerLeaks({ ...ledger, failure: { step: 'a', guard: 'domain', code: 'guard_failed', message: 'unknown value enterprise' } }, result)).toEqual(['failure.message']);
    expect(ledgerLeaks({ ...ledger, steps: { a: { ...ledger.steps['a']!, dropped: { past_due: 1 } } } }, result)).toEqual(['steps.a.dropped.past_due']);
    expect(ledgerLeaks(ledger, result)).toEqual([]);
  });
});

describe('collectorRunner', () => {
  async function fakeBin(body: string): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), 'runner-test-'));
    const bin = join(dir, 'collector');
    await writeFile(bin, `#!/usr/bin/env node\n${body}\n`);
    await chmod(bin, 0o755);
    return bin;
  }

  it('passes the pipeline file and params, and reads the run from stdout even when a guard failed', async () => {
    const bin = await fakeBin(`
      const fs = require('node:fs');
      const a = process.argv.slice(2);
      const file = a[a.indexOf('run') + 1];
      const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
      process.stdout.write(JSON.stringify({ result: null, ledger: { run: 'r', pipeline: doc.id + '@1', status: 'failed', steps: {}, args: a.filter((x) => x !== file) } }));
      process.exit(7);`);
    const run = await collectorRunner({ bin, args: ['--config', 'c.yaml'] }).run(pipeline, { days: 7, label: 'q4' });
    expect(run.ledger).toMatchObject({ pipeline: 'pl:x@1', status: 'failed', args: ['--config', 'c.yaml', 'pipeline', 'run', '--json', '--param', 'days=7', '--param', 'label=q4'] });
  });

  it('explains a missing binary and a run without output', async () => {
    await expect(collectorRunner({ bin: '/nonexistent/collector' }).run(pipeline)).rejects.toThrow(/is not installed or not on PATH/);
    const bin = await fakeBin(`process.stderr.write('config not found\\n'); process.exit(2);`);
    await expect(collectorRunner({ bin }).run(pipeline)).rejects.toThrow(RunnerError);
    await expect(collectorRunner({ bin }).run(pipeline)).rejects.toThrow(/did not return a run: config not found/);
  });
});
