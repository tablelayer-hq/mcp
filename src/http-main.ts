import { readEnv } from '@ctx/brand';
import { startHttp } from './http.ts';

// Hosted mode entry (container image): Streamable HTTP on PORT, API keys forwarded to
// the API named by the brand's API_URL variable. SIGTERM closes the listener so a
// blue/green swap drains open requests. The brand variable MCP_MODE=tenant serves an
// install in the customer's tenant (run_pipeline and show_answer on).
const apiUrl = readEnv('API_URL');
if (!apiUrl) {
  console.error('the API URL variable is not set');
  process.exit(2);
}
const port = Number(process.env['PORT'] ?? 8788);
const mode = readEnv('MCP_MODE') === 'tenant' ? 'tenant' : 'hosted';
const server = startHttp({ apiUrl, port, host: process.env['HOST'] ?? '127.0.0.1', mode });
console.log(JSON.stringify({ level: 'info', msg: 'mcp listening', port, mode }));
const stop = () => {
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 20_000).unref();
};
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
