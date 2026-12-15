---
name: {{cli}}-metric-pipeline
description: Fetch, run or self-execute a {{productName}} metric pipeline (ctx.pipeline/1) and report its ledger. Use when a pack or the user names a pipeline (`pl:…`), or a metric needs data from several systems.
---

# Metric pipeline

A pipeline is a JSON document (`ctx.pipeline/1`) that fetches from APIs and databases, then normalises, filters, joins, groups and reports, with guards that stop rows from disappearing unnoticed. A run has two parts:

- the **result** (the metric values): it stays where it was computed;
- the **ledger** (row counts and guard outcomes per step): the only part that goes to the API.

1. Find the pipeline. The pack for a question says "this metric has a certified pipeline: `pl:…@N`". Read it with `get_pipeline`; its `Review` line must say `approved` before it can run.
2. Run it, in one of two ways.
   - **Delegated** (preferred), where `run_pipeline` is offered (local and tenant modes): call it with the id and any `params`. It returns the result and the ledger, and has already sent the ledger.
   - **Self-executed**, where `run_pipeline` is not offered: follow the steps in order with your own tools. For every step, count `rows_in`, `rows_out`, the rows dropped and added by reason (`dropped: { predicate_false, null_predicate, null_key, no_match, … }`), and set `conservation` to `holds` when `rows_in = rows_out + dropped − added`, `violated` when it does not, `unverifiable` for an opaque `sql` step. Apply each `nulls` / `keyNulls` decision as written; never use `NOT IN` over a list or subquery that can hold NULL (`not_in` with `from` is an anti-join with explicit null handling). Check each guard the step lists and record `pass`, `warn` or `fail` under the step's `guards`; measurements (`matched`, `pages`, `groups`, `failed_casts`, …) go under `counts`, rates under `ratios`. Stop at the first failed guard whose severity is `fail`: there is no partial result.
3. If you self-executed, call `report_pipeline_run` with the ledger. It is recorded as self-reported.
4. Show the answer with `show_answer` and pass the ledger as `pipeline_run`, so the guard badges appear next to the number.
5. If the run failed, say which guard failed on which step and do not give the number. If it passed with warnings, give the number and the warnings.

The ledger is `ctx.pipeline-run/1`: `schema`, `run` (`plr_` plus 10 to 40 lower-case letters or digits), `pipeline` (`<id>@<version>`), `pipelineHash` (copy it from `get_pipeline`; a hash that matches no stored version is reported as `unknown_pipeline`), `executor` (`self-reported` when you ran it), `signed`, `status` (`ok`, `ok_with_warnings`, `failed`, `unverified`), `startedAt`, `finishedAt`, `window`, `failure` (`step`, `guard`, a snake_case `code`, `message`), `warnings` (a count) and `steps`. Each step has `op`, `rows_in`, `rows_out`, `dropped`, `added`, `counts`, `ratios`, `conservation`, `guards`, `ms`, and optionally `complete`, `opaque`, `window` and `warning`. Messages and warnings are short templates of guard names and numbers, such as `matchRate 0.971 >= 0.9`. Never put values in a ledger: no names, emails, ids, amounts, category values or result rows.

To propose a new pipeline, find the certified metric and the dimensions to group by (`search`, `get_definition`), then call `propose_pipeline` with their slugs. The control plane compiles it along approved joins. Your proposal awaits a steward's review: until a steward approves it, `run_pipeline` refuses it and it cannot be verified or certified. Tell the user it is waiting for review; never claim it is approved or certified.

After `report_pipeline_run` (or `run_pipeline` in local mode), read the conformance status: `conformant` means the ledger matches the pipeline; `nonconformant` lists what is missing or wrong, so fix the run and report again; `unknown_pipeline` means its `pipelineHash` matches no stored version, so read the pipeline again with `get_pipeline` and copy its `pipelineHash`.

From a terminal: `{{cli}} pipeline get <id>` prints the document; `{{cli}} pipeline run <id> [--param name=value]` runs it with the local collector and sends only the ledger.
