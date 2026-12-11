#!/bin/bash
# The real-edge rig on THIS Mac (arm64), Beast-local: job.sh's setup without a Hyperfleet worker. Needed by case 32, which drives the task with a REAL model:
# a Hyperfleet job takes no environment, so the eval key can only reach a runner that loads it into its own process. It also runs every other case.
#   cd <a checkout with its deps installed> && apps/extension/test/real-edge/run-local.sh --cases 1 --runs 1 --out /private/tmp/<you>/rig-out [--stage SECONDS] [--waits N]
#   case 32 (a real model): the key is loaded from ~/.config/evals/sylo-openrouter.env INSIDE this script, env-only, written once to a mode 600 file in the run's
#   temp dir for wrangler and removed on teardown; it is never printed, never in the evidence. Run case 32 alone (`--cases 32`).
# Node 26 and pnpm come from mise (PATH is set here), the crypto module is a prebuilt wasm (RIG_WASM, default /private/tmp/cw2/m.wasm) checked against the hash of
# crypto/ (RIG_WASM_KEY), Postgres is the embedded-postgres darwin binary of the lockfile, Chrome is the Chrome for Testing the HELIX resolver finds (headless, own profile).
# Everything it starts runs in its own session (perl setsid), its pid recorded, and is ended by that pid or group on exit.
set -uo pipefail
SRC=$PWD; R=$SRC/apps/extension/test/real-edge; T0=$(date +%s)
CASES=1; RUNS=1; OUT=$SRC/out; STAGE=3000; WAITS=40
while [ $# -gt 0 ]; do case $1 in
  --cases) CASES=$2; shift 2;; --runs) RUNS=$2; shift 2;; --out) OUT=$2; shift 2;; --stage) STAGE=$2; shift 2;; --waits) WAITS=$2; shift 2;;
  --set) export "${2?}"; shift 2;; *) echo "unknown option $1" >&2; exit 2;; esac; done
