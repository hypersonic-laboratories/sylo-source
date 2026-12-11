# syntax=docker/dockerfile:1
# The browser box: a full Google Chrome on neko's X display, one container per person. neko streams the display over WebRTC so the person can
# watch and take over; the broker in the box takes your Sylo's connection and drives the same Chrome over the DevTools protocol on loopback.
# The build context is the repository root, since the broker shares packages/protocol, the crypto core's built module and the workspace's
# lockfile:
#   docker build -f apps/browser/image/Dockerfile .

# The Node the backend's image runs, by its multi-arch digest; the broker runs its TypeScript as Node strips the types.
ARG NODE_IMAGE=node:26.10.0-trixie-slim@sha256:930557a230abacbc3f4fd9b8648abf8f4bee1e17cb72195dcdfb2f709bc85b33
# The Go toolchain that builds neko, by its multi-arch digest (Debian trixie, as the base image is).
ARG GO_IMAGE=golang:1.26.10-trixie@sha256:8099dc5fa5fa2ad6ff91d5504bca9be822f501e4ccba681eeb2536ee875db87d
# The Rust toolchain that builds the code host, by its multi-arch digest: the release apps/desktop/src-tauri/rust-toolchain.toml pins, on Debian
# trixie, as the base image is.
ARG RUST_IMAGE=rust:1.99.0-slim-trixie@sha256:2752b332db73fdbb7dc576f06c82ed1f312005784ef913d7e04a28f5f55dc581

# The broker and what it imports, installed from the lockfile: @sylo/protocol and its dependencies, and @sylo/crypto, the crypto core as
# WebAssembly, whose filler makes the box's fill keys and opens the seals made to them; nothing a test or a build needs.
FROM ${NODE_IMAGE} AS broker
WORKDIR /repo
# Node 26 ships without Corepack; pnpm comes from npm at the version package.json pins, with no install scripts.
RUN npm install --global --ignore-scripts pnpm@11.28.2
COPY . .
# Wrangler's build reads no per-Dockerfile ignore file, so the host's node_modules can arrive with the context: CI lets pnpm replace them
# instead of stopping to ask on a terminal it doesn't have. The image below takes only named paths from this stage.
ENV CI=true
RUN pnpm install --frozen-lockfile --prod --filter @sylo/browser...

