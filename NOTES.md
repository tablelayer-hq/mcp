# NOTES

- The SDK (`packages/sdk`) and the CLI (`apps/cli`) live here as workspaces; the
  server uses the SDK's public client only. The brand package comes from the public
  collector repository, linked under `.repos/` until it is published.
- Contract: the API's integration suite connects this server over an in-memory MCP
  transport and asserts `get_context` returns the exact bytes of `POST /v1/context`,
  plus `join_path`, `check_query` and the context resource.
- Hosted HTTP mode (`src/http-main.ts`, the container image) is stateless Streamable
  HTTP with API keys forwarded (early access); OAuth token exchange (RFC 8693) is not
  built yet.
- Resource subscriptions are not implemented (optional).
- OPEN: the copyright holder named in `NOTICE`.
