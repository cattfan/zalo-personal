# syntax=docker/dockerfile:1

ARG NODE_VERSION=22-bookworm-slim

# ---------------------------------------------------------------------------
# Stage 1: Base image with CA certificates and corepack/pnpm
# ---------------------------------------------------------------------------
FROM node:${NODE_VERSION} AS base

ENV PNPM_HOME="/pnpm"
ENV PATH="${PNPM_HOME}:${PATH}"

RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates \
  && rm -rf /var/lib/apt/lists/* \
  && corepack enable

WORKDIR /app

# ---------------------------------------------------------------------------
# Stage 2: Fetch workspace dependencies from lockfile (high cache hit rate)
# ---------------------------------------------------------------------------
FROM base AS deps

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./

RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
  pnpm config set store-dir /pnpm/store \
  && pnpm fetch --frozen-lockfile

# ---------------------------------------------------------------------------
# Stage 3: Build monorepo and isolate production bridge bundle
# ---------------------------------------------------------------------------
FROM deps AS builder

COPY tsconfig.base.json ./
COPY packages ./packages
COPY tooling ./tooling

RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
  pnpm config set store-dir /pnpm/store \
  && pnpm install --frozen-lockfile --offline \
  && pnpm build \
  && pnpm --filter @nextstudio/zalo-personal-bridge --prod deploy /prod/bridge

# Resolve the bridge package's declared bin entrypoint at build time so CMD
# executes directly under PID 1 without an extra shell or package-manager hop.
RUN node -e "\
  const fs = require('node:fs'); \
  const path = require('node:path'); \
  const pkg = JSON.parse(fs.readFileSync('/prod/bridge/package.json', 'utf8')); \
  const bin = typeof pkg.bin === 'string' \
    ? pkg.bin \
    : (pkg.bin && pkg.bin['zalo-personal-bridge']) || pkg.main || './dist/src/index.js'; \
  const rel = './' + path.relative('/prod/bridge', path.resolve('/prod/bridge', bin)).split(path.sep).join('/'); \
  fs.writeFileSync('/prod/bridge/entrypoint.mjs', 'import ' + JSON.stringify(rel) + ';\n'); \
"

# ---------------------------------------------------------------------------
# Stage 4: Minimal non-root production runtime
# ---------------------------------------------------------------------------
FROM node:${NODE_VERSION} AS runner

LABEL org.opencontainers.image.title="zalo-personal-bridge" \
      org.opencontainers.image.description="HTTP REST, HMAC webhook, and SSE bridge for @nextstudio/zalo-personal" \
      org.opencontainers.image.source="https://github.com/cattfan/zalo-personal" \
      org.opencontainers.image.licenses="MIT"

RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates \
  && rm -rf /var/lib/apt/lists/* \
  && mkdir -p /data/snapshots \
  && chown -R node:node /data/snapshots \
  && chmod 0700 /data/snapshots

WORKDIR /app

COPY --from=builder --chown=node:node /prod/bridge /app

# Non-secret runtime defaults. Provide ZALO_BRIDGE_TOKEN, ZALO_SNAPSHOT_KEY,
# ZALO_WEBHOOK_URL, and ZALO_WEBHOOK_SECRET at container runtime (never bake them in).
ENV NODE_ENV=production \
    ZALO_BRIDGE_HOST=0.0.0.0 \
    ZALO_BRIDGE_PORT=8787 \
    ZALO_SNAPSHOT_DIR=/data/snapshots

VOLUME ["/data/snapshots"]

EXPOSE 8787

USER node

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.ZALO_BRIDGE_PORT || '8787') + '/healthz').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"]

CMD ["node", "/app/entrypoint.mjs"]