# neko v3.2.0 built from source with three small patches (neko-ice-nominate.patch, neko-keyframe.patch, neko-go-modules.patch), for the box's /usr/bin/neko. neko is the offerer, so its ICE agent
# controls nomination, and pion waits 2 s before nominating a pair of the box's relay candidates; the patch sets the waits to 0. neko ignores a viewer's PLI and FIR and the
# keyframe it forces when a track subscribes is gone before the connection is up, so a new view would wait for the encoder's next scheduled keyframe;
# neko-keyframe.patch forces one when a viewer's connection comes up and whenever it asks for one (at most one per half second), and its test runs in this stage. Debian trixie, as
# the base image is, so the cgo libraries are the ones neko loads; the image is pinned by digest, neko by the commit its v3.2.0 tag points at.
# neko's go.mod pins golang.org/x/crypto, net and text at releases with published HIGH vulnerabilities, so neko-go-modules.patch (neko's go.mod and
# go.sum after `go get` of the exact releases that fix them) raises just those three, with the newer x/sys those releases require; neko's other
# modules stay as its go.sum has them. The build runs with -mod=readonly, so it takes only the modules and hashes the patched go.sum lists.
FROM ${GO_IMAGE} AS neko
ARG NEKO_COMMIT=92420ca8e4709c1ac49961c4bf5d3cc786d44f0d
ENV DEBIAN_FRONTEND=noninteractive
RUN set -eux; \
    apt-get update; \
    apt-get install -y --no-install-recommends libx11-dev libxrandr-dev libxtst-dev libgtk-3-dev libxcvt-dev libgstreamer1.0-dev libgstreamer-plugins-base1.0-dev; \
    rm -rf /var/lib/apt/lists/*
WORKDIR /src
RUN set -eux; \
    git init -q .; \
    git fetch -q --depth 1 https://github.com/m1k1o/neko.git "$NEKO_COMMIT"; \
    git checkout -q FETCH_HEAD; \
    test "$(git rev-parse HEAD)" = "$NEKO_COMMIT"
COPY apps/browser/image/neko-ice-nominate.patch /tmp/neko-ice-nominate.patch
COPY apps/browser/image/neko-keyframe.patch /tmp/neko-keyframe.patch
COPY apps/browser/image/neko-go-modules.patch /tmp/neko-go-modules.patch
WORKDIR /src/server
RUN set -eux; \
    git apply /tmp/neko-ice-nominate.patch /tmp/neko-keyframe.patch /tmp/neko-go-modules.patch; \
    go test -mod=readonly -run TestRequestKeyframe ./internal/capture; \
    go build -mod=readonly -o /out/neko -ldflags "-s -w -X 'm1k1o/neko.gitCommit=${NEKO_COMMIT}' -X 'm1k1o/neko.gitTag=v3.2.0'" cmd/neko/main.go

# The box's code host (apps/desktop/src-tauri/code-host), which carries out your Sylo's coding calls in the box: built from the desktop app's
# workspace and lockfile, so it takes only the crates that workspace's gates allow and vet, each checked against the lockfile's hash. The app's
# own crate is a member Cargo reads but nothing here builds, so an empty library stands in for its sources; so do the crypto core's three
# crates the app links (crypto/'s workspace manifest and theirs, in their places beside the workspace), whose manifests Cargo reads to check
# the whole lockfile and whose code the code host never builds.
FROM ${RUST_IMAGE} AS code-host
WORKDIR /src/apps/desktop/src-tauri
COPY apps/desktop/src-tauri/Cargo.toml apps/desktop/src-tauri/Cargo.lock ./
COPY apps/desktop/src-tauri/host-core host-core
COPY apps/desktop/src-tauri/code-host code-host
COPY crypto/Cargo.toml /src/crypto/
COPY crypto/core/Cargo.toml /src/crypto/core/
COPY crypto/native/Cargo.toml /src/crypto/native/
COPY crypto/wasm/Cargo.toml /src/crypto/wasm/
RUN set -eux; \
    for crate in . /src/crypto/core /src/crypto/native /src/crypto/wasm; do mkdir "${crate}/src"; : > "${crate}/src/lib.rs"; done; \
    cargo build --locked --release -p sylo-code-host; \
    install -D -m 0755 target/release/sylo-code-host /out/sylo-code-host

# neko's Google Chrome image (Apache-2.0), pinned by digest: its tag is rebuilt with each Chrome release, and the digest fixes both. Debian
# trixie, as the Node image is, so Node's binary finds the libraries it was built against.
FROM ghcr.io/m1k1o/neko/google-chrome:3.2.0@sha256:0609ca9ec35a2745a189b3b4934ea609f71feb12a1a67c33df65f556599c7a7f

# What coding work in the box uses, from the base image's Debian: git, a C toolchain, Python 3 with venv, ripgrep (both coding programs search
# with it, and Codex's release build carries none) and xterm, the terminal the person signs in from. Not Debian's bubblewrap: Codex's sandbox
# runs on Codex's own build, below. Nothing here starts any of them. libexpat1 and libbrotli1 are named so the base image's own copies are
# raised to Debian's security releases: installing the rest leaves an installed library alone unless it is named.
RUN set -eux; \
    apt-get update; \
    apt-get install -y --no-install-recommends git build-essential python3 python3-venv ripgrep xterm libexpat1 libbrotli1; \
    apt-get clean; \
    rm -rf /var/lib/apt/lists/*

# The tables, numbers and charts a person's sums need, for the code your Sylo runs with `sylo computer run`, also from the base image's Debian.
# matplotlib draws off any display (no DISPLAY in a run's environment), and the PNG it saves comes back as a file.
RUN set -eux; \
    apt-get update; \
    apt-get install -y --no-install-recommends python3-numpy python3-pandas python3-matplotlib; \
    apt-get clean; \
    rm -rf /var/lib/apt/lists/*

# What the box's user installs the rest with, from the base image's Debian, so the box is a computer your Sylo works on as a coding program
# would: GitHub's CLI (`gh`, signed in by the person's own device flow, its sign-in kept in the home folder like Claude Code's and Codex's),
# pip and pipx for Python programs, jq, and unzip and xz for a program's release archive. There is no sudo: what it installs goes in the
# home folder (pip.conf, npmrc below), where it is kept between starts, and ~/.local/bin is on every run's PATH, after the system's own.
RUN set -eux; \
    apt-get update; \
    apt-get install -y --no-install-recommends gh python3-pip pipx jq unzip xz-utils; \
    apt-get clean; \
    rm -rf /var/lib/apt/lists/*; \
    command -v gh; command -v pip3; command -v pipx

# Claude Code and Codex, each the vendor's own Linux build at an exact version at least 7 days old, checked against the SHA-256 pinned here:
# Claude Code's from where its own installer downloads it (the hash its manifest gives), Codex's from its GitHub release (the digest GitHub
# gives). System-wide, outside the home folder, and never updated in place (claude-managed-settings.json, codex-requirements.toml).
# Codex 0.164.0, published 2026-10-23, is a dated exception to the 7 days, made by the maintainer for staging on 2026-10-25, as the code host
# takes no older Codex: it is 7 days old on 2026-10-30, and this note goes then.
ARG CLAUDE_CODE_VERSION=2.1.302
ARG CLAUDE_CODE_SHA256_AMD64=60d7eb7f12fbb28a52533fe8be5884097403562aa02dc73991a021c7067e29a5
ARG CLAUDE_CODE_SHA256_ARM64=2bd4f4e5ed5cb09955b490098f745321cb5491e7ea8c752ba1e3bb010cdadb10
ARG CODEX_VERSION=0.164.0
ARG CODEX_SHA256_AMD64=90dd0b03b28afcb7fa733a4f73b413db2916a47347efd43fb669cc1c774ee8e4
ARG CODEX_SHA256_ARM64=29a507a2a3fd8f6cd94b96b762d281d299d15d7902dee6132d314b78cf9108eb
RUN set -eux; \
    case "$(dpkg --print-architecture)" in \
      amd64) claude=linux-x64; codex=x86_64-unknown-linux-musl; claude_sha="$CLAUDE_CODE_SHA256_AMD64"; codex_sha="$CODEX_SHA256_AMD64" ;; \
      arm64) claude=linux-arm64; codex=aarch64-unknown-linux-musl; claude_sha="$CLAUDE_CODE_SHA256_ARM64"; codex_sha="$CODEX_SHA256_ARM64" ;; \
      *) echo "no coding programs for $(dpkg --print-architecture)" >&2; exit 1 ;; \
    esac; \
    curl --fail --silent --show-error --location --output /tmp/claude \
      "https://downloads.claude.ai/claude-code-releases/${CLAUDE_CODE_VERSION}/${claude}/claude"; \
    echo "${claude_sha}  /tmp/claude" | sha256sum --check --strict; \
    curl --fail --silent --show-error --location --output /tmp/codex.tar.gz \
      "https://github.com/openai/codex/releases/download/rust-v${CODEX_VERSION}/codex-${codex}.tar.gz"; \
    echo "${codex_sha}  /tmp/codex.tar.gz" | sha256sum --check --strict; \
    tar -xzf /tmp/codex.tar.gz -C /tmp "codex-${codex}"; \
    install -m 0755 /tmp/claude /usr/local/bin/claude; \
    install -m 0755 "/tmp/codex-${codex}" /usr/local/bin/codex; \
    rm -f /tmp/claude /tmp/codex.tar.gz "/tmp/codex-${codex}"

# Codex's own bubblewrap, the sandbox it keeps its commands in on Linux: the build Codex's release ships (bubblewrap 0.11.2), from the same
# release, checked against the SHA-256 GitHub gives, root's and not the box's user's to change. In /usr/local/bin, beside `codex`: first on
# every PATH in the box, where Codex looks first, and where its fallback to a bundled copy looks too. Its words for a fresh /proc refused, as
# on Cloudflare, are the ones Codex reads to run without one; Debian trixie's 0.12 words them otherwise, so Codex's sandbox failed on it. The
# code host checks this one file (sandbox.rs), and the build fails if the image holds Debian's package or any other bwrap.
ARG CODEX_BWRAP_SHA256_AMD64=60cd1c139823eabac2e4544cc75081d02af5100cfd276efa378dd48a123e109d
ARG CODEX_BWRAP_SHA256_ARM64=da8e7ff4ba27d760d564e8751087a778b3d96fd94d5387d69b52ca005ebda11e
RUN set -eux; \
    case "$(dpkg --print-architecture)" in \
      amd64) target=x86_64-unknown-linux-musl; bwrap_sha="$CODEX_BWRAP_SHA256_AMD64" ;; \
      arm64) target=aarch64-unknown-linux-musl; bwrap_sha="$CODEX_BWRAP_SHA256_ARM64" ;; \
      *) echo "no Codex bubblewrap for $(dpkg --print-architecture)" >&2; exit 1 ;; \
    esac; \
    curl --fail --silent --show-error --location --output /tmp/bwrap.tar.gz \
      "https://github.com/openai/codex/releases/download/rust-v${CODEX_VERSION}/bwrap-${target}.tar.gz"; \
    echo "${bwrap_sha}  /tmp/bwrap.tar.gz" | sha256sum --check --strict; \
    tar -xzf /tmp/bwrap.tar.gz -C /tmp "bwrap-${target}"; \
    install -o root -g root -m 0755 "/tmp/bwrap-${target}" /usr/local/bin/bwrap; \
    rm -f /tmp/bwrap.tar.gz "/tmp/bwrap-${target}"; \
    if dpkg-query --show --showformat='${Status}' bubblewrap 2>/dev/null | grep -q 'ok installed'; then echo "Debian's bubblewrap is in" >&2; exit 1; fi; \
    test "$(find / -xdev -name bwrap -print)" = /usr/local/bin/bwrap

# Plugins are off (neko.yaml), so the base image's plugin builds, made for its own neko binary, are never loaded.
COPY --from=neko /out/neko /usr/bin/neko
# Run-only, not readable: the kernel refuses the user of a program it cannot read the process's environment and memory (/proc/<pid>/environ, mem), neko's API
# token, passwords and the relay's credential, whatever else runs as the box's user, your Sylo's code included. The broker checks it as neko starts.
RUN chmod 0711 /usr/bin/neko
COPY --from=code-host /out/sylo-code-host /usr/local/bin/sylo-code-host
COPY --from=broker /usr/local/bin/node /usr/local/bin/node
# npm and npx from the same Node image, so a program or an MCP server that installs with npm installs here too (npm's own prefix is the box's
# user's ~/.local: npmrc). Not the broker's pnpm, which only its build uses.
COPY --from=broker /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/npm
RUN set -eux; \
    ln -s ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm; \
    ln -s ../lib/node_modules/npm/bin/npx-cli.js /usr/local/bin/npx; \
    npm --version; npx --version
# The workspace's layout, kept so pnpm's links from the broker to @sylo/protocol and on to its dependencies resolve; Node strips types only
# outside node_modules, and the links lead out of it to the sources.
COPY --from=broker /repo/node_modules /opt/sylo/node_modules
COPY --from=broker /repo/apps/browser/package.json /opt/sylo/apps/browser/package.json
COPY --from=broker /repo/apps/browser/node_modules /opt/sylo/apps/browser/node_modules
COPY --from=broker /repo/apps/browser/src/broker /opt/sylo/apps/browser/src/broker
COPY --from=broker /repo/packages/protocol/package.json /opt/sylo/packages/protocol/package.json
COPY --from=broker /repo/packages/protocol/node_modules /opt/sylo/packages/protocol/node_modules
COPY --from=broker /repo/packages/protocol/src /opt/sylo/packages/protocol/src
# The crypto core's package and its release module alone: never the test build, whose inputs a test sets.
COPY --from=broker /repo/crypto/wasm/package.json /opt/sylo/crypto/wasm/package.json
COPY --from=broker /repo/crypto/wasm/ts /opt/sylo/crypto/wasm/ts
COPY --from=broker /repo/crypto/wasm/dist/wasm/sylo_crypto.wasm /opt/sylo/crypto/wasm/dist/wasm/sylo_crypto.wasm


COPY apps/browser/image/box-start.sh /usr/local/bin/box-start
COPY apps/browser/image/chrome-launch.sh /usr/local/bin/chrome-launch
COPY apps/browser/image/supervisord.conf /etc/neko/supervisord.conf
COPY apps/browser/image/policies.json /etc/opt/chrome/policies/managed/policies.json
COPY apps/browser/image/neko.yaml /etc/neko/neko.yaml
COPY apps/browser/image/xorg.conf /etc/neko/xorg.conf
COPY apps/browser/image/preferences.json /home/neko/profile/Default/Preferences
COPY apps/browser/image/claude-managed-settings.json /etc/claude-code/managed-settings.json
COPY apps/browser/image/codex-managed-config.toml /etc/codex/managed_config.toml
COPY apps/browser/image/codex-requirements.toml /etc/codex/requirements.toml
COPY apps/browser/image/box-menu.xml /etc/neko/box-menu.xml
COPY apps/browser/image/box-terminal.sh /usr/local/bin/box-terminal
COPY apps/browser/image/box-open.sh /usr/local/bin/box-open
# Where the box's user's installs go, with no sudo: pip's (a user install, past Debian's guard on its own Python, which stays root's; a venv
# keeps its own), npm's global prefix, and ~/.local/bin on the terminal's PATH, after the system's own, as every `sylo computer` run has it.
COPY apps/browser/image/pip.conf /etc/pip.conf
COPY apps/browser/image/npmrc /usr/local/etc/npmrc
COPY apps/browser/image/user-tools.sh /etc/profile.d/sylo-user-tools.sh
# The computer's two helpers for code (the browser-box spec, rules 191 to 194): `sylo-secret` gives a key kept from a page, and `sylo-mcp` speaks to the
# stdio MCP servers the box's user registered. Node is the image's own, at /usr/local/bin.
COPY apps/browser/image/sylo-secret.mjs /usr/local/lib/sylo/sylo-secret.mjs
COPY apps/browser/image/sylo-mcp.mjs /usr/local/lib/sylo/sylo-mcp.mjs
RUN set -eu; \
    for tool in sylo-secret sylo-mcp; do \
      printf '#!/bin/sh\nexec /usr/local/bin/node /usr/local/lib/sylo/%s.mjs "$@"\n' "$tool" > "/usr/local/bin/$tool"; \
      chmod 0755 "/usr/local/bin/$tool"; \
    done; \
    test "$(sylo-secret --list)" = "No keys are kept."

# Two desktops, switched with no notice: every Chrome window opens on the first, and the broker moves a held window to the second (the browser
# box spec, rule 51). The person's own bindings and menus that change desktops go, and each change is checked, so a moved base fails the build.
RUN set -eu; \
    ob=/etc/neko/openbox.xml; \
    sed -i -e 's|<number>1</number>|<number>2</number>|' -e 's|<popupTime>875</popupTime>|<popupTime>0</popupTime>|' \
      -e 's|\(<application class="Google-chrome\*" name="google-chrome\*" role="browser">\)|\1<desktop>1</desktop>|' \
      -e '0,/<\/applications>/s||<application class="Google-chrome*" role="pop-up"><desktop>1</desktop></application></applications>|' \
      -e '/<action name="\(GoToDesktop\|SendToDesktop\|ShowMenu\)">.*<\/action>/d' -e '/<action name="\(ToggleShowDesktop\|ToggleOmnipresent\)"\/>/d' "$ob"; \
    grep -q '<number>2</number>' "$ob"; grep -q '<popupTime>0</popupTime>' "$ob"; \
    test "$(grep -c '<desktop>1</desktop>' "$ob")" -ge 2; \
    if grep -Eq '<action name="(GoToDesktop|SendToDesktop|ShowMenu|ToggleShowDesktop|ToggleOmnipresent)"' "$ob"; then exit 1; fi; \
    command -v xdotool

# The window manager's one menu, box-menu.xml, opened by Ctrl+Alt+T or a right click on the desktop: its one entry opens the terminal on the
# desktop on show. It replaces the base's menus; the build fails if a binding shows another menu or the box's holds more than that entry.
RUN set -eu; \
    ob=/etc/neko/openbox.xml; \
    sed -i -e 's|<file>menu.xml</file>|<file>/etc/neko/box-menu.xml</file>|' \
      -e 's|</keyboard>|<keybind key="C-A-t"><action name="ShowMenu"><menu>sylo-box</menu></action></keybind></keyboard>|' \
      -e 's|<context name="Root">|<context name="Root"><mousebind button="Right" action="Press"><action name="ShowMenu"><menu>sylo-box</menu></action></mousebind>|' \
      "$ob"; \
    test "$(grep -c '<file>' "$ob")" -eq 1; grep -q '<file>/etc/neko/box-menu.xml</file>' "$ob"; \
    test "$(grep -o '<action name="ShowMenu"><menu>sylo-box</menu>' "$ob" | wc -l)" -eq 2; \
    test "$(grep -o '<action name="ShowMenu">' "$ob" | wc -l)" -eq 2; \
    test "$(grep -c '<action name=' /etc/neko/box-menu.xml)" -eq 1; \
    grep -q '<action name="Execute"><command>/usr/local/bin/box-terminal</command></action>' /etc/neko/box-menu.xml; \
    chmod 0755 /usr/local/bin/box-terminal; \
    command -v xterm

# The base image's own profile goes, with its start pages; ours is /home/neko/profile. Its Chrome program goes too: the broker starts Chrome.
# A checkout on Windows carries no executable bits, so they're set here.
RUN set -eu; \
    rm -rf /home/neko/.config/google-chrome /etc/neko/supervisord; \
    chmod 0755 /usr/local/bin/box-start /usr/local/bin/chrome-launch /usr/local/bin/box-open; \
    chown -R neko:neko /home/neko/profile

CMD ["/usr/local/bin/box-start"]
