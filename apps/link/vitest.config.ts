import { fileURLToPath } from "node:url";
import { cloudflareTest } from "@cloudflare/vitest-pool-workers";
import { defineConfig } from "vitest/config";
import { testWorker } from "../edge/vitest.worker.ts";

// A configuration of the tests' own, at addresses under example.com: a deploy passes each environment's real values the same way, as vars.
const TEST_VARS = {
  APPLE_TEAM_ID: "A1B2C3D4E5",
  ANDROID_CERT_SHA256: `${"AB:".repeat(31)}AB, ${"0f:".repeat(31)}0f`,
  IOS_STORE_URL: "https://apps.example.com/app/sylo",
  ANDROID_STORE_URL: "https://play.example.com/store/apps/details?id=im.sylo.app",
  DESKTOP_DOWNLOAD_URL: "https://example.com/download",
};

export default defineConfig({
  // wrangler.jsonc's Worker, built here rather than by the pool, which would read the developer's own .dev.vars into the tests.
  plugins: [cloudflareTest(() => testWorker(fileURLToPath(new URL("wrangler.jsonc", import.meta.url)), TEST_VARS))],
  // Tests run workspace packages from source, as every project does; the Worker imports none so far.
  resolve: { conditions: ["@sylo/source"] },
  ssr: { resolve: { conditions: ["@sylo/source"] } },
  test: { name: "link (workerd)", include: ["src/**/*.test.ts"] },
});
