# syntax=docker/dockerfile:1
# The backend's image. The build context is the repository root, since the workspace's lockfile and settings live there:
#   docker build -f apps/api/Dockerfile .
# It serves with `node apps/api/dist/main.js`; a deployment's pre-deploy step runs its entry with `migrate`.

ARG NODE_IMAGE=node:26.10.0-trixie-slim@sha256:930557a230abacbc3f4fd9b8648abf8f4bee1e17cb72195dcdfb2f709bc85b33
# The Rust that crypto/rust-toolchain.toml pins, by its multi-arch digest. A toolchain bump changes both.
ARG RUST_IMAGE=rust:1.99.0-slim-trixie@sha256:24e632c09342c20abf8312cf4f61430a911c01ed3a5e4c02b87292b1c39c5273

FROM ${NODE_IMAGE} AS node

# The crypto core's release WebAssembly module, built from crypto/Cargo.lock through CI's own entry point: the crate gates first (the allowlist
# and release age, cargo-deny, cargo-vet and its policy), whose pass every build of the module requires. Only a build the service calls
# staging, in Railway's staging environment or the dev copy of it (dev), builds the module that ships; any other runs the
# release guard first, which refuses a cargo-vet exemption under a shipped crate that crypto/supply-chain/accepted-exemptions.toml doesn't
# list, so it fails closed. Railway gives the build its
# own RAILWAY_ENVIRONMENT_NAME and the service's variables, SYLO_ENV among them, as these arguments. rustup takes the toolchain
# crypto/rust-toolchain.toml pins, which RUSTUP_TOOLCHAIN would override unseen. cargo-deny fetches the RustSec advisory database with the
# git command line, so the stage needs git beside the gates' other tools.
FROM ${RUST_IMAGE} AS wasm
ARG RAILWAY_ENVIRONMENT_NAME
ARG SYLO_ENV
# An owner's dev build compiles their key page origin into the core (the dev deployer sets this service variable); empty everywhere else.
ARG SYLO_DEV_KEY_ORIGIN
RUN apt-get update && apt-get install --yes --no-install-recommends bash ca-certificates coreutils curl gcc git gzip libc6-dev python3 tar \
  && rm -rf /var/lib/apt/lists/*
COPY --from=node /usr/local/bin/node /usr/local/bin/node
WORKDIR /repo
COPY pnpm-workspace.yaml ./
COPY tools/package.json tools/deps.allowlist.json tools/
COPY tools/ci/rust.sh tools/ci/rust_checks.py tools/ci/key-origins.sh tools/ci/toolchain.sh tools/ci/
COPY tools/ci/toolchain/lock.json tools/ci/toolchain/
COPY tools/src/deps-check.ts tools/src/
COPY crypto/ crypto/
WORKDIR /repo/crypto
RUN test -z "${RUSTUP_TOOLCHAIN:-}" && bash /repo/tools/ci/rust.sh gates \
  && if { [ "${RAILWAY_ENVIRONMENT_NAME}" = staging ] || [ "${RAILWAY_ENVIRONMENT_NAME}" = dev ]; } && [ "${SYLO_ENV}" = staging ]; then bash /repo/tools/ci/rust.sh wasm shipped; \
     else bash /repo/tools/ci/rust.sh wasm release; fi

FROM ${NODE_IMAGE} AS base
WORKDIR /repo
# Node 26 ships without Corepack; pnpm comes from npm at the version package.json pins, with no install scripts.
RUN npm install --global --ignore-scripts pnpm@11.28.2
COPY . .

FROM base AS build
RUN pnpm install --frozen-lockfile --filter @sylo/api...
# tsc directly: `pnpm run` first checks the whole workspace is installed, and this install is filtered to the backend. It builds the
# workspace packages the backend imports too. /repo/RELEASE is the commit, which the deploy writes into the upload; built elsewhere, dist's
# copy stays empty and events carry no release.
WORKDIR /repo/apps/api
RUN node node_modules/typescript/bin/tsc -b && { cat /repo/RELEASE 2>/dev/null || true; } >dist/RELEASE

FROM base AS deps
RUN pnpm install --frozen-lockfile --prod --filter @sylo/api...

FROM ${NODE_IMAGE}
WORKDIR /app
ENV NODE_ENV=production
# pnpm's links in apps/api/node_modules point into the root node_modules/.pnpm, so both keep their places.
COPY --from=deps /repo/node_modules ./node_modules
COPY --from=deps /repo/apps/api/node_modules ./apps/api/node_modules
COPY --from=build /repo/apps/api/package.json ./apps/api/package.json
COPY --from=build /repo/apps/api/dist ./apps/api/dist
COPY --from=build /repo/apps/api/migrations ./apps/api/migrations
# The workspace packages it imports: apps/api/node_modules links to them by relative path. A package with dependencies of its own keeps
# their links in its own node_modules, which pnpm doesn't repeat at the root: without it, its imports fail at start.
COPY --from=build /repo/packages/diagnostics/package.json ./packages/diagnostics/package.json
COPY --from=build /repo/packages/diagnostics/dist ./packages/diagnostics/dist
COPY --from=build /repo/packages/protocol/package.json ./packages/protocol/package.json
COPY --from=build /repo/packages/protocol/dist ./packages/protocol/dist
# The deployment table's default export is its source (build scripts load it under plain Node), so the backend loads that file too.
COPY --from=build /repo/packages/protocol/src/deployments.ts ./packages/protocol/src/deployments.ts
# The extension's store items are exported the same way, and the backend's CORS rule reads them.
COPY --from=build /repo/packages/protocol/src/extension-store.ts ./packages/protocol/src/extension-store.ts
COPY --from=deps /repo/packages/protocol/node_modules ./packages/protocol/node_modules
COPY --from=build /repo/crypto/wasm/package.json ./crypto/wasm/package.json
COPY --from=build /repo/crypto/wasm/dist/ts ./crypto/wasm/dist/ts
COPY --from=wasm /repo/crypto/wasm/dist/wasm/sylo_crypto.wasm ./crypto/wasm/dist/wasm/sylo_crypto.wasm
USER node
EXPOSE 8080
CMD ["node", "--disallow-code-generation-from-strings", "--disable-proto=throw", "--disable-sigusr1", "apps/api/dist/main.js"]
