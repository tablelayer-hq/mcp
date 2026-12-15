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
- Pipelines: `src/protocol/` is vendored from the collector's `@ctx/protocol`:
  `pipeline.ts` and `jcs.ts` whole, and `computePipelineHash` from `signing.ts`
  (`hash.ts`). The lines under each `// VENDORED` header are byte-for-byte the source,
  and `test/protocol.test.ts` checks their SHA-256 and the golden hash vector
  (`test/fixtures/pipeline-hash-vector.json`). Re-sync from the collector, never edit
  here; replace the copy with the `@ctx/protocol` import once it is published. The
  local runner prints `{ result, ledger }` for `pipeline run <file> --json` and exits
  7 on a failed guard. The REST shapes follow the platform API: `POST /v1/pipelines` compiles from
  `{ metric, dimensions }`; `POST /runs` takes `{ ledger, executor: runner | agent }`
  and answers `{ run, conformance: { ok, status, problems } }`; `POST /run` answers
  409 `tenant_mode_only` outside tenant installs and returns columns as names.
  `GET /v1/pipelines/{id}` returns `pipelineHash`, which `run_pipeline` and
  `get_pipeline` check against `computePipelineHash` of the document served.
- OPEN: the copyright holder named in `NOTICE`.
