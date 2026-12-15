import { loadBrand, readEnv } from '@ctx/brand';
import { Pipelines } from './pipelines.ts';

export * from './pipelines.ts';

// TypeScript SDK over the public REST API. It talks only to /v1 and
// carries no product name: the brand reaches users through the package name.

export interface ClientOptions {
  apiKey: string;
  baseUrl?: string;
  fetch?: typeof fetch;
  userAgent?: string;
}

export interface PackRequest {
  question?: string;
  context?: string;
  dialect?: 'postgres' | 'snowflake' | 'bigquery';
  budgetTokens?: number;
  trust?: 'certified' | 'reviewed' | 'draft';
  include?: Array<'rules' | 'definitions' | 'datasets' | 'joins' | 'values' | 'examples'>;
  retrieval?: 'hybrid' | 'lexical';
}

export interface Pack {
  markdown: string;
  hash: string;
  graphVersion: number;
  tokens: number;
  coverage: 'full' | 'partial' | 'none';
  retrieval: string;
}

export interface CheckIssue {
  check: string;
  severity: 'error' | 'warning';
  message: string;
  ref?: string;
}

export interface CheckResult {
  issues: CheckIssue[];
  checksRun: string[];
  checksSkipped: string[];
  parsed: boolean;
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly requestId: string | null;
  readonly body: unknown;
  constructor(status: number, code: string, message: string, requestId: string | null, body: unknown) {
    super(message);
    this.status = status;
    this.code = code;
    this.requestId = requestId;
    this.body = body;
  }
}

/** The hosted API's regional host. The edge serves the API only at a regional host. */
export const DEFAULT_REGION = 'eu';

/**
 * The base URL used when no `baseUrl` option is given: the brand's `API_URL` variable
 * when set, else the hosted EU regional API (`https://eu.api.<domain>`).
 */
export function defaultBaseUrl(env: NodeJS.ProcessEnv = process.env): string {
  const brand = loadBrand(env);
  return readEnv('API_URL', env, brand) ?? `https://${DEFAULT_REGION}.api.${brand.domain}`;
}

export class Client {
  private readonly opts: ClientOptions;
  private readonly base: string;
  /** Metric pipelines: get, propose, report a run's ledger, run in a tenant install. */
  readonly pipelines: Pipelines;

  constructor(opts: ClientOptions) {
    if (!opts.apiKey) throw new Error('apiKey is required');
    this.opts = opts;
    this.base = (opts.baseUrl ?? defaultBaseUrl()).replace(/\/$/, '');
    this.pipelines = new Pipelines((method, path, body) => this.request(method, path, body));
  }

