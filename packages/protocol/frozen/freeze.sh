#!/usr/bin/env bash
# Freezes the wire contract a shipped store build speaks: the client codec and the API schemas of @sylo/protocol at the build's commit, bundled with
# their one dependency (zod) into a single self-contained file that no later change to the repository can touch.
#   usage (from the repository's root, after pnpm install):  packages/protocol/frozen/freeze.sh <commit> <name>
#   e.g.                                                      packages/protocol/frozen/freeze.sh f3c63d634 f3c63d6
# writes packages/protocol/frozen/protocol-<name>.mjs; the matching .d.mts is kept by hand (it names only what the tests use).
set -euo pipefail
commit="${1:?commit}"; name="${2:?name}"
root="$(git rev-parse --show-toplevel)"
out="$root/packages/protocol/frozen/protocol-$name.mjs"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
git -C "$root" archive "$commit" packages/protocol/src | tar -x -C "$work"
cat > "$work/entry.ts" <<'T'
export { clientFrameTypes, decodeClientFrame, decodeServerFrame, encodeClientFrame, encodeServerFrame, serverFrameTypes } from "./packages/protocol/src/client/codec.ts";
export { PROTOCOL_MAJOR, PROTOCOL_MINOR, PROTOCOL_VERSION } from "./packages/protocol/src/client/frames.ts";
export * as api from "./packages/protocol/src/api/routes.ts";
export * as auth from "./packages/protocol/src/api/auth.ts";
export { toJSONSchema as toJsonSchema } from "zod";
T
# A build made since capabilities says them in its hello: the names it sends are part of what it speaks.
if [ -f "$work/packages/protocol/src/client/caps.ts" ]; then
  echo 'export { ADVERTISED_CAPS } from "./packages/protocol/src/client/caps.ts";' >> "$work/entry.ts"
fi
# A build that can pay speaks the billing routes too, which are outside the API's table.
if [ -f "$work/packages/protocol/src/api/billing.ts" ]; then
  echo 'export * as billing from "./packages/protocol/src/api/billing.ts";' >> "$work/entry.ts"
fi
esbuild="$(find "$root/node_modules/.pnpm" \( -path '*@esbuild+*/node_modules/@esbuild/*/bin/esbuild' -o -path '*@esbuild+*/node_modules/@esbuild/*/esbuild.exe' \) | head -1)"
[ -x "$esbuild" ] || { echo "no esbuild under node_modules/.pnpm: run pnpm install" >&2; exit 1; }
"$esbuild" "$work/entry.ts" --bundle --format=esm --platform=node --target=es2022 --minify --legal-comments=none \
  --alias:zod="$root/packages/protocol/node_modules/zod" --outfile="$out"
echo "froze $commit into $out ($(wc -c < "$out") bytes)"
