// The edge's tests build their Worker from wrangler.jsonc without the developer's own `.dev.vars` or `.env` (apps/edge/vitest.worker.ts), whose
// secrets for `pnpm dev` would otherwise reach every test's env. Checked here in Node, where the test pool runs wrangler, on a folder of its own.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const EDGE = new URL("../../apps/edge/", import.meta.url);

interface WorkerOptions {
  readonly bindings?: Readonly<Record<string, unknown>>;
  readonly durableObjects?: Readonly<Record<string, unknown>>;
}
type TestWorker = (configPath: string, bindings: Readonly<Record<string, string>>) => { main?: string; miniflare: WorkerOptions };
// biome-ignore lint/style/useNamingConvention: wrangler's own name.
type Wrangler = { unstable_getMiniflareWorkerOptions(configPath: string): { workerOptions: WorkerOptions } };

// Loaded by URL, which TypeScript doesn't follow: the edge's test config belongs to no TypeScript project. Wrangler is the edge's own.
const { testWorker } = (await import(new URL("vitest.worker.ts", EDGE).href)) as { testWorker: TestWorker };
const wrangler = createRequire(new URL("package.json", EDGE))("wrangler") as Wrangler;

const TEST_BINDINGS = { BACKEND_URL: "https://backend.example.invalid" };

let folder: string;

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "sylo-edge-test-worker-"));
  writeFileSync(join(folder, "main.ts"), "export default {};\n");
  writeFileSync(
    join(folder, "wrangler.jsonc"),
    JSON.stringify({ name: "edge-test-worker", main: "main.ts", compatibility_date: "2026-08-15", vars: { SYLO_ENV: "local" } }),
  );
});

afterEach(() => {
  rmSync(folder, { recursive: true, force: true });
});

describe("the edge's test Worker", () => {
  it("leaves out the secrets of .dev.vars, which wrangler reads by default", () => {
    writeFileSync(join(folder, ".dev.vars"), "SESSION_TOKEN_KEYS=from-dev-vars\n");
    const config = join(folder, "wrangler.jsonc");
    expect(wrangler.unstable_getMiniflareWorkerOptions(config).workerOptions.bindings).toMatchObject({ SESSION_TOKEN_KEYS: "from-dev-vars" });
    expect(testWorker(config, TEST_BINDINGS).miniflare.bindings).toEqual({ SYLO_ENV: "local", ...TEST_BINDINGS });
  });

  it("leaves out the secrets of .env, which wrangler reads without a .dev.vars", () => {
    writeFileSync(join(folder, ".env"), "OPENROUTER_API_KEY=from-dot-env\n");
    const config = join(folder, "wrangler.jsonc");
    expect(wrangler.unstable_getMiniflareWorkerOptions(config).workerOptions.bindings).toMatchObject({ OPENROUTER_API_KEY: "from-dot-env" });
    expect(testWorker(config, TEST_BINDINGS).miniflare.bindings).toEqual({ SYLO_ENV: "local", ...TEST_BINDINGS });
  });

  it("is the edge's own Worker: its entry, its objects and only its config's vars, whatever the edge's folder holds", () => {
    const { main, miniflare } = testWorker(fileURLToPath(new URL("wrangler.jsonc", EDGE)), TEST_BINDINGS);
    expect(main).toBe(fileURLToPath(new URL("src/main.ts", EDGE)));
    expect(Object.keys(miniflare.durableObjects ?? {})).toEqual(["SYLO", "PHONE_CALL", "CHAT", "NEWS_POOL"]);
    expect(Object.keys(miniflare.bindings ?? {}).sort()).toEqual([
      "BACKEND_URL",
      "BACKGROUND_FALLBACK_MODEL_ID",
      "BACKGROUND_MODEL_ID",
      "CONNECT_CALLBACK_URL",
      "CONNECT_RETURN_NATIVE",
      "CONNECT_RETURN_SCHEMES",
      "CONNECT_RETURN_WEB",
      "MODEL_BASE_URL",
      "MODEL_ID",
      "MUSIC_PROVIDER",
      "SYLO_ENV",
      "TURN_FALLBACK_MODEL_ID",
    ]);
  });
});
