# mcp-hub: Bun + Hono MCP server with better-auth OAuth.
#
# Build context MUST be the parent directory (`zulcom/`) so this Dockerfile
# can also copy `../inst/packages/schema` (the `@inst/schema` dependency is
# currently a `file:` path dependency -- see package.json and README.md
# "Deviations" for the plan to switch it to a git dependency once `inst` has
# a remote). `docker-compose.yml`'s `build.context: ..` already does this;
# building by hand looks like:
#   docker build -f mcp-hub/Dockerfile -t mcp-hub ..

FROM oven/bun:1 AS base
WORKDIR /app/mcp-hub

# ---- deps: install once, cached across source-only changes ----
FROM base AS deps
COPY mcp-hub/package.json mcp-hub/bun.lock ./
COPY inst/packages/schema /app/inst/packages/schema
RUN bun install --frozen-lockfile

# ---- runtime ----
FROM base AS runtime
COPY --from=deps /app/inst/packages/schema /app/inst/packages/schema
COPY --from=deps /app/mcp-hub/node_modules ./node_modules
COPY mcp-hub/ ./
# `oven/bun` ships a non-root `bun` user (uid/gid 1000). DATA_DIR (the
# better-auth sqlite db) is a bind-mounted volume in docker-compose.yml, so
# it must be owned/writable by that user on the host too -- see README.md.
RUN mkdir -p /app/mcp-hub/data && chown -R bun:bun /app/mcp-hub
USER bun

ENV HOST=0.0.0.0
EXPOSE 8787

# `bun run start` applies pending better-auth migrations, then starts the
# server -- see package.json's `start`/`auth:migrate` scripts.
CMD ["bun", "run", "start"]
