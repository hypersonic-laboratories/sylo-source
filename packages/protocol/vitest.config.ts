import { defineConfig } from "vitest/config";

export default defineConfig({
  // Tests run workspace packages from source; the other three are Vite's server defaults, which this list replaces.
  ssr: { resolve: { conditions: ["@sylo/source", "module", "node", "development|production"] } },
  test: { name: "protocol (node)", environment: "node", globalSetup: ["../../tools/src/test-tmp/global-setup.ts"], include: ["src/**/*.test.ts"] },
});
