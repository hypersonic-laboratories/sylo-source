import { defineConfig } from "vitest/config";

// The home's tests run in Node: they build the home's bundle and run it, and the proofs, in the pinned workerd binary as a computer would.
export default defineConfig({
  // Workspace packages run from source; the other three are Vite's server defaults, which this list replaces.
  ssr: { resolve: { conditions: ["@sylo/source", "module", "node", "development|production"] } },
  test: { name: "home (node)", environment: "node", globalSetup: ["../../tools/src/test-tmp/global-setup.ts"], include: ["src/**/*.test.ts"] },
});
