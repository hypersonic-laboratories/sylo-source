// biome-ignore-all lint/style/noDefaultExport: a vite config is its default export
// biome-ignore-all lint/style/useNamingConvention: vite's own option names
// The page's bundle: `vite build -c this --outDir <dir>`. react-native is react-native-web, and what needs a phone is stood in (./stubs.tsx, ./graph.ts).
import { fileURLToPath } from "node:url";

const at = (path) => fileURLToPath(new URL(path, import.meta.url));

export default {
  root: at("."),
  logLevel: "error",
  define: { __DEV__: "false", "process.env.NODE_ENV": '"production"', "process.env.EXPO_OS": '"web"' },
  resolve: {
    extensions: [".web.tsx", ".web.ts", ".mjs", ".js", ".mts", ".ts", ".jsx", ".tsx", ".json"],
    alias: [
      { find: /^react-native$/, replacement: "react-native-web" },
      { find: /^react-native\/Libraries\/.*$/, replacement: at("../transcript-follow/graph.ts") },
      { find: /^react-native-reanimated$/, replacement: at("../transcript-follow/stubs.tsx") },
      { find: /^expo-linear-gradient$/, replacement: at("../transcript-follow/gradient.tsx") },
      { find: /^expo-router$/, replacement: at("../transcript-follow/graph.ts") },
      { find: /^expo-modules-core$/, replacement: at("../transcript-follow/graph.ts") },
      { find: "react-native-mmkv", replacement: at("../mmkv-in-memory.ts") },
      { find: /^@\/core\/device\/crypto$/, replacement: at("../crypto-door.ts") },
      { find: /^@\/features\/chat\/useChatColumn$/, replacement: at("../transcript-follow/graph.ts") },
      { find: /^\.\/useChatColumn$/, replacement: at("../transcript-follow/graph.ts") },
      { find: /^\.\/JumpToLatest$/, replacement: at("../transcript-follow/jump.tsx") },
      { find: /^@\/ui$/, replacement: at("../transcript-follow/graph.ts") },
      { find: /^@\/assets\//, replacement: at("../../assets/") },
      { find: /^@\//, replacement: at("../../src/") },
    ],
    conditions: ["@sylo/source", "module", "browser", "development|production"],
  },
  build: { emptyOutDir: true, minify: false, lib: { entry: at("./entry.tsx"), formats: ["iife"], name: "HintsPage", fileName: () => "page.js" } },
};