[ -f "$R/run-local.sh" ] && [ -f "$SRC/package.json" ] || { echo "run it from the root of a checkout that holds apps/extension/test/real-edge" >&2; exit 2; }
mkdir -p "$OUT/logs"; OUT=$(cd "$OUT" && pwd)
RUN=$(mktemp -d "${TMPDIR:-/tmp}/rigedge.XXXXXX"); chmod 700 "$RUN"; mkdir -p "$RUN/logs" "$RUN/xdg" "$RUN/home"
log() { printf '[rig +%4ss] %s\n' $(( $(date +%s) - T0 )) "$*"; }
PIDS=()
finish() {
  log "teardown"
  RIGPIDS=$(cat "$RUN/rig-pids.txt" 2>/dev/null)
  for p in $RIGPIDS "${PIDS[@]:-}"; do [ -n "$p" ] && { kill -TERM -- "-$p" 2>/dev/null; kill -TERM "$p" 2>/dev/null; }; done
  sleep 2
  for p in $RIGPIDS "${PIDS[@]:-}"; do [ -n "$p" ] && { kill -KILL -- "-$p" 2>/dev/null; kill -KILL "$p" 2>/dev/null; }; done
  [ -x "${PGBIN:-/nonexistent}/pg_ctl" ] && "$PGBIN/pg_ctl" -D "$RUN/pgdata" stop -m immediate >/dev/null 2>&1
  cp "$RUN"/logs/* "$OUT/logs/" 2>/dev/null
  cp "$RUN/model-requests.jsonl" "$RUN/model-script-calls.jsonl" "$RUN/model-bodies.jsonl" "$RUN/model-misses.jsonl" "$OUT/logs/" 2>/dev/null
  rm -f "$SRC/apps/keyrelease/.dev.vars"
  rm -rf "$RUN"   # the edge's secrets and, in case 32, the key file go with it
  exit 0
}
trap finish EXIT
die() { log "FAILED: $*"; echo "setup failed: $*" > "$OUT/SETUP-FAILED.txt"; exit 0; }
start() { # start <name> <dir> <cmd...>: own session (perl setsid; this Mac has no setsid) and process group, pid recorded
  local name=$1 dir=$2; shift 2
  ( cd "$dir" && exec perl -e 'use POSIX qw(setsid); setsid(); exec @ARGV or die "exec: $!"' "$@" ) > "$RUN/logs/$name.log" 2>&1 < /dev/null &
  PIDS+=("$!"); echo "$!" > "$RUN/$name.pid"
}
waitfor() { local label=$1 secs=$2; shift 2; for _ in $(seq 1 "$secs"); do "$@" >/dev/null 2>&1 && return 0; sleep 1; done; die "$label did not come up in ${secs}s"; }

REAL=0
case ",$CASES," in *,32,*) REAL=1; [ "$CASES" = 32 ] || die "case 32 runs on its own (--cases 32): it points the whole edge at a real model" ;; esac
# ---- 1. toolchain: node and pnpm from mise, the versions package.json asks for
MISE=$HOME/.local/share/mise/installs
NV=$(grep -o '"node": *">=[0-9.]*' package.json | grep -o '[0-9.]*$')
PV=$(grep -o '"packageManager": *"pnpm@[0-9.]*' package.json | grep -o '[0-9.]*$')
[ -x "$MISE/node/$NV/bin/node" ] || die "node $NV is not installed under mise"
[ -x "$MISE/pnpm/$PV/pnpm" ] || die "pnpm $PV is not installed under mise"
export PATH=$MISE/node/$NV/bin:$MISE/pnpm/$PV:$PATH
export CI=1 EXPO_NO_TELEMETRY=1 WRANGLER_SEND_METRICS=false npm_config_update_notifier=false
log "node $(node --version) pnpm $(pnpm --version) host $(hostname -s) sha=$(git rev-parse --short=12 HEAD 2>/dev/null) cases=$CASES runs=$RUNS real_model=$REAL"
# ---- 2. deps (offline first) and the crypto module
pnpm install --frozen-lockfile --offline > "$RUN/logs/pnpm-install.log" 2>&1 || pnpm install --frozen-lockfile --prefer-offline > "$RUN/logs/pnpm-install.log" 2>&1 || { tail -20 "$RUN/logs/pnpm-install.log"; die "pnpm install"; }
log "installed"
# the hash of crypto/ as job.sh makes it (sha256sum over the sorted file list, whose order glibc's locale gives: punctuation ignored first); computed here without sort(1)
WKEY=$(cd crypto && find . -type f ! -path '*/node_modules/*' ! -path '*/dist/*' ! -path '*/target/*' | node -e '
const fs = require("fs"), { createHash } = require("crypto");
const files = fs.readFileSync(0, "utf8").split("\n").filter(Boolean);
const k = (s) => s.replace(/[^A-Za-z0-9]/g, "").toLowerCase();
files.sort((a, b) => (k(a) < k(b) ? -1 : k(a) > k(b) ? 1 : a < b ? -1 : 1));
const all = files.map((f) => createHash("sha256").update(fs.readFileSync(f)).digest("hex") + "  " + f + "\n").join("");
process.stdout.write(createHash("sha256").update(all).digest("hex").slice(0, 24));')
WASM_SRC=${RIG_WASM:-/private/tmp/cw2/m.wasm}; WASM_KEY=${RIG_WASM_KEY:-3daa3079b2cd738c11328dd4}
[ -f "$WASM_SRC" ] || die "no crypto module at $WASM_SRC"
[ "$WKEY" = "$WASM_KEY" ] || die "crypto/ hash is $WKEY but the prebuilt module ($WASM_SRC) is for $WASM_KEY: build the module from this checkout (cd crypto && cargo rustc --locked -p sylo-crypto-wasm --target wasm32-unknown-unknown --profile wasm --crate-type cdylib -- -C link-arg=-zstack-size=131072), point RIG_WASM at it and RIG_WASM_KEY at $WKEY"
mkdir -p crypto/wasm/dist/wasm; cp "$WASM_SRC" crypto/wasm/dist/wasm/sylo_crypto.wasm
WASM=$SRC/crypto/wasm/dist/wasm/sylo_crypto.wasm
log "crypto module in place (crypto/ hash $WKEY)"
# ---- 3. ports, keys
read -r PG_PORT API_PORT EDGE_PORT INSP_PORT STUB_PORT SITE_PORT DEBUG_PORT PROXY_A PROXY_B < <(node "$R/stack/free-ports.mjs" 9 | tr '\n' ' ')
API_URL=http://127.0.0.1:$API_PORT
jf() { node -e 'const j=JSON.parse(require("fs").readFileSync(process.argv[1]));const v=j[process.argv[2]];process.stdout.write(typeof v==="string"?v:JSON.stringify(v))' "$RUN/$1" "$2"; }
( cd apps/api && node --conditions=@sylo/source src/session-key.ts rig > "$RUN/sk.json" && node --conditions=@sylo/source src/service-key.ts rig > "$RUN/svc.json" ) 2>>"$RUN/logs/keys.log" || { cat "$RUN/logs/keys.log"; die "key generation"; }
SK=$(jf sk.json private); SKS=$(jf sk.json public); SVC=$(jf svc.json public); ESK=$(jf svc.json private)
rm -f "$RUN/sk.json" "$RUN/svc.json"
DSK=$(cd tools/chat && HOME=$RUN/home node --conditions=@sylo/source src/dev-key.ts --env local rigphone 2>>"$RUN/logs/keys.log" | sed -n 's/^DEV_SIGN_IN_KEYS=//p')
[ -n "$DSK" ] || die "dev sign-in key"
node -e '
const { generateKeyPairSync } = require("node:crypto");
const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
require("fs").writeFileSync(process.argv[1], JSON.stringify({ type: "service_account", project_id: "local-push", private_key_id: "a1", private_key: privateKey.export({ type: "pkcs8", format: "pem" }), client_email: "fcm@local-push.iam.gserviceaccount.com", token_uri: "https://oauth2.googleapis.com/token" }));' "$RUN/fcm-sa.json"
rm -f "$SRC/apps/keyrelease/.dev.vars"   # (the two tools below write it, and the append after them completes it)
( cd tools && node --conditions=@sylo/source src/keyrelease-secret.ts master --env local --generation 1 > "$RUN/krset.json" && node --conditions=@sylo/source src/keyrelease-secret.ts service-key --env local --name keyrelease-local > "$RUN/krsvc.json" ) 2>>"$RUN/logs/keys.log" || { tail -5 "$RUN/logs/keys.log" | cut -c1-200; die "key-release secrets"; }
KRS=$(tr -d '\n' < "$RUN/krset.json"); KRSVC=$(tr -d '\n' < "$RUN/krsvc.json")
rm -f "$RUN/krset.json" "$RUN/krsvc.json"
( umask 077; printf 'BACKEND_URL=http://127.0.0.1:%s\nKEYRELEASE_KEY_SET=%s\n' "$API_PORT" "$KRS" >> "$SRC/apps/keyrelease/.dev.vars" )
# ---- 4. Postgres (the embedded-postgres darwin binaries from the lockfile) and the backend
: > "$RUN/mail.jsonl"; : > "$RUN/fcm.jsonl"
PGBIN=$(ls -d "$SRC"/node_modules/.pnpm/@embedded-postgres+darwin-*/node_modules/@embedded-postgres/darwin-*/native/bin 2>/dev/null | head -1)
[ -x "$PGBIN/initdb" ] || die "embedded postgres binary not found"
"$PGBIN/initdb" -D "$RUN/pgdata" -U sylo --auth=trust --no-locale -E UTF8 > "$RUN/logs/initdb.log" 2>&1 || die "initdb"
"$PGBIN/pg_ctl" -D "$RUN/pgdata" -o "-p $PG_PORT -h 127.0.0.1 -k $RUN -c listen_addresses=127.0.0.1 -c fsync=off -c synchronous_commit=off" -l "$RUN/logs/pg.log" -w start >/dev/null 2>&1 || die "pg start"
( cd apps/api && node -e '
import("pg").then(async ({ default: pg }) => { const c = new pg.Client({ host: "127.0.0.1", port: Number(process.argv[1]), user: "sylo", database: "postgres" }); await c.connect(); await c.query("create database sylo"); await c.end(); });' "$PG_PORT" ) >> "$RUN/logs/pg.log" 2>&1 || die "create database"
API_ENV=(SYLO_ENV=local DATABASE_URL=postgres://sylo@127.0.0.1:$PG_PORT/sylo DATABASE_TLS=off PORT=$API_PORT HOST=127.0.0.1 PUBLIC_ORIGIN=$API_URL
  APP_ORIGINS="http://localhost:1,http://127.0.0.1:1" SESSION_TOKEN_KEY="$SK" SESSION_TOKEN_KEYS="$SKS" SERVICE_KEYS="$SVC" KEYRELEASE_SERVICE_KEYS="$KRSVC" KEYRELEASE_KEY_SET="$KRS" DEV_SIGN_IN_KEYS="$DSK"
  CLOUDFLARE_EMAIL_TOKEN=fake CLOUDFLARE_ACCOUNT_ID=0123456789abcdef0123456789abcdef EMAIL_FROM="Sylo <push@example.test>" EDGE_URL=http://127.0.0.1:$EDGE_PORT
  MAIL_OUT=$RUN/mail.jsonl FCM_OUT=$RUN/fcm.jsonl FCM_SERVICE_ACCOUNT="$(cat "$RUN/fcm-sa.json")")
( cd apps/api && env "${API_ENV[@]}" node --conditions=@sylo/source src/main.ts migrate > "$RUN/logs/api-migrate.log" 2>&1 ) || { tail -10 "$RUN/logs/api-migrate.log"; die "api migrate"; }
start api "$SRC/apps/api" env "${API_ENV[@]}" node --import "$R/stack/fcmcatch.mjs" --conditions=@sylo/source src/main.ts
unset SK SVC API_ENV
waitfor "api" 60 curl -sf "$API_URL/health"
log "backend up"
# ---- 5. the model. Scripted: a stub on https (the edge talks https only), trusted through SSL_CERT_FILE. Real (case 32): OpenRouter, the system certificates, and the key in a mode 600 file.
: > "$RUN/empty.env"; EDGE_ENV_FILE=$RUN/empty.env
if [ "$REAL" = 1 ]; then
  [ -r "$HOME/.config/evals/sylo-openrouter.env" ] || die "no eval key file"
  KEYLINE=$(grep -E '^(export )?OPENROUTER_API_KEY=' "$HOME/.config/evals/sylo-openrouter.env" | tail -1)   # only that one variable, in a subshell, never exported to what the script starts
  OPENROUTER_API_KEY=$( set -a; eval "$KEYLINE"; printf '%s' "${OPENROUTER_API_KEY:-}" ); unset KEYLINE
  [ -n "${OPENROUTER_API_KEY:-}" ] || die "the eval key file holds no OPENROUTER_API_KEY"
  ( umask 077; printf 'OPENROUTER_API_KEY=%s\n' "$OPENROUTER_API_KEY" > "$RUN/edge-model.env" )
  unset OPENROUTER_API_KEY
  chmod 600 "$RUN/edge-model.env"; EDGE_ENV_FILE=$RUN/edge-model.env
  cp /etc/ssl/cert.pem "$RUN/ca-bundle.pem" || die "no system certificate bundle"
  export RIG_MODEL_BASE_URL=https://openrouter.ai/api/v1
  log "real model: OpenRouter, loop mode lab (key file mode $(stat -f %Lp "$EDGE_ENV_FILE"))"
else
  openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj "/CN=rig-model-stub" -addext "subjectAltName=IP:127.0.0.1,DNS:localhost" \
    -keyout "$RUN/stub-key.pem" -out "$RUN/stub-cert.pem" >/dev/null 2>&1 || die "openssl (stub cert)"
  cat /etc/ssl/cert.pem "$RUN/stub-cert.pem" > "$RUN/ca-bundle.pem" 2>/dev/null || cp "$RUN/stub-cert.pem" "$RUN/ca-bundle.pem"
  export RIG_MODEL_MISSES="$RUN/model-misses.jsonl"; : > "$RIG_MODEL_MISSES"
  start stub "$SRC" env RIG_MODEL_LOG="$RUN/model-script-calls.jsonl" RIG_WAITS="$WAITS" node "$R/stack/model-stub.mjs" "$STUB_PORT" "$RUN/stub-cert.pem" "$RUN/stub-key.pem" "$RUN/model-requests.jsonl"
  waitfor "model stub" 20 curl -sk "https://127.0.0.1:$STUB_PORT/health"
  log "model stub up"
fi
# ---- 6. what main.ts needs: ports and paths in stack.json, the edge's secrets in a mode 600 file
HELIX_WORKSPACE=${HELIX_WORKSPACE:-${HOME}/Developer/helix-workspace}
CHROME=$(node -e 'import(process.argv[1]).then((m) => process.stdout.write(m.resolveHeadlessExecutable()))' "${HELIX_WORKSPACE}/scripts/lib/headless-browser.mjs") || die "no Chrome for Testing"
case "$CHROME" in */Google\ Chrome.app/*) die "refusing the system Chrome";; esac
node -e '
const [out, secrets, run, src, wasm, esbuild, chrome, ...n] = process.argv.slice(1);
const [pg, api, edge, insp, stub, site, debug, proxyA, proxyB] = n.map(Number);
require("fs").writeFileSync(out, JSON.stringify({ run, src, wasm, esbuild, chrome, ports: { pg, api, edge, insp, stub, site, debug, proxyA, proxyB }, secrets }));' \
  "$RUN/stack.json" "$RUN/edge-secrets.json" "$RUN" "$SRC" "$WASM" \
  "$(ls -d "$SRC"/node_modules/.pnpm/esbuild@*/node_modules/esbuild/lib/main.js | tail -1)" "$CHROME" \
  "$PG_PORT" "$API_PORT" "$EDGE_PORT" "$INSP_PORT" "$STUB_PORT" "$SITE_PORT" "$DEBUG_PORT" "$PROXY_A" "$PROXY_B"
