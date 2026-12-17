# syntax=docker/dockerfile:1
# A Sylo server of a person's own, in one image: the cloud's edge on workerd, the backend's open edition, Postgres and a front door (Caddy)
# holding the server's certificate. The build context is the repository root, as the public copy writes it as much as this repository:
#   docker build -f apps/selfhost/Dockerfile -t sylo-server .
# apps/selfhost/README.md says how to run and try it, and NOTICE what it bundles under which licence.

ARG NODE_IMAGE=node:26.10.0-trixie-slim@sha256:930557a230abacbc3f4fd9b8648abf8f4bee1e17cb72195dcdfb2f709bc85b33
# The Rust that crypto/rust-toolchain.toml pins, by its multi-arch digest, as the backend's image takes it.
ARG RUST_IMAGE=rust:1.99.0-slim-trixie@sha256:24e632c09342c20abf8312cf4f61430a911c01ed3a5e4c02b87292b1c39c5273
# Caddy's static binary alone is taken from it; 2.11.3 is the oldest that gets an IP address's certificate over both challenges.
ARG CADDY_IMAGE=caddy:2.11.9-alpine@sha256:003a97808e781aa9f7e75cc2f43d34d461099031faf5e20faefb9f61126836f0

FROM ${NODE_IMAGE} AS node

# The crypto core's release WebAssembly module, through CI's own entry point: the crate gates first (the allowlist and release age, cargo-deny,
# cargo-vet and its policy), then the release build, whose guard refuses a cargo-vet exemption under a shipped crate that
# crypto/supply-chain/accepted-exemptions.toml doesn't list. rustup takes the toolchain crypto/rust-toolchain.toml pins.
FROM ${RUST_IMAGE} AS wasm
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
RUN test -z "${RUSTUP_TOOLCHAIN:-}" && bash /repo/tools/ci/rust.sh gates && bash /repo/tools/ci/rust.sh wasm release

FROM ${NODE_IMAGE} AS base
WORKDIR /repo
# Node 26 ships without Corepack; pnpm comes from npm at the version package.json pins, with no install scripts.
RUN npm install --global --ignore-scripts pnpm@11.28.2
COPY . .

FROM base AS build
ARG TARGETARCH
# The image's release, which its proofs and its start's banner name: a version or the commit, given with --build-arg; unset, "unreleased".
ARG SYLO_RELEASE=unreleased
RUN pnpm install --frozen-lockfile --filter @sylo/api... --filter @sylo/selfhost...
COPY --from=wasm /repo/crypto/wasm/dist/wasm/sylo_crypto.wasm crypto/wasm/dist/wasm/sylo_crypto.wasm
# The open edition alone: the commercial one is no part of a server of a person's own, and the public copy carries none, so both trees build
# the same backend.
RUN rm -rf apps/api/src/commercial
WORKDIR /repo/apps/api
# The backend names its release from dist/RELEASE, as its own image's does: the same one the edge's proofs and the banner name.
RUN node node_modules/typescript/bin/tsc -b && printf '%s\n' "${SYLO_RELEASE}" >dist/RELEASE
WORKDIR /repo
RUN node --conditions=@sylo/source apps/selfhost/src/build.ts --out /out/edge --release "${SYLO_RELEASE}"
RUN node apps/selfhost/src/workerd-pin.ts --arch "${TARGETARCH}" --out /tmp/workerd.tgz \
  && tar -xzf /tmp/workerd.tgz -C /tmp package/bin/workerd \
  && install -m 0755 /tmp/package/bin/workerd /out/workerd \
  && /out/workerd --version
