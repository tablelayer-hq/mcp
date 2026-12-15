import { readFileSync } from 'node:fs';
import { McpServer, ResourceTemplate } from '@modelcontextprotocol/sdk/server/mcp.js';
import { RESOURCE_MIME_TYPE, registerAppResource, registerAppTool } from '@modelcontextprotocol/ext-apps/server';
import { z } from 'zod';
import { loadBrand } from '@ctx/brand';
import { ApiError, Client, isPipelineHash, ledgerLeaks, type Conformance, type PipelineRun, type RunLedger } from '@ctx/sdk';
import { RunnerError, collectorRunner, type PipelineRunner } from '@ctx/sdk/runner';
import { SHOW_ANSWER_DESCRIPTION, answerText, buildAnswer, chartProblem, showAnswerShape } from './answer.ts';
import { ReportedLedger, hashOf, runText, summarize } from './pipeline.ts';
import { PipelineRunLedger } from './protocol/pipeline.ts';

// MCP server (docs mcp-repo/tools.md): eleven tools, one resource template, one
// prompt. Every tool maps to exactly one public REST call; the server holds no data.
// Local mode adds show_answer and its view (MCP Apps): the agent passes rows it fetched
// itself, so they stay on the user's machine; only definition slugs reach the API.
// Local and tenant modes add run_pipeline: the result goes back to the agent, and
// only the run's ledger (counts) goes to the API. Hosted mode offers neither, because
// the values would pass through the hosted server.

export const ANSWER_VIEW_URI = 'ui://answer/view.html';
const viewHtml = (): string => {
  try {
    return readFileSync(new URL('../dist/answer.html', import.meta.url), 'utf8');
  } catch {
    return '<!DOCTYPE html><html><body><p>The answer view is not built. Run <code>pnpm build:view</code>.</p></body></html>';
  }
};

// The release workflow stamps the tag's version into package.json before the image build.
export const SERVER_VERSION = (JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }).version;
const brand = loadBrand();

export const ANALYST_PREAMBLE = [
  `Before writing any query about company data, call get_context with the question.`,
  'Use certified metric SQL and filters verbatim, join only on the joins the pack lists, and cite the definition slugs and the pack hash you used.',
  'Run check_query on your SQL before executing it; treat checks listed as skipped as unchecked.',
  'If a metric you need is listed under Withheld, say it cannot be answered reliably instead of guessing.',
  'If the pack has no definition for what was asked, answer cautiously and call report_gap describing the question in general terms.',
].join('\n');

const Dialect = z.enum(['postgres', 'snowflake', 'bigquery']);
const Trust = z.enum(['certified', 'reviewed', 'draft']);

type ToolResult = { content: Array<{ type: 'text'; text: string }>; isError?: boolean; structuredContent?: Record<string, unknown> };
const text = (t: string, structured?: Record<string, unknown>): ToolResult => ({ content: [{ type: 'text', text: t }], ...(structured ? { structuredContent: structured } : {}) });

export function toolError(err: unknown): ToolResult {
  const name = brand.productName;
  let message = `${name} is temporarily unavailable.`;
  if (err instanceof ApiError) {
    if (err.code === 'unauthorized') message = `${name} credential is missing or invalid.`;
    else if (err.code === 'forbidden_scope') message = `Missing permission: ${err.message}. Ask an admin to grant the scope to this API key.`;
    else if (err.code === 'feature_not_in_plan') message = `Not available on this plan: ${err.message}.`;
    else if (err.code === 'not_found') message = `Not found: ${err.message}.`;
    else if (err.code === 'budget_too_small') message = `Budget too small: ${err.message}.`;
    else if (err.code === 'rate_limited') message = 'Rate limited; retry shortly.';
    else if (err.code === 'invalid_state' && (err.body as { reason?: unknown } | null)?.reason === 'tenant_mode_only')
      message = `This ${name} server runs pipelines only in tenant mode. Run it with your collector (\`${brand.cli} pipeline run\`, or run_pipeline in local mode) and report the ledger.`;
    else if (err.code === 'invalid_state' && (err.body as { reason?: unknown } | null)?.reason === 'pipeline_not_approved')
      message = `Not run: ${err.message}. run_pipeline refuses until a steward approves this version.`;
    else if (err.status < 500) message = `${err.code}: ${err.message}`;
  }
  return { content: [{ type: 'text', text: message }], isError: true };
}

