import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import { linguiMacro } from "./test-support/lingui-macro.ts";

export default defineConfig({
  // a module that writes its words with the translation macros is read by Babel first, as the bundle is (babel.config.js)
  plugins: [linguiMacro()],
  // react-native-mmkv needs react-native, which Node cannot parse, and release.ts reaches it (the store-build check): the tests get an in-memory stand-in.
  // `@/` is the app's own source root, as tsconfig and Metro name it: a test that loads a screen's wiring (features/chat/link.ts) reaches it.
  // A module that exists only for the platforms (`PodRing.web.tsx`, `PodRing.native.tsx`) loads as the web one, tried after every name that already resolves.
  resolve: {
    extensions: [".mjs", ".js", ".mts", ".ts", ".jsx", ".tsx", ".json", ".web.ts", ".web.tsx"],
    alias: [
      { find: "react-native-mmkv", replacement: fileURLToPath(new URL("./test-support/mmkv-in-memory.ts", import.meta.url)) },
      // The apps host opens its crypto core through the platform's door (`@/core/device/crypto`: the browser fetches the WebAssembly module, which Node has no server for). A test takes
      // the same module from disk; a test of the door itself imports it by its own name and reaches the real one.
      { find: /^@\/core\/device\/crypto$/, replacement: fileURLToPath(new URL("./test-support/crypto-door.ts", import.meta.url)) },
      { find: /^expo-localization$/, replacement: fileURLToPath(new URL("./test-support/expo-localization.ts", import.meta.url)) },
      { find: /^@\//, replacement: fileURLToPath(new URL("./src/", import.meta.url)) },
    ],
  },
  // Tests run workspace packages from source; the other three are Vite's server defaults, which this list replaces.
  ssr: { resolve: { conditions: ["@sylo/source", "module", "node", "development|production"] } },
  test: {
    name: "app (node)",
    environment: "node",
    // Whatever a test leaves in the temporary folder goes with the run.
    globalSetup: ["../../tools/src/test-tmp/global-setup.ts"],
    setupFiles: ["./test-support/dev-global.ts"],
    include: ["src/**/*.test.ts", "scripts/**/*.test.ts"],
    // Times and days are written in the device's own language, so a test that reads them runs in English whatever machine it runs on.
    env: { LC_ALL: "en_US.UTF-8", LANG: "en_US.UTF-8", LANGUAGE: "en_US" },
  },
});