# The supervisor and what it imports, run by Node from source; the build's own files, the trials with their variant, probe and stand-in model, and the
# tests stay behind.
RUN mkdir -p /out/selfhost && cp apps/selfhost/src/*.ts apps/selfhost/NOTICE /out/selfhost/ \
  && rm /out/selfhost/*.test.ts /out/selfhost/build.ts /out/selfhost/workerd-pin.ts /out/selfhost/trials.ts /out/selfhost/trial-deployment.ts \
    /out/selfhost/front-probe.ts /out/selfhost/model-stand-in.ts \
  && printf '{ "type": "module" }\n' >/out/selfhost/package.json

FROM base AS deps
RUN pnpm install --frozen-lockfile --prod --filter @sylo/api...

FROM ${CADDY_IMAGE} AS caddy

FROM ${NODE_IMAGE}
# The users src/layout.ts names, with its ids, made before Postgres's package, which takes the postgres user it finds. The volume's files are
# owned by these ids, so they never change.
RUN groupadd --system --gid 999 postgres && useradd --system --uid 999 --gid 999 --home-dir /var/lib/postgresql --shell /usr/sbin/nologin postgres \
  && groupadd --system --gid 998 sylo-api && useradd --system --uid 998 --gid 998 --home-dir /nonexistent --shell /usr/sbin/nologin sylo-api \
  && groupadd --system --gid 997 sylo-edge && useradd --system --uid 997 --gid 997 --home-dir /nonexistent --shell /usr/sbin/nologin sylo-edge \
  && groupadd --system --gid 996 sylo-front && useradd --system --uid 996 --gid 996 --home-dir /nonexistent --shell /usr/sbin/nologin sylo-front
COPY --from=caddy /usr/bin/caddy /usr/bin/caddy
# Debian's own PostgreSQL 17, with no cluster made at install (the first start makes its own on the volume). workerd's trustBrowserCas reads the
# system's roots on Linux, as Caddy does to reach the ACME directory. Caddy may bind 80 and 443 as its own user by the file capability alone.
# PostgreSQL's packages pull in ssl-cert, whose install makes a "snakeoil" key pair, the same in every copy of the image: nothing here uses it (Postgres
# listens on a unix socket alone), so it goes in this layer, and the build stops if any file is left in /etc/ssl/private.
RUN mkdir -p /etc/postgresql-common/createcluster.d \
  && echo 'create_main_cluster = false' >/etc/postgresql-common/createcluster.d/no-main-cluster.conf \
  && apt-get update && apt-get install --yes --no-install-recommends ca-certificates postgresql-17 libcap2-bin \
  && setcap cap_net_bind_service=+ep /usr/bin/caddy \
  && apt-get purge --yes --auto-remove libcap2-bin \
  && rm -rf /var/lib/apt/lists/* \
  && rm -f /etc/ssl/private/ssl-cert-snakeoil.key /etc/ssl/certs/ssl-cert-snakeoil.pem && find /etc/ssl/certs -lname "*ssl-cert-snakeoil*" -delete \
  && if [ -n "$(find /etc/ssl/private -mindepth 1 -print -quit)" ]; then echo "a private key is left in /etc/ssl/private" >&2; exit 1; fi \
  && /usr/bin/caddy version && /usr/lib/postgresql/17/bin/postgres --version
WORKDIR /app
ENV NODE_ENV=production
# The backend as its own image lays it out: pnpm's links in apps/api/node_modules point into the root node_modules/.pnpm.
COPY --from=deps /repo/node_modules ./node_modules
COPY --from=deps /repo/apps/api/node_modules ./apps/api/node_modules
COPY --from=build /repo/apps/api/package.json ./apps/api/package.json
COPY --from=build /repo/apps/api/dist ./apps/api/dist
COPY --from=build /repo/apps/api/migrations ./apps/api/migrations
COPY --from=build /repo/packages/diagnostics/package.json ./packages/diagnostics/package.json
COPY --from=build /repo/packages/diagnostics/dist ./packages/diagnostics/dist
COPY --from=build /repo/packages/protocol/package.json ./packages/protocol/package.json
COPY --from=build /repo/packages/protocol/dist ./packages/protocol/dist
COPY --from=build /repo/packages/protocol/src/deployments.ts ./packages/protocol/src/deployments.ts
COPY --from=build /repo/packages/protocol/src/extension-store.ts ./packages/protocol/src/extension-store.ts
COPY --from=deps /repo/packages/protocol/node_modules ./packages/protocol/node_modules
COPY --from=build /repo/crypto/wasm/package.json ./crypto/wasm/package.json
COPY --from=build /repo/crypto/wasm/dist/ts ./crypto/wasm/dist/ts
COPY --from=wasm /repo/crypto/wasm/dist/wasm/sylo_crypto.wasm ./crypto/wasm/dist/wasm/sylo_crypto.wasm
# The edge's bundle and the workerd it was built against, from the same lockfile.
COPY --from=build /out/edge /opt/sylo/edge
COPY --from=build /out/workerd /usr/local/bin/workerd
COPY --from=build /out/selfhost /opt/sylo/selfhost
VOLUME ["/data"]
EXPOSE 80 443
# The certificate's first order and Postgres's first start come inside the start period.
HEALTHCHECK --interval=30s --timeout=10s --start-period=120s --retries=3 CMD ["node", "/opt/sylo/selfhost/health.ts"]
# Root, to start each process as its own user; the supervisor itself serves nothing.
ENTRYPOINT ["node", "/opt/sylo/selfhost/start.ts"]
