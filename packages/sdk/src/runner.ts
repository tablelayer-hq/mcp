import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadBrand, readEnv } from '@ctx/brand';
import type { Pipeline, PipelineRun } from './pipelines.ts';

// The local runner: the collector on this machine executes a pipeline against the
// sources configured in its own config file, and prints the run as JSON on stdout
// (`<collector> pipeline run <file> --json [--param name=value]...` →
// `{ "result": ctx.pipeline-result/1 | null, "ledger": ctx.pipeline-run/1 }`). Nothing here talks to the
// API; callers send only the ledger on.

export interface PipelineRunner {
  run(pipeline: Pipeline, params?: Record<string, unknown>): Promise<PipelineRun>;
}

export class RunnerError extends Error {}

export interface CollectorRunnerOptions {
  /** Collector executable; default the brand variable COLLECTOR_BIN, else `<cli>-collector` on PATH. */
  bin?: string;
  /** Extra arguments before `pipeline run`, e.g. `['--config', 'path']`. */
  args?: string[];
  timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 16 * 60_000;

export function collectorRunner(opts: CollectorRunnerOptions = {}): PipelineRunner {
  const bin = opts.bin ?? readEnv('COLLECTOR_BIN') ?? `${loadBrand().cli}-collector`;
  return {
    async run(pipeline, params = {}) {
      const dir = await mkdtemp(join(tmpdir(), 'pipeline-'));
      const file = join(dir, 'pipeline.json');
      try {
        await writeFile(file, JSON.stringify(pipeline), { mode: 0o600 });
        const args = [...(opts.args ?? []), 'pipeline', 'run', file, '--json', ...Object.entries(params).flatMap(([k, v]) => ['--param', `${k}=${typeof v === 'string' ? v : JSON.stringify(v)}`])];
        const limit = opts.timeoutMs ?? (pipeline.limits?.maxSeconds ? (pipeline.limits.maxSeconds + 60) * 1000 : DEFAULT_TIMEOUT_MS);
        const { code, stdout, stderr } = await exec(bin, args, limit);
        const run = parseRun(stdout);
        if (run) return run;
        const why = stderr.trim().split('\n').at(-1)?.slice(0, 500) || `exit code ${code}`;
        throw new RunnerError(`the local runner (${bin}) did not return a run: ${why}`);
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
  };
}

function exec(bin: string, args: string[], timeoutMs: number): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (d: string) => (stdout += d));
    child.stderr.setEncoding('utf8').on('data', (d: string) => (stderr += d));
    const timer = setTimeout(() => {
      child.kill('SIGTERM');
      reject(new RunnerError(`the local runner (${bin}) did not finish within ${Math.round(timeoutMs / 1000)} s`));
    }, timeoutMs);
    child.on('error', (err: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      reject(new RunnerError(err.code === 'ENOENT' ? `the local runner (${bin}) is not installed or not on PATH` : `the local runner (${bin}) failed to start: ${err.message}`));
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}

/** The run printed on stdout. On a failed guard the runner exits 7 and still prints the run (status `failed`), so the exit code is not checked here. */
export function parseRun(stdout: string): PipelineRun | null {
  let doc: unknown;
  try {
    doc = JSON.parse(stdout);
  } catch {
    return null;
  }
  if (!doc || typeof doc !== 'object') return null;
  const { result, ledger } = doc as Record<string, unknown>;
  if (!ledger || typeof ledger !== 'object' || typeof (ledger as Record<string, unknown>)['status'] !== 'string') return null;
  return { result: (result ?? null) as PipelineRun['result'], ledger: ledger as PipelineRun['ledger'] };
}