  private async request(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Response> {
    const res = await (this.opts.fetch ?? fetch)(`${this.base}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${this.opts.apiKey}`,
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...(this.opts.userAgent ? { 'user-agent': this.opts.userAgent } : {}),
        ...headers,
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    if (res.status >= 400) {
      let json: Record<string, unknown> = {};
      try {
        json = (await res.json()) as Record<string, unknown>;
      } catch {
        json = {};
      }
      throw new ApiError(res.status, String(json['code'] ?? 'error'), String(json['detail'] ?? res.statusText), res.headers.get('ctx-request-id'), json);
    }
    return res;
  }

  private static packFrom(res: Response, markdown: string): Pack {
    return {
      markdown,
      hash: res.headers.get('ctx-pack') ?? '',
      graphVersion: Number(res.headers.get('ctx-graph-version') ?? 0),
      tokens: Number(res.headers.get('ctx-tokens') ?? 0),
      coverage: (res.headers.get('ctx-coverage') ?? 'none') as Pack['coverage'],
      retrieval: res.headers.get('ctx-retrieval') ?? 'hybrid',
    };
  }

  /** Compiles a pack for a question and/or a named context. */
  async context(req: PackRequest): Promise<Pack> {
    const res = await this.request('POST', '/v1/context', req);
    return Client.packFrom(res, await res.text());
  }

  /** A named context's pack (no question). */
  async getContext(slug: string, opts: { trust?: PackRequest['trust']; dialect?: PackRequest['dialect'] } = {}): Promise<Pack> {
    const q = new URLSearchParams(Object.entries(opts).filter(([, v]) => v !== undefined) as Array<[string, string]>);
    const res = await this.request('GET', `/v1/contexts/${encodeURIComponent(slug)}${q.size ? `?${q}` : ''}`);
    return Client.packFrom(res, await res.text());
  }

  async listContexts(): Promise<Array<{ slug: string; name: string; trust: string; dialect: string }>> {
    return ((await (await this.request('GET', '/v1/contexts')).json()) as { contexts: Array<{ slug: string; name: string; trust: string; dialect: string }> }).contexts;
  }

  async check(sql: string, opts: { dialect?: PackRequest['dialect'] } = {}): Promise<CheckResult> {
    return (await (await this.request('POST', '/v1/check', { sql, dialect: opts.dialect ?? 'postgres', format: 'json' })).json()) as CheckResult;
  }

  async checkMarkdown(sql: string, opts: { dialect?: PackRequest['dialect'] } = {}): Promise<string> {
    return (await this.request('POST', '/v1/check', { sql, dialect: opts.dialect ?? 'postgres', format: 'markdown' })).text();
  }

  async search(q: string): Promise<Array<Record<string, unknown>>> {
    return ((await (await this.request('GET', `/v1/search?q=${encodeURIComponent(q)}`)).json()) as { results: Array<Record<string, unknown>> }).results;
  }

  async listDefinitions(): Promise<Array<Record<string, unknown>>> {
    return ((await (await this.request('GET', '/v1/definitions')).json()) as { definitions: Array<Record<string, unknown>> }).definitions;
  }

  async getDefinition(slug: string): Promise<Record<string, unknown>> {
    return (await (await this.request('GET', `/v1/definitions/${encodeURIComponent(slug)}`)).json()) as Record<string, unknown>;
  }

  async proposeDefinition(body: Record<string, unknown>): Promise<{ slug: string; version: number }> {
    return (await (await this.request('POST', '/v1/definitions', body)).json()) as { slug: string; version: number };
  }

  async getDataset(key: string): Promise<{ dataset: Record<string, unknown>; fields: Array<Record<string, unknown>> }> {
    return (await (await this.request('GET', `/v1/datasets/${encodeURIComponent(key)}`)).json()) as { dataset: Record<string, unknown>; fields: Array<Record<string, unknown>> };
  }

  async joinPath(from: string, to: string): Promise<{ path: Array<{ key: string; on: string; cardinality: string }> | null }> {
    return (await (await this.request('GET', `/v1/joins/path?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`)).json()) as { path: Array<{ key: string; on: string; cardinality: string }> | null };
  }

  async importPrompt(text: string): Promise<{ fragments: Array<{ kind: string; text: string; line: number }>; created: string[]; matches: Array<{ line: number; slug: string }> }> {
    return (await (await this.request('POST', '/v1/imports', { kind: 'prompt', text, mode: 'structure' })).json()) as { fragments: Array<{ kind: string; text: string; line: number }>; created: string[]; matches: Array<{ line: number; slug: string }> };
  }

  async reportGap(question: string, note?: string): Promise<{ key: string }> {
    return (await (await this.request('POST', '/v1/gaps', { question, ...(note ? { note } : {}) })).json()) as { key: string };
  }

  async meta(): Promise<{ apiVersion: string; packTemplate: number; productName: string }> {
    return (await (await this.request('GET', '/v1/meta')).json()) as { apiVersion: string; packTemplate: number; productName: string };
  }
}

/** Verifies a pack hash: drop the header line and hash the rest. */
export async function verifyPackHash(markdown: string): Promise<boolean> {
  const nl = markdown.indexOf('\n');
  const header = markdown.slice(0, nl);
  const m = /sha256:([0-9a-f]{64})/.exec(header);
  if (!m) return false;
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(markdown.slice(nl + 1)));
  return Buffer.from(digest).toString('hex') === m[1];
}
