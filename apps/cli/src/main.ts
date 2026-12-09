#!/usr/bin/env node
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { Command } from 'commander';
import { envVar, loadBrand, readEnv } from '@ctx/brand';
import { ApiError, Client, verifyPackHash } from '@ctx/sdk';

// The CLI: pull a pack into a repo as a generated file with a lock,
// diff against the lock in CI, check SQL. Names come from the brand manifest.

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

export function program(out: (s: string) => void = (s) => process.stdout.write(s)): Command {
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