const safe = <A>(fn: (args: A) => Promise<ToolResult>) => async (args: A): Promise<ToolResult> => {
  try {
    return await fn(args);
  } catch (err) {
    return toolError(err);
  }
};

/** local: stdio on the user's machine. tenant: inside the customer's install, next to its API. hosted: our hosted server. */
export type Mode = 'local' | 'tenant' | 'hosted';

export interface ServerOptions {
  client: Client;
  defaultContext?: string;
  /** Default: hosted, or local when `views` is set. */
  mode?: Mode;
  /** Register show_answer and its view. Default: every mode but hosted, whose server must not receive rows. */
  views?: boolean;
  /** Local mode: executes pipelines (default: the collector on PATH). */
  runner?: PipelineRunner;
}

const RECENT_RUNS = 50;

const reviewOf = (rec: { version: number; versions?: Array<{ version: number; review?: string; reviewReason?: string | null }> }) => rec.versions?.find((v) => v.version === rec.version);

/** Why a version may not run yet, or null when a steward approved it. */
function notApproved(id: string, rec: Parameters<typeof reviewOf>[0]): string | null {
  const v = reviewOf(rec);
  if (v?.review === 'approved') return null;
  if (v?.review === 'rejected') return `Not run: ${id} v${rec.version} was rejected in review${v.reviewReason ? ` (${v.reviewReason})` : ''}.`;
  return `Not run: ${id} v${rec.version} awaits a steward's review. run_pipeline refuses until a steward approves it.`;
}

function conformanceText(c: Conformance, id: string): string {
  if (c.status === 'unknown_pipeline') return `Conformance: unknown_pipeline. The ledger's pipelineHash matches no stored version of ${id}; read it again with get_pipeline and copy its pipelineHash.`;
  return `Conformance: ${c.status}.${c.problems.length ? `\n${c.problems.map((p) => `- ${p}`).join('\n')}` : ''}`;
}
/** JSON with sorted keys, so a ledger compares equal after a schema parse reorders it. */
const canonical = (v: unknown): string =>
  Array.isArray(v) ? `[${v.map(canonical).join(',')}]` : v && typeof v === 'object' ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`).join(',')}}` : JSON.stringify(v);

