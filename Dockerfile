# syntax=docker/dockerfile:1.10
#
# Hosted MCP server (Streamable HTTP). The brand package comes from the collector
# repository as a named build context, checked out at a pinned commit:
#
#   docker buildx build --build-context collector=<collector checkout> -t <image> .
#
# The product name comes from a brand manifest at run time (BRAND_MANIFEST); the
# default is the neutral placeholder in brand/brand.json. Runs as `node`.

ARG NODE_IMAGE=node:22-bookworm-slim@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb

FROM ${NODE_IMAGE} AS deps
ENV PNPM_HOME=/pnpm CI=1
RUN corepack enable && corepack prepare pnpm@10.28.1 --activate
WORKDIR /app
COPY --from=collector . /app/.repos/collector/
COPY . /app/
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm -C .repos/collector install --frozen-lockfile --prod --ignore-scripts --filter '@ctx/brand...' \
 && pnpm install --frozen-lockfile --prod --ignore-scripts

FROM ${NODE_IMAGE}
# The release passes the product's manifest (written into brand/ by the workflow).
ARG BRAND_FILE=brand/brand.json
WORKDIR /app
COPY --from=deps --chown=node:node /app /app
ENV NODE_ENV=production HOST=0.0.0.0 PORT=8788 BRAND_MANIFEST=/app/${BRAND_FILE}
USER node
EXPOSE 8788
HEALTHCHECK --interval=10s --timeout=4s --start-period=15s --retries=3 CMD ["node", "-e", "fetch('http://127.0.0.1:8788/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "src/http-main.ts"]
