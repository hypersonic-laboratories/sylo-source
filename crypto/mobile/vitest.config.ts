import { defineConfig } from "vitest/config";

// The adapter in Node, over the WebAssembly module standing in for a native instance: the same calls, the same tapes. The native binding
// itself runs its tests in Rust, natively and on phones (tests/), and needs the built .wasm files (`pnpm build:wasm`) here.
export default defineConfig({
  ssr: { resolve: { conditions: ["@sylo/source", "module", "node", "development|production"] } },
  test: { name: "crypto-mobile (node)", environment: "node", include: ["ts/**/*.test.ts"] },
});
