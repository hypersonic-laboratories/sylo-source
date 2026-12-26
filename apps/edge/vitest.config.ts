import { fileURLToPath } from "node:url";
import { cloudflareTest } from "@cloudflare/vitest-pool-workers";
import { configDefaults, defineConfig } from "vitest/config";
import { poolGuard } from "./vitest.pool-guard.ts";
import { testWorker } from "./vitest.worker.ts";

// The public keys of the key-release Worker's test master secret of fives, generation 1, as a key set lists them (key release spec, rule 4);
// src/routine-runs.test.ts checks them against the secret.
// biome-ignore lint/security/noSecrets: a public key, the tests' own.
const TEST_SIGN = "zXHxAN1VfCILmILN3WJgIuqYonTF4MYeF5BmjSA6RHI";
// biome-ignore lint/security/noSecrets: a public key, the tests' own.
const TEST_RECIPIENT = "3Z-e08KzaHbbZY5IKD3u2eKEhx9LPJn4xwWqUFaVh08";

// The tests' Sylos reach a backend at an address no network has, which src/test-backend.ts answers in place of the Worker's fetch, with a
// service key that is a seed of sevens: neither is anything but the tests'.
const testBindings = {
  // No network to the live Hub: a turn that reads it would wait out its timeout. src/skills/hub-live.test.ts and src/services drive it by hand.
  HUB_LIVE: "off",
  // The seed of Mepedia waits for the Sylo's name here, as the many suites that count a new account's notes and pages from zero expect; a deployment
  // seeds every account. src/mepedia-seed.test.ts turns the wait off for the tests of the account that never names its Sylo.
  MEPEDIA_SEED: "after-name",
  BACKEND_URL: "https://backend.example.invalid",
  // The one account the tests put on the Max plan (src/sparks-wiring.test.ts), pasted as people do: quoted, with its object's slot. A malformed
  // entry would fail /health (admin_accounts_invalid), so src/sparks.test.ts reads those apart.
  ADMIN_ACCOUNTS: ' "sparks-admin-test.main",\n',
  // The one account the tests give the raised test ceiling (src/sparks-wiring.test.ts); a plain list, which only staging and locally honour.
  SPEND_TEST_ACCOUNTS: "spend-test-account",
  EDGE_SERVICE_KEY: `edge-test:${Buffer.alloc(32, 7).toString("base64url")}`,
  // The key the gateway's HMACs of codes and refresh tokens are made under (src/home/issued.ts): a seed of threes, the tests' alone.
  HOME_TOKEN_KEY: Buffer.alloc(32, 3).toString("base64url"),
  // The client of the connectors' fake provider (packages/connectors/src/testing.ts, FAKE_CLIENT), whose addresses no network has.
  EXAMPLE_MAIL_CLIENT_ID: "example-client.apps.example.com",
  EXAMPLE_MAIL_CLIENT_SECRET: "fake-secret-7d1c",
  // A copy of the fake connector whose client is set too, but whose new connections go through Composio, each level with an auth config of
  // its own at the fake Composio (src/connectors/composio/connect.test.ts).
  EXAMPLE_COMPOSIO_CLIENT_ID: "example-client.apps.example.com",
  EXAMPLE_COMPOSIO_CLIENT_SECRET: "fake-secret-7d1c",
  CONNECTOR_EXAMPLE_COMPOSIO: "composio",
  // Two copies of the fake connector in one family, which hold a single client between them (src/connectors/connectors.test.ts), and one that rotates
  // its refresh tokens and has a grace for them.
  EXAMPLE_KIN_CLIENT_ID: "example-client.apps.example.com",
  EXAMPLE_KIN_CLIENT_SECRET: "fake-secret-7d1c",
  // A copy of the fake connector that supersedes its Composio connections, as Notion's does (src/connectors/connectors.test.ts).
  EXAMPLE_SUPERSEDE_CLIENT_ID: "example-client.apps.example.com",
  EXAMPLE_SUPERSEDE_CLIENT_SECRET: "fake-secret-7d1c",
  EXAMPLE_ROTATING_CLIENT_ID: "example-client.apps.example.com",
  EXAMPLE_ROTATING_CLIENT_SECRET: "fake-secret-7d1c",
  EXAMPLE_BARE_ROTATING_CLIENT_ID: "example-client.apps.example.com",
  EXAMPLE_BARE_ROTATING_CLIENT_SECRET: "fake-secret-7d1c",
  // An action under a pre-approval waits this long in the tests, not its 20 seconds (src/preapprovals.test.ts); only a local deployment reads it.
  PREAPPROVAL_HOLD_MS: "400",
  // A task's start waits this long, not 10 seconds, for a Chrome whose link just dropped (src/chrome-ask.test.ts); only a local deployment reads it.
  CHROME_START_WAIT_MS: "300",
  // A conversation keeps the memory index it read for this long in the tests, not 5 minutes (src/home.test.ts); only a local deployment reads it.
  HOME_STEADY_MS: "1",
  // No chat turn's first call is asked ahead of its intake plan (lab's `speculativeFirst`): the tests' scripted models count every call, and a call made ahead and
  // let go would use up a scripted reply. src/first-call-ahead.test.ts turns it on, through `globalThis.speculateFirst`, for the one test of adoption.
  SPECULATE_FIRST: "off",
  // No client connection is counted gone for its silence: many suites move the clock by hours or days with a device connected, which would read as a dead one.
  // src/client-silence.test.ts turns it on, through `globalThis.clientSilence`, for the tests of a connection that died with no close.
  CLIENT_SILENCE: "off",
  // Any toolkit of the Composio catalogue connects with these sign-in kinds (src/connectors/catalogue-connect.test.ts).
  COMPOSIO_CATALOGUE: "managed,open",
  COMPOSIO_AUTH_EXAMPLE_COMPOSIO_READ: "ac_example_read",
  COMPOSIO_AUTH_EXAMPLE_COMPOSIO_DRAFT: "ac_example_draft",
  COMPOSIO_AUTH_EXAMPLE_COMPOSIO_ACT: "ac_example_act",
  // Slack's two levels, each on a config of its own and attested by the fingerprint of its scope table (packages/connectors/src/scopes.ts); the tests
  // stand the fake connector in Slack's place, so the grant check runs end to end (src/connectors/composio/grant-wiring.test.ts).
  CONNECTOR_SLACK: "composio",
  COMPOSIO_AUTH_SLACK_READ: "ac_slack_read",
  COMPOSIO_AUTH_SLACK_ACT: "ac_slack_act",
  // The table's fingerprints of Slack's two levels (`scopeSetId`), as `pnpm composio setup` prints them; src/connectors/composio/grant-wiring.test.ts checks they are.
  // biome-ignore lint/security/noSecrets: a fingerprint of a scope table, not a secret.
  COMPOSIO_SCOPES_SLACK_READ: "9300723df5d764ae",
  COMPOSIO_SCOPES_SLACK_ACT: "0a1044a6fb4d9095",
  // The fake Composio's own key (packages/connectors/src/fake-composio.ts), a canary: the tests route Composio's address to the fake.
  COMPOSIO_API_KEY: "fake-composio-key-aaaa2222bbbb",
  // Gmail's client as only the connectors' fake Google takes it (FAKE_GMAIL_CLIENT), so `sylo mail` runs end to end with no network.
  GMAIL_CLIENT_ID: "gmail-client.apps.example.com",
  GMAIL_CLIENT_SECRET: "fake-gmail-secret-2a6f",
  // The key-release Worker's own, for its per-person object running beside the edge in the tests' Worker (vitest.main.ts): a master secret of
  // fives, a service key that is a seed of nines, both the tests' alone, and the local key set of the fives' generation 1, which the edge
  // checks receipts with as a local build does. A deployed edge is bound to none but the key set (a repo test and the deploy check it).
  SIGNING_GENERATION: "1",
  MASTER_SECRET_1: Buffer.alloc(32, 5).toString("base64url"),
  KEYRELEASE_SERVICE_KEY: `keyrelease-test:${Buffer.alloc(32, 9).toString("base64url")}`,
  KEYRELEASE_KEY_SET: JSON.stringify({ env: "local", generations: [{ generation: 1, sign: TEST_SIGN, recipient: TEST_RECIPIENT, kem: 32 }] }),
};

