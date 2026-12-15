# Changelog

## 0.3.0 (2026-12-16)

Minor: new tools; existing tools are unchanged.

- Metric pipelines (`ctx.pipeline/1`). New tools `get_pipeline`, `propose_pipeline` and `report_pipeline_run` in every mode, and `run_pipeline` in local and tenant modes. `propose_pipeline` takes a certified metric and dimensions; the control plane compiles the pipeline, and the proposed version awaits a steward's review. `run_pipeline` (and `pipeline run`) refuse a version that is not approved; `get_pipeline` shows the review state. `report_pipeline_run` and `run_pipeline` show the conformance status (`conformant`, `nonconformant` with its problems, `unknown_pipeline`). `run_pipeline` returns the result to the agent and sends only the run's ledger (counts and guard outcomes) to the API; a ledger that is not counts-only, carries a result value or is not marked `verified-runner` is not sent. `report_pipeline_run` always records the ledger as `self-reported`. Hosted mode does not offer `run_pipeline`.
- Documents and ledgers are checked with the collector's protocol schemas (`ctx.pipeline/1`, `ctx.pipeline-run/1`): expressions in SampleExpr form, with `in`/`not_in` over another step's column and `{ param }` values.
- `get_pipeline` shows the version's `pipelineHash` (SHA-256 over its JCS form, signed or not), for self-executed ledgers to carry; `run_pipeline` does not send a ledger whose `pipelineHash` differs from it.
- `show_answer` takes a run ledger (`pipeline_run`) and shows each step's row conservation with a badge per guard; runs this server executed are told apart from ledgers an agent passes in (self-reported), and a failed run shows no chart.
- Tenant mode for the HTTP server (brand variable `MCP_MODE=tenant`): offers `run_pipeline` and `show_answer`, since values stay in the install.
- SDK: `client.pipelines.list|get|propose|runs|getRun|reportRun|run|verify|certify|getReview|review`, review states on versions, pipeline and ledger types, `ledgerShapeProblems` and `ledgerLeaks`, and `collectorRunner()` from `@ctx/sdk/runner`. `reportRun` refuses a ledger that is not counts-only.
- CLI: `pipeline get <id>` and `pipeline run <id>` (exit 1 when the run failed or its ledger does not conform).
- Skill `metric-pipeline`: fetch, run or self-execute a pipeline and report its ledger. (#20)
