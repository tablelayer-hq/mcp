#!/usr/bin/env node
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { Command } from 'commander';
import { envVar, loadBrand, readEnv } from '@ctx/brand';
import { ApiError, Client, isPipelineHash, ledgerLeaks, ledgerShapeProblems, verifyPackHash, type Pipeline, type PipelineRun } from '@ctx/sdk';
import { collectorRunner, type PipelineRunner } from '@ctx/sdk/runner';

// The CLI: pull a pack into a repo as a generated file with a lock,
// diff against the lock in CI, check SQL, get and run metric pipelines. Names come
// from the brand manifest.

const brand = loadBrand();

interface Lock {
  context: string;
  hash: string;
  graphVersion: number;
  pulledAt: string;
  options: Record<string, unknown>;
}

const credentialsPath = () => join(process.env['XDG_CONFIG_HOME'] ?? join(homedir(), '.config'), brand.cli, 'credentials.json');

async function credentials(): Promise<{ apiKey: string; baseUrl?: string }> {
  const apiKey = readEnv('API_KEY');
  const baseUrl = readEnv('API_URL');
  if (apiKey) return { apiKey, ...(baseUrl ? { baseUrl } : {}) };
  try {
    const stored = JSON.parse(await readFile(credentialsPath(), 'utf8')) as { apiKey: string; baseUrl?: string };
    return { ...stored, ...(baseUrl ? { baseUrl } : {}) };
  } catch {
    throw new Error(`not logged in: run \`${brand.cli} login\` or set ${envVar('API_KEY')}`);
  }
}

async function client(): Promise<Client> {
  const c = await credentials();
  return new Client({ apiKey: c.apiKey, ...(c.baseUrl ? { baseUrl: c.baseUrl } : {}), userAgent: `${brand.cli}-cli/0.1.0` });
}

const cell = (v: unknown) => String(v ?? '').replace(/\|/g, '\\|');

function printRun(run: PipelineRun, out: (s: string) => void): void {
  const r = run.result;
  if (r?.columns.length) {
    out(`| ${r.columns.map((c) => cell(c.label ?? c.name)).join(' | ')} |\n| ${r.columns.map(() => '---').join(' | ')} |\n`);
    for (const row of r.rows) out(`| ${r.columns.map((_, i) => cell(row[i])).join(' | ')} |\n`);
  }
  const l = run.ledger;
  const f = l.failure;
  out(`\n${l.pipeline} run ${l.run}: ${l.status}${f ? ` (${f.guard && f.step ? `${f.guard} on ${f.step}` : f.code}: ${f.message})` : ''}\n`);
  for (const [step, s] of Object.entries(l.steps)) {
    if (s.conservation !== 'holds') out(`${step}: row conservation ${s.conservation}\n`);
    if (s.warning) out(`warning ${step}: ${s.warning}\n`);
  }
}