/** Miniflare's name for the Worker a binding is declared in, so `KEYRELEASE` reaches an entrypoint of the tests' own Worker. */
const CURRENT_WORKER = Symbol.for("miniflare.kCurrentWorker");

// Production's store builds' contract (docs/ops/store-guard.md) is held only where STORE_COMPAT_PRODUCTION is "on": the gate's run of a push to
// production while the repository variable of that name is, so a build that has left review stops no release.
// biome-ignore lint/style/noProcessEnv: a test-config file's switch, set by the gate from a repository variable.
const storeCompatProduction = process.env.STORE_COMPAT_PRODUCTION === "on" ? [] : ["src/store-compat-production.test.ts"];

// Tests run workspace packages from source, as the deployed bundle does through the aliases in wrangler.jsonc. Tests run as server code, so
// the condition goes in `ssr` too; without it they would take whatever `tsc -b` last emitted.
export default defineConfig({
  // wrangler.jsonc's Worker, built here rather than by the pool, which would read the developer's own .dev.vars into the tests. Its main is
  // vitest.main.ts, the edge's own with the key-release Worker beside it, which the `KEYRELEASE` binding reaches.
  plugins: [
    cloudflareTest(() => {
      const worker = testWorker(fileURLToPath(new URL("wrangler.jsonc", import.meta.url)), testBindings);
      return {
        ...worker,
        main: fileURLToPath(new URL("vitest.main.ts", import.meta.url)),
        miniflare: {
          ...worker.miniflare,
          durableObjects: {
            ...worker.miniflare.durableObjects,
            // biome-ignore lint/style/useNamingConvention: Miniflare's own option name.
            PERSON: { className: "PersonObject", useSQLite: true },
            // biome-ignore lint/style/useNamingConvention: Miniflare's own option name.
            SYLO_DEBUG: { className: "DebugSylo", useSQLite: true },
            // biome-ignore lint/style/useNamingConvention: Miniflare's own option name.
            SYLO_MODES: { className: "ModesSylo", useSQLite: true },
            // A call's object with the bindings each phone test sets, and what it tells the person's Sylo, kept (vitest.main.ts).
            // biome-ignore lint/style/useNamingConvention: Miniflare's own option name.
            PHONE_CALL: { className: "TestCall", useSQLite: true },
            // biome-ignore lint/style/useNamingConvention: Miniflare's own option name.
            PHONE_EVENTS: { className: "PhoneEventSink", useSQLite: true },
            // A chat's object, and the stand-ins for its two people's own objects (vitest.main.ts, src/chat/test-own-object.ts).
            // biome-ignore lint/style/useNamingConvention: Miniflare's own option name.
            CHAT: { className: "TestChat", useSQLite: true },
            // biome-ignore lint/style/useNamingConvention: Miniflare's own option name.
            CHAT_PEOPLE: { className: "TestOwnObject", useSQLite: true },
            // biome-ignore lint/style/useNamingConvention: Miniflare's own option name.
            SYLO_CALLS: { className: "CallsSylo", useSQLite: true },
          },
          // The Dynamic Worker loader an installed Hub app runs under (src/hub-apps); wrangler.jsonc declares it for a deployment.
          workerLoaders: { LOADER: {} },
          serviceBindings: { ...worker.miniflare.serviceBindings, KEYRELEASE: { name: CURRENT_WORKER, entrypoint: "TestKeyRelease" } },
        },
      };
    }),
    // After the pool above, which it wraps: a file whose worker never says it finished is let go or failed, not waited on for 20 minutes.
    poolGuard(),
  ],
  resolve: { conditions: ["@sylo/source"] },
  ssr: { resolve: { conditions: ["@sylo/source"] } },
  // Whether the suites that need the crypto module's test build must find it (src/test-peers.ts): in the gate of CI (CI and SYLO_TESTS both set), which builds it (`rust.sh wasm all`), and
  // never in a prepush, which builds the release module alone. A worker can't read the runner's environment, so it is told here.
  // biome-ignore lint/style/noProcessEnv: the test runner's own switches, read once where the tests' Worker is configured.
  define: { PEER_TEST_BUILD_REQUIRED: JSON.stringify(process.env.CI === "true" && process.env.SYLO_TESTS !== undefined && process.env.PREPUSH_TESTS !== "1") },
  // The loop's and the diagnostics' own tests run here too, so what runs in your Sylo's object is tested in workerd as well as in Node. All but
  // the checks that read the source tree (the lead code against its rules fingerprint, the prompt's bundled text against its Markdown, lab's skills against the Hub's, the pack's folders, no command naming the
  // op that sets Remote up, the evidence program run with python3): only Node can.
  test: {
    name: "edge (workerd)",
    include: [
      "src/**/*.test.ts",
      "../../packages/loop/src/**/*.test.ts",
      "../../packages/diagnostics/src/**/*.test.ts",
      // The extension's link runner against the real edge object, which only workerd can run.
      "../../apps/extension/test/workerd/**/*.test.ts",
      // The people harness's two scripted accounts, each against its own real edge object.
      "../../tools/chat/test/workerd/**/*.test.ts",
    ],
    exclude: [
      ...configDefaults.exclude,
      ...storeCompatProduction,
      "../../packages/loop/src/lead-rules.test.ts",
      "../../packages/loop/src/prompt-text.test.ts",
      "../../packages/loop/src/mode-skills-hub.test.ts",
      "../../packages/loop/src/setup-op-unreachable.test.ts",
      "../../packages/loop/src/stop-cause-scan.test.ts",
      "../../packages/loop/src/skill-pack.test.ts",
    ],
    // Many tests wait up to 8 seconds for a turn, which Vitest's own 5 for the whole test cut short on a busy runner, with no word of what was waited for.
    testTimeout: 30_000,
  },
});
