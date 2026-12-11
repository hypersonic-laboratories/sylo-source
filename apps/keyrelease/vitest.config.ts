import { fileURLToPath } from "node:url";
import { cloudflareTest } from "@cloudflare/vitest-pool-workers";
import { defineConfig } from "vitest/config";
import { testWorker } from "../edge/vitest.worker.ts";

// The tests' objects reach a backend at an address no network has, which src/test-backend.ts answers in place of the Worker's fetch, with a
// service key that is a seed of nines and a master secret of fives: none is anything but the tests'.
const testBindings = {
  BACKEND_URL: "https://backend.example.invalid",
  KEYRELEASE_SERVICE_KEY: `keyrelease-test:${Buffer.alloc(32, 9).toString("base64url")}`,
  MASTER_SECRET_1: Buffer.alloc(32, 5).toString("base64url"),
};

// Tests run workspace packages from source, as the deployed bundle does through the aliases in wrangler.jsonc.
export default defineConfig({
  // wrangler.jsonc's Worker, built here rather than by the pool, which would read the developer's own .dev.vars into the tests.
  plugins: [cloudflareTest(() => testWorker(fileURLToPath(new URL("wrangler.jsonc", import.meta.url)), testBindings))],
  resolve: { conditions: ["@sylo/source"] },
  ssr: { resolve: { conditions: ["@sylo/source"] } },
  test: { name: "keyrelease (workerd)", include: ["src/**/*.test.ts"] },
});
