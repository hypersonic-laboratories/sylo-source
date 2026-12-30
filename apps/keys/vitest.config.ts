import { configDefaults, defineConfig } from "vitest/config";

// The Worker's answer is plain Request and Response, and the page's modules take the browser's APIs as arguments, so both run in Node; the
// at-rest seal runs the crypto core's key page module (sylo_crypto_key_page.wasm), as the page will. e2e/ holds the browser scripts, run by
// hand and never by vitest.
export default defineConfig({
  ssr: { resolve: { conditions: ["@sylo/source", "module", "node", "development|production"] } },
  test: {
    name: "keys (node)",
    environment: "node",
    globalSetup: ["../../tools/src/test-tmp/global-setup.ts"],
    include: ["src/**/*.test.ts"],
    exclude: [...configDefaults.exclude, "../keys/e2e/**"],
  },
});
