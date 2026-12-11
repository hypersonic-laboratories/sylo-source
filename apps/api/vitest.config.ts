import { configDefaults, defineConfig } from "vitest/config";

// Production's store builds' contract (docs/ops/store-guard.md) is held only where STORE_COMPAT_PRODUCTION is "on": the gate's run of a push to
// production while the repository variable of that name is, so a build that has left review stops no release.
// biome-ignore lint/style/noProcessEnv: a test-config file's switch, set by the gate from a repository variable.
const storeCompatProduction = process.env.STORE_COMPAT_PRODUCTION === "on" ? [] : ["src/store-compat-production.test.ts"];

export default defineConfig({
  // Tests run workspace packages from source; the other three are Vite's server defaults, which this list replaces.
  ssr: { resolve: { conditions: ["@sylo/source", "module", "node", "development|production"] } },
  test: {
    name: "api (node)",
    environment: "node",
    include: ["src/**/*.test.ts"],
    exclude: [...configDefaults.exclude, ...storeCompatProduction],
    // The run's temporary folder first: the database server's folder is made in it, so the teardown removes it whatever the server did.
    globalSetup: ["../../tools/src/test-tmp/global-setup.ts", "src/test/postgres.ts"],
    // Each test file makes its own databases on the one test server; starting it is the slow part, not the tests.
    hookTimeout: 60_000,
    testTimeout: 30_000,
  },
});