export function program(out: (s: string) => void = (s) => process.stdout.write(s), runner: () => PipelineRunner = () => collectorRunner()): Command {
  const cli = new Command(brand.cli).description(`${brand.productName} command line`).version('0.1.0');

  cli
    .command('login')
    .description('store an API key (file with mode 0600)')
    .requiredOption('--key <apiKey>')
    .option('--url <baseUrl>')
    .action(async (opts: { key: string; url?: string }) => {
      const path = credentialsPath();
      await mkdir(dirname(path), { recursive: true, mode: 0o700 });
      await writeFile(path, JSON.stringify({ apiKey: opts.key, ...(opts.url ? { baseUrl: opts.url } : {}) }), { mode: 0o600 });
      out(`stored credentials in ${path}\n`);
    });

  cli.command('whoami').action(async () => {
    const meta = await (await client()).meta();
    out(`connected: API ${meta.apiVersion}, pack template ${meta.packTemplate}\n`);
  });

  cli
    .command('pull <context>')
    .description('write the pack as a generated file and record its hash in the lock')
    .option('-o, --out <path>', 'output file', join(brand.dotDir, 'context.md'))
    .option('--trust <trust>')
    .option('--dialect <dialect>')
    .action(async (context: string, opts: { out: string; trust?: string; dialect?: string }) => {
      const pack = await (await client()).getContext(context, { ...(opts.trust ? { trust: opts.trust as never } : {}), ...(opts.dialect ? { dialect: opts.dialect as never } : {}) });
      if (!(await verifyPackHash(pack.markdown))) throw new Error('pack hash does not verify');
      await mkdir(dirname(opts.out), { recursive: true });
      await writeFile(opts.out, pack.markdown);
      const lock: Lock = { context, hash: pack.hash, graphVersion: pack.graphVersion, pulledAt: new Date().toISOString(), options: { trust: opts.trust ?? null, dialect: opts.dialect ?? null, out: opts.out } };
      await writeFile(join(dirname(opts.out), 'lock.json'), `${JSON.stringify(lock, null, 2)}\n`);
      out(`${opts.out}: ${pack.hash} (graph ${pack.graphVersion}, ${pack.tokens} tokens, coverage ${pack.coverage})\n`);
    });

  cli
    .command('diff <context>')
    .description('compare the locked pack with the current one; exit 1 when it changed')
    .option('--lock <path>', 'lock file', join(brand.dotDir, 'lock.json'))
    .action(async (context: string, opts: { lock: string }) => {
      const lock = JSON.parse(await readFile(opts.lock, 'utf8')) as Lock;
      const current = await (await client()).getContext(context);
      if (current.hash === lock.hash) {
        out(`unchanged: ${lock.hash}\n`);
        return;
      }
      const old = await readFile(String(lock.options['out'] ?? join(brand.dotDir, 'context.md')), 'utf8').catch(() => '');
      const heads = (md: string) => new Set([...md.matchAll(/^### (.+)$/gm)].map((m) => m[1]!));
      const before = heads(old);
      const after = heads(current.markdown);
      for (const h of [...after].filter((x) => !before.has(x)).sort()) out(`+ ${h}\n`);
      for (const h of [...before].filter((x) => !after.has(x)).sort()) out(`- ${h}\n`);
      out(`changed: ${lock.hash} -> ${current.hash}\n`);
      process.exitCode = 1;
    });

  cli
    .command('check <file>')
    .description('lint a SQL file against the graph (nothing executes)')
    .option('--dialect <dialect>', 'postgres | snowflake | bigquery', 'postgres')
    .action(async (file: string, opts: { dialect: string }) => {
      const sql = await readFile(file, 'utf8');
      const res = await (await client()).check(sql, { dialect: opts.dialect as never });
      out(await (await client()).checkMarkdown(sql, { dialect: opts.dialect as never }));
      if (res.issues.some((i) => i.severity === 'error')) process.exitCode = 1;
    });

  cli
    .command('import')
    .command('prompt <file>')
    .description('split a prompt file into suggested rules and terms (structure only; nothing goes to a model)')
    .action(async (file: string) => {
      const res = await (await client()).importPrompt(await readFile(file, 'utf8'));
      out(`${res.fragments.length} fragments; created ${res.created.length} suggestions${res.created.length ? `: ${res.created.join(', ')}` : ''}\n`);
      for (const m of res.matches) out(`line ${m.line}: matches existing definition ${m.slug}; review for disagreement\n`);
    });

  const pipeline = cli.command('pipeline').description('metric pipelines: get one, or run it where the data is');

  pipeline
    .command('get <id>')
    .description('print a pipeline document (JSON)')
    .option('--version <n>', 'a specific version')
    .option('-o, --out <path>', 'write to a file instead of stdout')
    .action(async (id: string, opts: { version?: string; out?: string }) => {
      const rec = await (await client()).pipelines.get(id, opts.version ? { version: Number(opts.version) } : {});
      const json = `${JSON.stringify(rec.pipeline, null, 2)}\n`;
      if (!opts.out) return void out(json);
      await writeFile(opts.out, json);
      out(`${opts.out}: ${rec.pipeline.id}@${rec.pipeline.version} (${rec.status})\n`);
    });

  pipeline
    .command('run <id>')
    .description('run a pipeline with the local collector, print the result, and send only the ledger to the API; exit 1 when the run failed or its ledger does not conform')
    .option('--version <n>', 'a specific version')
    .option('--param <name=value>', 'a pipeline parameter (repeatable)', (v: string, acc: string[]) => [...acc, v], [] as string[])
    .option('--tenant', "run in this tenant install's API instead of the local collector")
    .option('--no-report', 'do not send the ledger to the API')
    .option('--json', 'print the run as JSON ({ result, ledger })')
    .action(async (id: string, opts: { version?: string; param: string[]; tenant?: boolean; report: boolean; json?: boolean }) => {
      const params = Object.fromEntries(
        opts.param.map((p) => {
          const i = p.indexOf('=');
          if (i < 1) throw new Error(`--param ${p}: expected name=value`);
          return [p.slice(0, i), p.slice(i + 1)];
        }),
      );
      const api = await client();
      const version = opts.version ? { version: Number(opts.version) } : {};
      let run: PipelineRun;
      let note: string;
      if (opts.tenant) {
        run = await api.pipelines.run(id, { ...version, params });
        note = 'ledger recorded by the install';
      } else {
        const rec = await api.pipelines.get(id, version);
        const review = rec.versions?.find((v) => v.version === rec.version)?.review;
        if (review !== 'approved') throw new Error(`${id} v${rec.version} is ${review ?? 'not reviewed'}; a steward approves a proposed version before it runs`);
        const doc: Pipeline = rec.pipeline;
        run = await runner().run(doc, params);
        const problems = [...ledgerShapeProblems(run.ledger), ...ledgerLeaks(run.ledger, run.result).map((at) => `result value at ${at}`), ...(run.ledger.executor === 'verified-runner' ? [] : ['not marked verified-runner']), ...(!isPipelineHash(rec.pipelineHash) ? ['the API returned no valid pipelineHash'] : run.ledger.pipelineHash === rec.pipelineHash ? [] : ['pipelineHash does not match the pipeline'])];
        if (!opts.report) note = 'ledger not sent (--no-report)';
        else if (problems.length) note = `ledger not sent: ${problems.join('; ')}`;
        else {
          const res = await api.pipelines.reportRun(id, run.ledger);
          note = `ledger recorded as run ${res.run.id}: ${res.conformance.status}${res.conformance.problems.map((p) => `\n- ${p}`).join('')}`;
          if (!res.conformance.ok) process.exitCode = 1;
        }
      }
      if (opts.json) out(`${JSON.stringify(run)}\n`);
      else printRun(run, out);
      process.stderr.write(`${note}\n`);
      if (run.ledger.status === 'failed') process.exitCode = 1;
    });

  return cli;
}

export async function main(argv: string[], out?: (s: string) => void): Promise<number> {
  try {
    await program(out).parseAsync(argv);
    return typeof process.exitCode === 'number' ? process.exitCode : 0;
  } catch (err) {
    console.error(err instanceof ApiError ? `${err.code}: ${err.message}` : err instanceof Error ? err.message : String(err));
    return 2;
  }
}

// Run when executed directly (resolving symlinks and relative paths).
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) process.exitCode = await main(process.argv);
