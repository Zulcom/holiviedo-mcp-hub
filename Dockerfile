# mcp-hub: Bun + Hono MCP server with better-auth OAuth.
#
# The `@inst/schema` dependency is currently a `file:../inst/packages/schema`
# path dependency (see package.json and README.md "Deviations" for the plan
# to switch it to a git dependency once `inst` has a remote), but the build
# context here is just `mcp-hub/` itself -- `../inst/packages/schema` is
# supplied as a *named additional build context* (BuildKit's
# `--build-context`, Docker >= 23 / buildx) instead of making the whole
# `zulcom/` parent directory the build context. The parent-dir-as-context
# approach was tried first and rejected: it tars up `inst/` in full --
# including its multi-GB `/tools/whisper` dir and `in/` test videos -- for a
# multi-minute context transfer just to reach a few KB of schema source.
#
# `docker-compose.yml`'s `additional_contexts:` already wires this up; by
# hand (from anywhere, using absolute or relative paths):
#   docker build -f mcp-hub/Dockerfile -t mcp-hub \
#     --build-context inst-schema=../inst/packages/schema mcp-hub

FROM oven/bun:1.3 AS base
WORKDIR /app/mcp-hub

# ---- deps: install once, cached across source-only changes ----
# `@better-auth/cli` (a devDependency, but needed at runtime -- see the
# `CMD`'s comment below) pulls in `better-sqlite3`, a native module with no
# prebuilt binary for the Bun-bundled Node shim's ABI on linux/amd64, so it
# falls back to compiling from source via node-gyp -- hence python3/make/g++
# here. Only `deps` needs them; `runtime` is `FROM base`, not `FROM deps`, so
# they never end up in the final image (only the resulting node_modules do).
FROM base AS deps
RUN apt-get update \
	&& apt-get install -y --no-install-recommends python3 make g++ \
	&& rm -rf /var/lib/apt/lists/*
COPY package.json bun.lock ./
COPY --from=inst-schema . /app/inst/packages/schema
RUN bun install --frozen-lockfile
# `@inst/schema` lives outside this project root (`../inst/packages/schema`,
# via the `inst-schema` build context above), so `bun install`'s own
# node_modules hoisting for its `zod` dependency produces a relative symlink
# (`../../../node_modules/.bun/zod@.../node_modules/zod`) that assumes
# `/app/inst/node_modules/.bun/...` -- but the actual bun cache lives under
# this project's `/app/mcp-hub/node_modules/.bun/...` instead, so the symlink
# is broken (`ENOENT` at runtime, the first time something actually
# value-imports -- not just type-imports -- `@inst/schema`, which itself
# `import`s `zod`). Re-point it at the real location explicitly.
RUN ln -sfn /app/mcp-hub/node_modules/zod /app/inst/packages/schema/node_modules/zod

# ---- runtime ----
FROM base AS runtime
# Build metadata, set via `docker build --build-arg GIT_SHA=... --build-arg
# BUILD_DATE=...` (see inst's deploy/casaos/build-images.sh / release.sh).
# Surfaced in `GET /health`'s `version` field and logged once at boot.
ARG GIT_SHA=unknown
ARG BUILD_DATE=unknown
ENV APP_VERSION=$GIT_SHA
ENV BUILD_DATE=$BUILD_DATE
# `--chown` on each COPY, not a separate `RUN chown -R` over the whole tree --
# the latter rewrites every already-copied file's metadata as new layer
# content on overlay2, which was silently doubling this image's size (roughly
# +176MB, one extra full copy of node_modules + app code) for zero benefit.
COPY --from=deps --chown=bun:bun /app/inst/packages/schema /app/inst/packages/schema
COPY --from=deps --chown=bun:bun /app/mcp-hub/node_modules ./node_modules
COPY --chown=bun:bun . ./
# `oven/bun` ships a non-root `bun` user (uid/gid 1000). DATA_DIR (the
# better-auth sqlite db) is a bind-mounted volume in docker-compose.yml, so
# it must be owned/writable by that user on the host too -- see README.md.
RUN mkdir -p /app/mcp-hub/data && chown bun:bun /app/mcp-hub/data
USER bun

ENV HOST=0.0.0.0
EXPOSE 8787

# `bun run start` applies pending better-auth migrations, then starts the
# server -- see package.json's `start`/`auth:migrate` scripts.
CMD ["bun", "run", "start"]
