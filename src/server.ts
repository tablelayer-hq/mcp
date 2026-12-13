import { readFileSync } from 'node:fs';
import { McpServer, ResourceTemplate } from '@modelcontextprotocol/sdk/server/mcp.js';
import { RESOURCE_MIME_TYPE, registerAppResource, registerAppTool } from '@modelcontextprotocol/ext-apps/server';
import { z } from 'zod';
import { loadBrand } from '@ctx/brand';
import { ApiError, Client } from '@ctx/sdk';
import { SHOW_ANSWER_DESCRIPTION, answerText, buildAnswer, chartProblem, showAnswerShape } from './answer.ts';

// MCP server (docs mcp-repo/tools.md): eight tools, one resource template, one
// prompt. Every tool maps to exactly one public REST call; the server holds no data.
// Local mode adds show_answer and its view (MCP Apps): the agent passes rows it fetched
// itself, so they stay on the user's machine; only definition slugs reach the API.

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

export interface ServerOptions {
  client: Client;
  defaultContext?: string;
  /** Register show_answer and its view. Local (stdio) mode only: its rows must not reach a hosted server. */
  views?: boolean;
}

export function createServer(opts: ServerOptions): McpServer {
  const { client } = opts;
  const server = new McpServer({ name: brand.mcpServerName, version: SERVER_VERSION });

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

  if (opts.views) {
    registerAppTool(
      server,
      'show_answer',
      { title: 'Show answer', description: SHOW_ANSWER_DESCRIPTION, inputSchema: showAnswerShape, annotations: { readOnlyHint: true }, _meta: { ui: { resourceUri: ANSWER_VIEW_URI } } },
      safe(async (a: z.infer<z.ZodObject<typeof showAnswerShape>>) => {
        const problem = a.chart ? chartProblem(a.chart) : null;
        if (problem) return { content: [{ type: 'text' as const, text: `Not shown: ${problem}` }], isError: true };
        const view = await buildAnswer(client, a, brand.productName);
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
