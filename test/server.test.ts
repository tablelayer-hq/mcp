import { Client as McpClient } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { describe, expect, it } from 'vitest';
import { Client } from '@ctx/sdk';
import { readFileSync } from 'node:fs';
import { ANALYST_PREAMBLE, SERVER_VERSION, createServer } from '../src/server.ts';

// Tool mapping against a stub API: each tool makes exactly one REST call and maps
// problem codes to agent-readable errors.

function stubFetch(routes: Record<string, (req: Request) => Response>) {
  const calls: string[] = [];
  const f = (async (input: string | URL | Request, init?: RequestInit) => {
    const req = new Request(input, init);
    const url = new URL(req.url);
    const key = `${req.method} ${url.pathname}`;
    calls.push(key);
    const h = routes[key];
    return h ? h(req) : new Response(JSON.stringify({ code: 'not_found', detail: 'no route' }), { status: 404 });
  }) as typeof fetch;
  return { f, calls };
}

async function connect(f: typeof fetch) {
  const server = createServer({ client: new Client({ apiKey: 'cxk_test_x', baseUrl: 'http://api.test', fetch: f }), defaultContext: 'finance' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  const client = new McpClient({ name: 't', version: '0' });
  await client.connect(b);
  return client;
}

describe('MCP server', () => {
  it('reports the package version as serverInfo.version', async () => {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string };
    const c = await connect(stubFetch({}).f);
    expect(SERVER_VERSION).toBe(pkg.version);
    expect(c.getServerVersion()?.version).toBe(pkg.version);
  });

  it('get_context returns the pack verbatim with one REST call', async () => {
    const pack = '<!-- ctx-pack sha256:abc graph:1 -->\n# Context: finance\n';
    const { f, calls } = stubFetch({ 'POST /v1/context': () => new Response(pack, { headers: { 'ctx-pack': 'sha256:abc', 'ctx-graph-version': '1', 'ctx-tokens': '5', 'ctx-coverage': 'full' } }) });
    const c = await connect(f);
    const res = (await c.callTool({ name: 'get_context', arguments: { question: 'revenue?' } })) as { content: Array<{ text: string }> };
    expect(res.content[0]!.text).toBe(pack);
    expect(calls).toEqual(['POST /v1/context']);
  });

  it('maps an invalid credential to a readable error', async () => {
    const { f } = stubFetch({ 'POST /v1/check': () => new Response(JSON.stringify({ code: 'unauthorized', detail: 'bad key' }), { status: 401 }) });
    const c = await connect(f);
    const res = (await c.callTool({ name: 'check_query', arguments: { sql: 'select 1' } })) as { isError: boolean; content: Array<{ text: string }> };
    expect(res.isError).toBe(true);
    expect(res.content[0]!.text).toMatch(/credential is missing or invalid/);
  });

  it('publishes the analyst preamble prompt', async () => {
    const c = await connect(stubFetch({}).f);
    const p = await c.getPrompt({ name: 'analyst_preamble', arguments: {} });
    expect((p.messages[0]!.content as { text: string }).text).toBe(ANALYST_PREAMBLE);
  });
});