( umask 077; node -e '
require("fs").writeFileSync(process.argv[1], JSON.stringify({ sks: process.argv[2], esk: process.argv[3], krs: process.argv[4] }));' "$RUN/edge-secrets.json" "$SKS" "$ESK" "$KRS" )
unset ESK KRS KRSVC
export RIG_EDGE_ENV_FILE=$EDGE_ENV_FILE
: > "$OUT/imports.txt"
for m in util proxy site cdp stack phone browser-rig cases; do
  ( cd "$R" && node --conditions=@sylo/source --import "$R/hooks.mjs" -e "import('./$m.ts').then(() => console.log('ok $m'), (e) => { console.log('FAIL $m: ' + String(e && e.message).split('\\n')[0].slice(0, 300)); process.exit(1) })" ) >> "$OUT/imports.txt" 2>&1 || true
done
cut -c1-320 "$OUT/imports.txt"
# ---- 7. the rig
export RIG_STACK=$RUN/stack.json RIG_OUT=$OUT RIG_SOURCE_LABEL="$(basename "$SRC") @ $(git rev-parse --short=10 HEAD 2>/dev/null) (local)"
log "running rig"
( cd "$R" && gtimeout --signal=TERM --kill-after=15 "$STAGE" node --conditions=@sylo/source --import "$R/hooks.mjs" main.ts --out "$OUT" --cases "$CASES" --runs "$RUNS" ) 2>&1 | tee "$OUT/rig.log"
echo "rig exit ${PIPESTATUS[0]}" | tee -a "$OUT/rig.log"
log "done"