export function createServer(opts: ServerOptions): McpServer {
  const { client } = opts;
  const mode: Mode = opts.mode ?? (opts.views ? 'local' : 'hosted');
  const views = opts.views ?? mode !== 'hosted';
  const server = new McpServer({ name: brand.mcpServerName, version: SERVER_VERSION });
  // Ledgers of runs this server executed, so show_answer can tell them from ones an agent passes in.
  const ranHere = new Map<string, string>();
  const executorOf = (l: RunLedger) => (ranHere.get(l.run) === canonical(l.steps) ? 'runner' : 'agent');

  server.registerTool(
    'get_context',
    {
      description: `Get ${brand.productName} context before writing any query about company data. Use certified SQL verbatim. If a metric is listed under Withheld, say it cannot be answered reliably.`,
      inputSchema: { question: z.string().max(2000), context: z.string().optional(), budget_tokens: z.number().int().min(500).max(32000).optional(), dialect: Dialect.optional(), trust: Trust.optional() },
      annotations: { readOnlyHint: true },
    },
    safe(async (a) => {
      const context = a.context ?? opts.defaultContext;
      const pack =
        a.question.trim() === '' && context
          ? await client.getContext(context, { ...(a.trust ? { trust: a.trust } : {}), ...(a.dialect ? { dialect: a.dialect } : {}) })
          : await client.context({ question: a.question, ...(context ? { context } : {}), ...(a.budget_tokens ? { budgetTokens: a.budget_tokens } : {}), ...(a.dialect ? { dialect: a.dialect } : {}), ...(a.trust ? { trust: a.trust } : {}) });
      return text(pack.markdown, { hash: pack.hash, graphVersion: pack.graphVersion, tokens: pack.tokens, coverage: pack.coverage });
    }),
  );

  server.registerTool(
    'search',
    {
      description: 'Search definitions and datasets by keywords. Returns slugs and keys to use with get_definition and describe_dataset.',
      inputSchema: { query: z.string().min(1).max(500), kinds: z.array(z.enum(['definition', 'dataset'])).optional(), limit: z.number().int().min(1).max(50).optional() },
      annotations: { readOnlyHint: true },
    },
    safe(async (a) => {
      const hits = (await client.search(a.query)).filter((h) => !a.kinds || a.kinds.includes(h['type'] as 'definition' | 'dataset')).slice(0, a.limit ?? 20);
      if (hits.length === 0) return text('No matches.');
      return text(hits.map((h) => (h['type'] === 'definition' ? `- definition ${String(h['slug'])} (${String(h['kind'])}, ${String(h['status'])}, ${String(h['health'])}): ${String(h['name'])}` : `- dataset ${String(h['fqn'])} [${String(h['key'])}]`)).join('\n'));
    }),
  );

  server.registerTool(
    'get_definition',
    { description: 'Read one definition: its current body, status, health and validation.', inputSchema: { slug: z.string().min(1), version: z.number().int().positive().optional() }, annotations: { readOnlyHint: true } },
    safe(async (a) => {
      const d = await client.getDefinition(a.slug);
      const versions = (d['versions'] as Array<{ version: number; body: Record<string, unknown> }>) ?? [];
      const def = d['definition'] as Record<string, unknown>;
      const v = a.version ?? (def['currentVersion'] as number | null) ?? (def['latestVersion'] as number);
      const body = versions.find((x) => x.version === v)?.body ?? {};
      return text(`### ${a.slug} (${String(def['kind'])}, ${String(def['status'])} v${v}, health ${String(def['health'])})\n\n\`\`\`json\n${JSON.stringify(body, null, 2)}\n\`\`\``);
    }),
  );

  server.registerTool(
    'describe_dataset',
    { description: 'Describe a dataset: fields, types, keys and classes (values of sensitive fields are never shown).', inputSchema: { key: z.string().optional(), name: z.string().optional() }, annotations: { readOnlyHint: true } },
    safe(async (a) => {
      let key = a.key;
      if (!key && a.name) {
        const hits = (await client.search(a.name)).filter((h) => h['type'] === 'dataset');
        const exact = hits.filter((h) => String(h['fqn']).toLowerCase().endsWith(a.name!.toLowerCase()));
        if (exact.length !== 1) return text(hits.length ? `Ambiguous, pick one:\n${hits.map((h) => `- ${String(h['fqn'])} [${String(h['key'])}]`).join('\n')}` : 'No dataset matches.');
        key = String(exact[0]!['key']);
      }
      if (!key) return text('Give a dataset key or name.');
      const res = await client.getDataset(key);
      const lines = [`### ${String(res.dataset['fqn'])} (${String(res.dataset['rowCount'] ?? 'unknown')} rows)`, ...(res.dataset['comment'] ? [String(res.dataset['comment'])] : []), '| field | type | notes |', '| --- | --- | --- |'];
      for (const f of res.fields.filter((x) => x['present'] !== false)) {
        const notes = [f['isKey'] ? 'key' : '', f['class'] && f['class'] !== 'none' ? `${String(f['class'])}, values withheld` : '', f['comment'] ? String(f['comment']) : ''].filter(Boolean).join('; ');
        lines.push(`| ${String(f['name'])} | ${String(f['logicalType'])} | ${notes} |`);
      }
      return text(lines.join('\n'));
    }),
  );

  server.registerTool(
    'join_path',
    { description: 'Shortest approved join path between two datasets, with ON clauses and cardinality.', inputSchema: { from: z.string().min(1), to: z.string().min(1) }, annotations: { readOnlyHint: true } },
    safe(async (a) => {
      const res = await client.joinPath(a.from, a.to);
      if (!res.path) return text(`No approved join path between ${a.from} and ${a.to}.`);
      return text(res.path.map((p) => `- ${p.on} (${p.cardinality.replace(/_/g, '-')})`).join('\n') || 'Same dataset.');
    }),
  );

  server.registerTool(
    'check_query',
    { description: 'Check SQL against the semantic layer before running it: unknown or removed identifiers, withheld metrics, unapproved joins, and (on plans with advanced checks) metric misuse and fan-out. Nothing is executed.', inputSchema: { sql: z.string().min(1).max(100_000), dialect: Dialect.default('postgres') }, annotations: { readOnlyHint: true } },
    safe(async (a) => text(await client.checkMarkdown(a.sql, { dialect: a.dialect }))),
  );

  server.registerTool(
    'report_gap',
    { description: 'Report a question the context could not answer, in general terms. Do not include customer values (names, emails, amounts) in the question.', inputSchema: { question: z.string().min(3).max(2000), note: z.string().max(1000).optional(), context: z.string().optional() } },
    safe(async (a) => {
      const res = await client.reportGap(a.question, a.note);
      return text(`Gap recorded (${res.key}). A data steward will review it.`);
    }),
  );

  server.registerTool(
    'propose_definition',
    { description: 'Propose a new definition (metric, filter, dimension, term, rule or example). It lands as a suggestion for people to review; it is never certified by this call.', inputSchema: { body: z.record(z.string(), z.unknown()) } },
    safe(async (a) => {
      const res = await client.proposeDefinition(a.body);
      return text(`Proposed ${res.slug} v${res.version} as a suggestion.`);
    }),
  );

  server.registerTool(
    'get_pipeline',
    {
      description: 'Read a metric pipeline (ctx.pipeline/1): its sources, steps, guards, review status and pipelineHash. Run it with run_pipeline where offered, or follow it step by step with your own tools and report the ledger with report_pipeline_run, copying pipelineHash into it.',
      inputSchema: { id: z.string().min(1).describe('Pipeline id, e.g. pl:support_load_by_usage_tier'), version: z.number().int().positive().optional() },
      annotations: { readOnlyHint: true },
    },
    safe(async (a) => {
      const rec = await client.pipelines.get(a.id, a.version ? { version: a.version } : {});
      const p = rec.pipeline;
      const lines = [
        `### ${p.id}@${p.version}${p.title ? `: ${p.title}` : ''} (${rec.status}${p.signature ? ', signed' : ', unsigned'})`,
        !isPipelineHash(rec.pipelineHash)
          ? 'pipelineHash: not available, so a self-executed run cannot be reported yet'
          : hashOf(p) !== rec.pipelineHash
            ? `pipelineHash: ${rec.pipelineHash} does not match this document (${hashOf(p) ?? 'it does not parse as ctx.pipeline/1'}); do not run or report it until the pipeline is compiled again`
            : `pipelineHash: ${rec.pipelineHash} (copy it into the ledger if you run the steps yourself)`,
        `Review: ${reviewOf(rec)?.review ?? 'unknown'}${reviewOf(rec)?.review === 'proposed' ? ' (awaits a steward; it cannot run, verify or be certified until approved)' : reviewOf(rec)?.review === 'rejected' && reviewOf(rec)?.reviewReason ? ` (${reviewOf(rec)!.reviewReason})` : ''}`,
        `Versions: ${(rec.versions ?? []).map((v) => v.version).join(', ') || p.version}${rec.summary?.currentVersion ? ` (certified: v${rec.summary.currentVersion})` : ' (none certified)'}`,
        ...(rec.outdated ?? []).map((o) => `Outdated: ${o} is no longer certified at the version this pipeline used; propose it again.`),
        ...(rec.status !== 'certified' && rec.certification?.blockers.length ? [`Not certifiable yet: ${rec.certification.blockers.join('; ')}`] : []),
        ...(p.derivedFrom?.length ? [`Derived from ${p.derivedFrom.map((d) => `${d.definition} v${d.version}`).join(', ')}`] : []),
        '',
        ...p.steps.map((s, i) => `${i + 1}. ${s.id} (${s.op})${s.guards && Object.keys(s.guards).length ? `, guards: ${Object.keys(s.guards).join(', ')}` : ''}`),
        '',
        '```json',
        JSON.stringify(p, null, 2),
        '```',
      ];
      return text(lines.join('\n'), rec as unknown as Record<string, unknown>);
    }),
  );

  server.registerTool(
    'propose_pipeline',
    {
      description:
        'Propose a metric pipeline for a certified metric, grouped by up to 10 dimensions. The control plane compiles it from the certified definitions and approved joins, deterministically. The version awaits a steward\'s review: until it is approved it cannot run (run_pipeline refuses), verify or be certified; this call never approves or certifies it.',
      inputSchema: { metric: z.string().min(1).describe('Slug of a certified metric definition'), dimensions: z.array(z.string().min(1)).max(10).optional().describe('Slugs of dimension definitions to group by') },
    },
    safe(async (a) => {
      const res = await client.pipelines.propose({ metric: a.metric, ...(a.dimensions ? { dimensions: a.dimensions } : {}) });
      const v = `${res.id} v${res.version}`;
      const msg =
        res.review === 'rejected'
          ? `${v} was rejected in review${res.reason ? `: ${res.reason}` : ''}. Change the metric or dimensions, or ask a steward.`
          : res.review === 'approved'
            ? `${v} ${res.created ? 'is compiled and' : 'already exists and is'} approved. It needs a verify run on the collector and a steward's certification before it is official.`
            : `${res.created ? 'Proposed' : 'Already proposed:'} ${v}. It awaits a steward's review; run_pipeline refuses it until a steward approves it, and only then can it be verified and certified.`;
      return text(msg, { ...res });
    }),
  );

  server.registerTool(
    'report_pipeline_run',
    {
      description:
        'Report the ledger (ctx.pipeline-run/1) of a pipeline you executed yourself, for the conformance check. The ledger holds row counts and guard outcomes per step only: never values, names, emails or result rows. The run is recorded as self-reported.',
      inputSchema: { id: z.string().min(1).describe('Pipeline id'), ledger: ReportedLedger },
    },
    safe(async (a) => {
      if (!a.ledger.pipeline.startsWith(`${a.id}@`)) return { content: [{ type: 'text' as const, text: `Not reported: the ledger is for ${a.ledger.pipeline}, not ${a.id}.` }], isError: true };
      const res = await client.pipelines.reportRun(a.id, { ...a.ledger, executor: 'self-reported' });
      const c = res.conformance;
      return text(`Ledger recorded as run ${res.run.id} (self-reported). ${conformanceText(c, a.id)}`, { run: res.run.id, conformance: c });
    }),
  );

  if (mode !== 'hosted') {
    const runner = mode === 'local' ? (opts.runner ?? collectorRunner()) : null;
    server.registerTool(
      'run_pipeline',
      {
        description:
          mode === 'local'
            ? 'Run a metric pipeline with the collector on this machine and get its result. Only versions a steward approved run. The result stays here; only the run ledger (counts and guard outcomes) is sent to the API. Show the answer with show_answer and pass the ledger as pipeline_run.'
            : 'Run a metric pipeline inside this install and get its result. Only versions a steward approved run. The result stays in the install. Show the answer with show_answer and pass the ledger as pipeline_run.',
        inputSchema: { id: z.string().min(1).describe('Pipeline id'), version: z.number().int().positive().optional(), params: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional() },
      },
      safe(async (a) => {
        let run: PipelineRun;
        let reported: string;
        if (runner) {
          const rec = await client.pipelines.get(a.id, a.version ? { version: a.version } : {});
          const refused = notApproved(a.id, rec);
          if (refused) return { content: [{ type: 'text' as const, text: refused }], isError: true };
          try {
            run = await runner.run(rec.pipeline, a.params ?? {});
          } catch (err) {
            if (err instanceof RunnerError) return { content: [{ type: 'text' as const, text: err.message }], isError: true };
            throw err;
          }
          const ledger = PipelineRunLedger.safeParse(run.ledger);
          const leaks = ledger.success ? ledgerLeaks(run.ledger, run.result) : [];
          if (!ledger.success) reported = 'The ledger was not sent: it is not a counts-only ledger.';
          else if (leaks.length) reported = `The ledger was not sent: it carries result values at ${leaks.join(', ')}.`;
          else if (!isPipelineHash(rec.pipelineHash)) reported = 'The ledger was not sent: the API returned no valid pipelineHash for this version.';
          else if (hashOf(rec.pipeline) !== rec.pipelineHash) reported = 'The ledger was not sent: the API\'s pipelineHash is not the hash of the document it served.';
          else if (run.ledger.pipelineHash !== rec.pipelineHash) reported = `The ledger was not sent: its pipelineHash is not the hash of ${rec.pipeline.id}@${rec.pipeline.version}.`;
          else if (run.ledger.executor !== 'verified-runner') reported = 'The ledger was not sent: the runner did not mark it verified-runner.';
          else {
            const res = await client.pipelines.reportRun(a.id, run.ledger);
            reported = `Ledger recorded as run ${res.run.id}. ${conformanceText(res.conformance, a.id)}`;
          }
        } else {
          run = await client.pipelines.run(a.id, { ...(a.version ? { version: a.version } : {}), ...(a.params ? { params: a.params } : {}) });
          reported = 'Ledger recorded by this install.';
        }
        ranHere.set(run.ledger.run, canonical(run.ledger.steps));
        if (ranHere.size > RECENT_RUNS) ranHere.delete(ranHere.keys().next().value!);
        const summary = summarize(run.ledger, 'runner');
        return text(runText(run, summary, reported), { result: run.result, ledger: run.ledger, summary });
      }),
    );
  }

  server.registerResource(
    'context',
    new ResourceTemplate('ctx://contexts/{slug}', {
      list: async () => {
        try {
          return { resources: (await client.listContexts()).map((c) => ({ uri: `ctx://contexts/${c.slug}`, name: c.name, mimeType: 'text/markdown' })) };
        } catch {
          return { resources: [] };
        }
      },
    }),
    { description: 'A named context pack', mimeType: 'text/markdown' },
    async (uri, vars) => {
      const pack = await client.getContext(String(vars['slug']));
      return { contents: [{ uri: uri.href, mimeType: 'text/markdown', text: pack.markdown }] };
    },
  );

  if (views) {
    registerAppTool(
      server,
      'show_answer',
      { title: 'Show answer', description: SHOW_ANSWER_DESCRIPTION, inputSchema: showAnswerShape, annotations: { readOnlyHint: true }, _meta: { ui: { resourceUri: ANSWER_VIEW_URI } } },
      safe(async (a: z.infer<z.ZodObject<typeof showAnswerShape>>) => {
        const problem = a.chart ? chartProblem(a.chart) : null;
        if (problem) return { content: [{ type: 'text' as const, text: `Not shown: ${problem}` }], isError: true };
        const view = await buildAnswer(client, a, brand.productName, executorOf);
        return text(answerText(view), view as unknown as Record<string, unknown>);
      }),
    );
    registerAppResource(server, `${brand.productName} answer view`, ANSWER_VIEW_URI, { mimeType: RESOURCE_MIME_TYPE }, async () => ({
      contents: [{ uri: ANSWER_VIEW_URI, mimeType: RESOURCE_MIME_TYPE, text: viewHtml() }],
    }));
  }

  server.registerPrompt('analyst_preamble', { description: 'How to use the context tools when answering data questions', argsSchema: { context: z.string().optional() } }, async (a) => ({
    messages: [{ role: 'user', content: { type: 'text', text: `${ANALYST_PREAMBLE}${a.context ? `\nUse the context "${a.context}".` : ''}` } }],
  }));

  return server;
}
