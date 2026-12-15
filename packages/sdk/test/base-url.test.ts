import { loadBrand } from '@ctx/brand';
import { describe, expect, it } from 'vitest';
import { Client, defaultBaseUrl } from '../src/index.ts';

const brand = loadBrand();
const apiUrlVar = `${brand.envPrefix}_API_URL`;
// The expected brand comes from BRAND_MANIFEST when it is set, so the env passed to
// defaultBaseUrl keeps it and leaves out everything else.
const manifest = process.env['BRAND_MANIFEST'];
const env = (vars: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv => (manifest === undefined ? vars : { BRAND_MANIFEST: manifest, ...vars });

function capture(): { fetch: typeof fetch; urls: string[] } {
  const urls: string[] = [];
  const f = (async (input: string | URL | Request) => {
    urls.push(String(input));
    return new Response('# pack', { status: 200 });
  }) as typeof fetch;
  return { fetch: f, urls };
}

describe('default base URL', () => {
  it('is the EU regional API host of the brand domain', () => {
    expect(defaultBaseUrl(env())).toBe(`https://eu.api.${brand.domain}`);
  });

  it('takes the brand API_URL variable over the default', () => {
    expect(defaultBaseUrl(env({ [apiUrlVar]: 'https://us.api.example.test' }))).toBe('https://us.api.example.test');
    expect(defaultBaseUrl(env({ [apiUrlVar]: '' }))).toBe(`https://eu.api.${brand.domain}`);
  });

  it('is used by the client when no baseUrl option is given', async () => {
    const prev = process.env[apiUrlVar];
    delete process.env[apiUrlVar];
    try {
      const { fetch, urls } = capture();
      await new Client({ apiKey: 'k', fetch }).getContext('finance');
      expect(urls[0]).toBe(`https://eu.api.${brand.domain}/v1/contexts/finance`);
    } finally {
      if (prev !== undefined) process.env[apiUrlVar] = prev;
    }
  });

  it('lets the env variable and the baseUrl option override it, option first', async () => {
    const prev = process.env[apiUrlVar];
    process.env[apiUrlVar] = 'http://env.test/';
    try {
      const a = capture();
      await new Client({ apiKey: 'k', fetch: a.fetch }).getContext('finance');
      expect(a.urls[0]).toBe('http://env.test/v1/contexts/finance');
      const b = capture();
      await new Client({ apiKey: 'k', baseUrl: 'http://option.test/', fetch: b.fetch }).getContext('finance');
      expect(b.urls[0]).toBe('http://option.test/v1/contexts/finance');
    } finally {
      if (prev === undefined) delete process.env[apiUrlVar];
      else process.env[apiUrlVar] = prev;
    }
  });
});
