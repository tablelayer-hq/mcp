# MCP server and skills

An MCP server that gives agents governed context for data questions: certified
definitions, where the data lives, approved joins and a query check. It holds no
data; every tool maps to one call of the public REST API.

## Tools

`get_context`, `search`, `get_definition`, `describe_dataset`, `join_path`,
`check_query`, `report_gap`, `propose_definition`; the resource
`ctx://contexts/{slug}`; the prompt `analyst_preamble`.

## Run

```sh
node scripts/link-repos.ts && pnpm install
# local (stdio): set the API key and URL variables named by brand/brand.json
node src/stdio.ts
```

Hosted mode (`src/http-main.ts`, also the `Dockerfile` image) serves Streamable HTTP
on `PORT` and forwards the bearer API key to the API; OAuth arrives with the hosted
release.

## SDK and CLI

`packages/sdk` is the typed client for the public REST API; `apps/cli` is the
command-line tool built on it. Both are workspaces of this repository.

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
pnpm check   # brand guard, typecheck, tests
```

Apache-2.0; contributions under the Developer Certificate of Origin.
