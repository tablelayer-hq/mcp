#!/usr/bin/env node
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { envVar, readEnv } from '@ctx/brand';
import { Client } from '@ctx/sdk';
import { createServer } from './server.ts';

// Local mode: the user's API key from the environment, stdio transport. Pipelines run
// with the collector on this machine (the brand variable COLLECTOR_BIN names another binary).
const apiKey = readEnv('API_KEY');
if (!apiKey) {
  console.error(`${envVar('API_KEY')} is not set`);
  process.exit(2);
}
const baseUrl = readEnv('API_URL');
const defaultContext = readEnv('DEFAULT_CONTEXT');
const server = createServer({ client: new Client({ apiKey, ...(baseUrl ? { baseUrl } : {}) }), ...(defaultContext ? { defaultContext } : {}), mode: 'local' });
await server.connect(new StdioServerTransport());
