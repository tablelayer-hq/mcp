import { createServer as createHttpServer, type Server } from 'node:http';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { Client } from '@ctx/sdk';
import { createServer } from './server.ts';

// Hosted mode, early access (docs mcp-repo/auth.md): the bearer API key is forwarded
// to the API unchanged; stateless Streamable HTTP, one server per request. OAuth
// token exchange comes later. Tenant mode is the same server inside a customer's
// install, next to its API: it also offers show_answer and run_pipeline, because the
// values stay in the install.

export function startHttp(opts: { apiUrl: string; port: number; host?: string; mode?: 'hosted' | 'tenant' }): Server {
  const http = createHttpServer(async (req, res) => {
    if (req.url === '/healthz') {
      res.writeHead(200).end('ok');
      return;
    }
    if (!req.url?.startsWith('/mcp')) {
      res.writeHead(404).end();
      return;
    }
    const key = req.headers.authorization?.replace(/^Bearer\s+/i, '');
    if (!key) {
      res.writeHead(401, { 'www-authenticate': 'Bearer' }).end();
      return;
    }
    const server = createServer({ client: new Client({ apiKey: key, baseUrl: opts.apiUrl }), mode: opts.mode ?? 'hosted' });
    // Stateless: no session ids (the option must be present and undefined).
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined } as unknown as ConstructorParameters<typeof StreamableHTTPServerTransport>[0]);
    res.on('close', () => {
      void transport.close();
      void server.close();
    });
    await server.connect(transport);
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = chunks.length ? (JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown) : undefined;
    await transport.handleRequest(req, res, body);
  });
  http.listen(opts.port, opts.host ?? '127.0.0.1');
  return http;
}
