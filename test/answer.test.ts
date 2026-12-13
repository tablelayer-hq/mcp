import { Client as McpClient } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { describe, expect, it } from 'vitest';
import { Client } from '@ctx/sdk';
import { ANSWER_VIEW_URI, createServer } from '../src/server.ts';
import { formatValue } from '../src/format.ts';

// show_answer: trust comes from the API by slug, rows never go to the API, and the
// text answer is complete without the view.

type Result = { isError?: boolean; content: Array<{ text: string }>; structuredContent?: Record<string, any> };

function api(defs: Record<string, { status: string; health?: string; name?: string; owner?: string }>) {
  const calls: string[] = [];
  const f = (async (input: string | URL | Request, init?: RequestInit) => {
    const req = new Request(input, init);
    const url = new URL(req.url);
    calls.push(`${req.method} ${url.pathname}`);
    const slug = decodeURIComponent(url.pathname.split('/').pop() ?? '');
    const d = defs[slug];
    if (req.method !== 'GET' || !url.pathname.startsWith('/v1/definitions/') || !d) return new Response(JSON.stringify({ code: 'not_found', detail: `no ${slug}` }), { status: 404 });
    return Response.json({
      definition: { slug, kind: 'metric', status: d.status, health: d.health ?? 'healthy', currentVersion: 2, latestVersion: 2, ...(d.owner ? { owner: d.owner } : {}) },
      versions: [{ version: 2, body: { name: d.name ?? slug } }],
    });
  }) as typeof fetch;
  return { f, calls };
}

async function connect(f: typeof fetch, views = true) {
  const server = createServer({ client: new Client({ apiKey: 'cxk_test_x', baseUrl: 'http://api.test', fetch: f }), views });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  const client = new McpClient({ name: 't', version: '0' });
  await client.connect(b);
  return client;
}

const revenue = {
  question: 'How is revenue tracking this month?',
  title: 'Net revenue per day, December so far',
  answer_text: 'You are at €1.36M, 94% of the pace needed for the €4.5M target.',
  definitions: ['net-revenue'],
  freshness: 'Data to 10 Dec, 23:00',
  chart: {
    type: 'line',
    x: 'day',
    y: ['revenue'],
    rows: [
      { day: '1 Dec', revenue: 135000 },
      { day: '2 Dec', revenue: 140000 },
      { day: '3 Dec', revenue: 130000 },
    ],
    format: { prefix: '€' },
    reference_lines: [{ value: 145000, label: 'Daily pace needed' }],
  },
  follow_ups: ['Split by region'],
};

describe('show_answer', () => {
  it('is offered with its view only in local mode', async () => {
    const local = await connect(api({}).f, true);
    const tool = (await local.listTools()).tools.find((t) => t.name === 'show_answer');
    expect(tool?._meta?.['ui']).toEqual({ resourceUri: ANSWER_VIEW_URI });
    const res = await local.readResource({ uri: ANSWER_VIEW_URI });
    expect(res.contents[0]!.mimeType).toBe('text/html;profile=mcp-app');

    const hosted = await connect(api({}).f, false);
    expect((await hosted.listTools()).tools.map((t) => t.name)).not.toContain('show_answer');
  });

  it('labels a certified definition as official, from the API, sending no rows', async () => {
    const { f, calls } = api({ 'net-revenue': { status: 'certified', name: 'Net revenue', owner: 'Finance data' } });
    const c = await connect(f);
    const res = (await c.callTool({ name: 'show_answer', arguments: revenue })) as Result;
    expect(res.isError).toBeFalsy();
    expect(calls).toEqual(['GET /v1/definitions/net-revenue']);
    expect(res.structuredContent!['trust']).toMatchObject({ level: 'official', label: 'Official definition of Net revenue · Finance data' });
    expect(res.structuredContent!['chart'].rows).toHaveLength(3);
  });

  it('returns a complete text answer for clients without views', async () => {
    const c = await connect(api({ 'net-revenue': { status: 'certified', name: 'Net revenue' } }).f);
    const text = ((await c.callTool({ name: 'show_answer', arguments: revenue })) as Result).content[0]!.text;
    expect(text).toContain('You are at €1.36M');
    expect(text).toContain('| day | revenue |');
    expect(text).toContain('| 2 Dec | €140,000 |');
    expect(text).toMatch(/Source: .+ · Official definition of Net revenue · Data to 10 Dec, 23:00$/);
  });

  it('does not let the model claim trust: drafts and unknown slugs are labelled as such', async () => {
    const c = await connect(api({ 'net-revenue': { status: 'draft', name: 'Net revenue' } }).f);
    const res = (await c.callTool({ name: 'show_answer', arguments: { ...revenue, definitions: ['net-revenue', 'made-up'] } })) as Result;
    expect(res.structuredContent!['trust'].level).toBe('unofficial');
    expect(res.structuredContent!['trust'].label).toBe('Net revenue is draft; no official definition of made-up');
  });

  it('shows no chart for a withheld definition', async () => {
    const c = await connect(api({ churn: { status: 'certified', health: 'withheld', name: 'Churn rate' } }).f);
    const res = (await c.callTool({ name: 'show_answer', arguments: { ...revenue, definitions: ['churn'] } })) as Result;
    expect(res.structuredContent!['chart']).toBeNull();
    expect(res.structuredContent!['trust'].level).toBe('withheld');
    expect(res.structuredContent!['notices'][0]).toMatchObject({ tone: 'bad' });
  });

  it('says when no definition was used', async () => {
    const { f, calls } = api({});
    const c = await connect(f);
    const res = (await c.callTool({ name: 'show_answer', arguments: { ...revenue, definitions: [] } })) as Result;
    expect(calls).toEqual([]);
    expect(res.structuredContent!['trust']).toMatchObject({ level: 'none', label: 'No official definition was used' });
  });

  it('refuses a chart whose columns are not in its rows', async () => {
    const c = await connect(api({}).f);
    const res = (await c.callTool({ name: 'show_answer', arguments: { ...revenue, chart: { ...revenue.chart, y: ['net'] } } })) as Result;
    expect(res.isError).toBe(true);
    expect(res.content[0]!.text).toMatch(/"net", which no row has/);
  });

  it('formats numbers with commas, prefix and sign', () => {
    expect(formatValue(1360000, { prefix: '€' })).toBe('€1,360,000');
    expect(formatValue(-2.66, { suffix: '%', decimals: 1 })).toBe('−2.7%');
  });
});
