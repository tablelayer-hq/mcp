# MCP server and skills

An MCP server that gives agents governed context for data questions: certified
definitions, where the data lives, approved joins and a query check. It holds no
data; every tool maps to one call of the public REST API.

## Tools

`get_context`, `search`, `get_definition`, `describe_dataset`, `join_path`,
`check_query`, `report_gap`, `propose_definition`, `get_pipeline`,
`propose_pipeline`, `report_pipeline_run`; the resource `ctx://contexts/{slug}`; the
prompt `analyst_preamble`.

Local mode also offers `show_answer`, an MCP Apps tool with one view
(`ui://answer/view.html`): after the agent runs a query through the customer's own
warehouse connector, it passes the answer and rows to draw a line, bar, figure or
table. The rows stay on the user's machine; only definition slugs go to the API, and
the server, not the model, states whether each definition is official. Every call
also returns the full answer as text for clients without views. Hosted mode does not
offer it, because the rows would reach the hosted server.

### Metric pipelines

A metric pipeline (`ctx.pipeline/1`) fetches from APIs and databases, then
normalises, filters, joins, groups and reports, with guards against rows lost on the
way. A run has a **result** (the values), which stays where it ran, and a **ledger**
(row counts and guard outcomes per step), the only part sent to the API.

- `get_pipeline` reads a pipeline: its document, `pipelineHash`, versions, outdated
  definitions and what blocks certifying it. `propose_pipeline` asks the control
  plane to compile one from a certified metric and dimensions; the version awaits a
  steward's review, and only approved versions run, verify or certify.
  `run_pipeline` refuses a version that is not approved. `report_pipeline_run` sends the ledger of a run the agent
  executed with its own tools, recorded as self-reported, and shows the conformance
  check's status (`conformant`, `nonconformant` with its problems, or
  `unknown_pipeline` when the ledger's `pipelineHash` matches no stored version). All
  modes.
- `run_pipeline` runs a pipeline and returns the result to the agent. In local mode
  the collector on the machine runs it (`<cli>-collector pipeline run <file> --json`;
  the brand variable `COLLECTOR_BIN` names another binary; it exits 7 on a failed
  guard and still prints the run), and only the ledger goes to the API. A ledger that
  is not counts-only, contains a text value from the result, is not marked
  `verified-runner` or has another `pipelineHash` is not sent. In tenant mode the
  install's own API runs it; a server that is not a tenant install answers that
  pipelines run on the collector. Hosted mode does not offer it, for the same reason
  as `show_answer`.
- `show_answer` takes the run ledger (`ctx.pipeline-run/1`) as `pipeline_run` and
  shows each step's row accounting (conservation holds, violated or unverifiable)
  with a badge per guard. A ledger from a run this server executed is labelled as the
  runner's; any other is labelled self-reported. A failed run shows no chart.

Tenant mode is the HTTP server inside a customer's install: set the brand variable
`MCP_MODE=tenant`. It offers `run_pipeline` and `show_answer`.

## Run

```sh
node scripts/link-repos.ts && pnpm install
pnpm build:view   # bundles the show_answer view into dist/answer.html
# local (stdio): set the API key and URL variables named by brand/brand.json
node src/stdio.ts
```

Hosted mode (`src/http-main.ts`, also the `Dockerfile` image) serves Streamable HTTP
on `PORT` and forwards the bearer API key to the API; OAuth arrives with the hosted
release.

## SDK and CLI

`packages/sdk` is the typed client for the public REST API; `apps/cli` is the
command-line tool built on it. Both are workspaces of this repository.

Pipelines: `client.pipelines.list|get|propose|runs|getRun|reportRun|run|verify|certify`
and `getReview|review` (`verify` needs a session; `review` and `certify` a steward), and
`collectorRunner()` from `@ctx/sdk/runner` for local runs. The CLI has
`<cli> pipeline get <id>` and `<cli> pipeline run <id> [--param name=value]
[--tenant] [--no-report] [--json]`; `run` prints the result, sends only the ledger,
and exits 1 when the run failed or its ledger does not conform.

The client talks to the hosted API at its EU regional host, `https://eu.api.<domain>`,
where `<domain>` is the `domain` field of `brand/brand.json`. To use another host, set
the `API_URL` variable named by the brand manifest (`<envPrefix>_API_URL`) or pass the
`baseUrl` option to `new Client(...)`; the option wins over the variable. The CLI's
`--url` login option and the MCP server read the same variable.

## Skills

`skills/*/SKILL.md` are templates; `node scripts/render-skills.ts` renders them with
the brand manifest into `dist/skills`.

## Development

```sh
pnpm check   # brand guard, typecheck, view build, tests
```

Apache-2.0; contributions under the Developer Certificate of Origin.
