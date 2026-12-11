/**
 * The module graph (./moduleGraph.testing.ts) reads imports the way a bundler does, not by how a call is spelled. The two guards that read it are small: every WebView in the
 * process is known, and nothing but the two hosts builds an app's frame from a host's parts. Neither is what stops an unverified app from running: that is a run-time check,
 * the hosts take a verified bundle and nothing else (./bundle.ts, ./host.render.test.ts). Each case here plants a file beside the real ones and fails if the guard stops finding it.
 */
import { describe, expect, it } from "vitest";
import { filePathOf } from "../../../test-support/file-path";
import { HOST_PARTS, hostPartUsers, loadModuleGraph, ModuleGraph, packageOf, requireContextUsers, webViewMakers, webViewUsers } from "./moduleGraph.testing";

const APP_ROOT = filePathOf(new URL("../../../", import.meta.url)).replace(/\/$/u, "");
const real = loadModuleGraph(APP_ROOT);
const BRIDGE = "src/features/apps-host/bridge.ts";
const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as {
  mkdtempSync(prefix: string): string;
  mkdirSync(path: string, options: { recursive: true }): void;
  writeFileSync(path: string, text: string): void;
  rmSync(path: string, options: { recursive: true; force: true }): void;
};
const os = node.getBuiltinModule("node:os") as { tmpdir(): string };

describe("the module graph reads what a bundler reads", () => {
  const files = new Map(
    [
      "src/a/one.ts",
      "src/a/two.tsx",
      "src/a/two.web.tsx",
      "src/a/dir/index.ts",
      "src/a/three.test.ts",
      "src/features/apps-host/bridge.ts",
      "assets/logo.png.ts",
      "src/a/old.ts",
    ].map((name) => [name, ""] as const),
  );
  const graph = new ModuleGraph(files, { "@/*": ["./src/*"], "@/assets/*": ["./assets/*"] });

  it("resolves a specifier to the file it means: relative, aliased, with or without an extension, a directory, `.js` for `.ts`, a platform's own file", () => {
    expect(graph.resolve("src/a/x.ts", "./one")).toEqual(["src/a/one.ts"]);
    expect(graph.resolve("src/a/x.ts", "./one.ts")).toEqual(["src/a/one.ts"]);
    expect(graph.resolve("src/a/x.ts", "./one.js")).toEqual(["src/a/one.ts"]);
    expect(graph.resolve("src/b/x.ts", "../a/one")).toEqual(["src/a/one.ts"]);
    expect(graph.resolve("src/b/x.ts", "@/a/one")).toEqual(["src/a/one.ts"]);
    expect(graph.resolve("src/b/x.ts", "@/a/./dir/../one")).toEqual(["src/a/one.ts"]);
    expect(graph.resolve("src/b/x.ts", "@/a/dir")).toEqual(["src/a/dir/index.ts"]);
    expect(graph.resolve("src/b/x.ts", "@/a/two").sort()).toEqual(["src/a/two.tsx", "src/a/two.web.tsx"]);
    // the more specific alias wins, as TypeScript picks the longest prefix
    expect(graph.resolve("src/b/x.ts", "@/assets/logo.png")).toEqual(["assets/logo.png.ts"]);
    expect(graph.resolve("src/b/x.ts", "@/features/apps-host/bridge")).toEqual([BRIDGE]);
    expect(graph.resolve("src/features/hub/x.ts", "../apps-host/bridge")).toEqual([BRIDGE]);
  });

  it("leaves a package, a missing file and a path out of the app unresolved", () => {
    expect(graph.resolve("src/a/x.ts", "react-native-webview")).toEqual([]);
    expect(graph.resolve("src/a/x.ts", "./missing")).toEqual([]);
    expect(graph.resolve("src/a/x.ts", "../../../../elsewhere")).toEqual([]);
    expect(graph.resolve("src/a/x.ts", "/etc/passwd")).toEqual([]);
  });

  it("names the package of a bare specifier, subpaths and node_modules paths included", () => {
    expect(packageOf("react-native-webview")).toBe("react-native-webview");
    expect(packageOf("react-native-webview/src/WebView")).toBe("react-native-webview");
    expect(packageOf("@expo/dom-webview/build/x")).toBe("@expo/dom-webview");
    expect(packageOf("../../node_modules/react-native-webview/lib/WebView")).toBe("react-native-webview");
  });

  it("finds every way a file brings in a module, in its syntax tree", () => {
    const code = [
      'import a from "./a";',
      'import type { B } from "./b";',
      'import "./side";',
      'import * as c from "./c";',
      'import { d as e } from "./d";',
      'export * from "./f";',
      'export { g as h } from "./g";',
      'export type { I } from "./i";',
      'const j = require("./j");',
      'const k = require ( "./k" );',
      'const l = await import("./l");',
      "const m = require(`./m`);",
      'import n = require("./n");',
      'type O = import("./o").O;',
      "const p = require(name);",
      'const ctx = require.context("./ctx", true, /x/u);',
      'const ctx2 = require["context"]("./ctx2");',
      ["const q = await import(`./$", "{name}`);"].join(""),
      'const notAnImport = { from: "./r" }; const s = "import(\\"./s\\")"; // import("./t")',
    ].join("\n");
    const found = new ModuleGraph(new Map([["src/x.ts", code]]), {}).refs("src/x.ts");
    expect(found.map((ref) => [ref.kind, ref.specifier, ref.typeOnly])).toEqual([
      ["import", "./a", false],
      ["import", "./b", true],
      ["import", "./side", false],
      ["import", "./c", false],
      ["import", "./d", false],
      ["export", "./f", false],
      ["export", "./g", false],
      ["export", "./i", true],
      ["require", "./j", false],
      ["require", "./k", false],
      ["dynamic-import", "./l", false],
      ["require", "./m", false],
      ["import-equals", "./n", false],
      ["import-type", "./o", true],
      ["require", undefined, false],
      ["require-context", "./ctx", false],
      ["require-context", "./ctx2", false],
      ["dynamic-import", undefined, false],
    ]);
  });

  it("is a new graph with the planted files, and the real one is not changed", () => {
    const more = graph.with({ "src/a/new.ts": 'import "./one";' });
    expect(more.importersOf("src/a/one.ts")).toEqual(["src/a/new.ts"]);
    expect(graph.importersOf("src/a/one.ts")).toEqual([]);
  });
});

describe("a planted file cannot make a WebView unseen: each spelling of the import is found", { timeout: 60_000 }, () => {
  const planted = "src/features/chat/x-view.tsx";
  const spellings = [
    ["a subpath", 'import WebView from "react-native-webview/src/WebView";\nexport default WebView;\n'],
    ["require with a space", 'export const W = require ("react-native-webview");\n'],
    ["a template literal", "export const W = require(`react-native-webview`);\n"],
    ["import()", 'export const W = import("react-native-webview");\n'],
    ["export *", 'export * from "react-native-webview";\n'],
    ["an aliased name", 'import { WebView as V } from "react-native-webview";\nexport const W = V;\n'],
    ["import x = require", 'import W = require("react-native-webview");\nexport default W;\n'],
    ["a type-only import", 'import type { WebView } from "react-native-webview";\nexport type W = WebView;\n'],
    ["a node_modules path", 'export const W = require("../../../node_modules/react-native-webview/lib/WebView");\n'],
    ["Expo's DOM WebView", 'import { x } from "@expo/dom-webview";\nexport const W = x;\n'],
    ["a subpath of Expo's DOM WebView", 'export * from "@expo/dom-webview/build/x";\n'],
  ] as const;
  const before = webViewUsers(real);

  for (const [spelling, code] of spellings) {
    it(`finds ${spelling}`, () => {
      const graph = real.with({ [planted]: code });
      expect(webViewMakers(graph)).toContain(planted);
      expect(webViewUsers(graph)).toContain(planted);
      expect(before).not.toContain(planted);
    });
  }

  it("finds a file that takes a WebView through a re-export, however the path is spelled", () => {
    const graph = real.with({
      "src/features/chat/via.ts": 'export * from "../../ui/WebPageFrame";\n',
      "src/features/chat/user.ts": 'import { NativeWebView } from "./via";\nexport const W = NativeWebView;\n',
    });
    expect(webViewUsers(graph)).toEqual(expect.arrayContaining(["src/features/chat/via.ts", "src/features/chat/user.ts"]));
  });
});

describe("a planted file cannot build a second host from a host's parts: each spelling of the import is found", { timeout: 60_000 }, () => {
  const planted = "src/features/chat/cards/artifacts/AiFrame.tsx";
  const spellings = [
    ["a named import", 'import { createBridge } from "@/features/apps-host/bridge";\nexport const b = createBridge;\n'],
    ["an aliased name", 'import { createBridge as make } from "../../../apps-host/bridge";\nexport const b = make;\n'],
    ["a namespace import", 'import * as parts from "@/features/apps-host/document";\nexport const d = parts["appHostDocument"];\n'],
    ["require", 'export const d = require("@/features/apps-host/document");\n'],
    ["import()", 'export const f = import("@/features/apps-host/frameLink");\n'],
    ["a re-export", 'export { appHostDocument } from "@/features/apps-host/document.ts";\n'],
    ["export *", 'export * from "@/features/apps-host/bridge.js";\n'],
    // Metro's `require.context` (on in Expo's config) takes every file of a folder by a pattern, which no guard read
    [
      "require.context of the host's folder, relative",
      'const parts = require.context("../../../apps-host", false, /^\\.\\/(bridge|document)\\.ts$/u);\nexport const b = parts("./bridge.ts").createBridge;\n',
    ],
    ["require.context of the host's folder, aliased", 'export const p = require.context("@/features/apps-host", true, /document/u);\n'],
    ["require.context by an element access", 'export const p = require["context"]("../../../apps-host");\n'],
    ["require.context of a folder the guard cannot read", "export const p = require.context(folder, true, /./u);\n"],
    ["require.context of the folder above the host's", 'export const p = require.context("../../../..", true, /./u);\n'],
  ] as const;

  it("has none in the real tree", () => {
    expect(hostPartUsers(real)).toEqual([]);
    for (const part of HOST_PARTS) expect(real.files.has(part), part).toBe(true);
  });

  for (const [spelling, code] of spellings) {
    it(`finds ${spelling}`, () => {
      expect(hostPartUsers(real.with({ [planted]: code }))).toEqual([planted]);
    });
  }

  it("reads a folder named for build output when it is inside src (Metro bundles it), and leaves out the app's own build output and installed packages", () => {
    const root = fs.mkdtempSync(`${os.tmpdir()}/module-graph-`);
    try {
      const plant = (name: string, code: string): void => {
        fs.mkdirSync(`${root}/${name.slice(0, name.lastIndexOf("/"))}`, { recursive: true });
        fs.writeFileSync(`${root}/${name}`, code);
      };
      plant("tsconfig.ui.json", '{ "compilerOptions": { "paths": { "@/*": ["./src/*"] } } }');
      plant(BRIDGE, "export const createBridge = () => undefined;\n");
      for (const folder of [".turbo", "dist", "coverage", ".expo"])
        plant(`src/features/hub/${folder}/forge.ts`, 'export const b = require("@/features/apps-host/bridge");\n');
      plant("dist/bundle.js", 'require("./src/features/apps-host/bridge");\n');
      plant("node_modules/x/index.js", 'require("../../src/features/apps-host/bridge");\n');
      expect(hostPartUsers(loadModuleGraph(root))).toEqual([
        "src/features/hub/.expo/forge.ts",
        "src/features/hub/.turbo/forge.ts",
        "src/features/hub/coverage/forge.ts",
        "src/features/hub/dist/forge.ts",
      ]);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("finds every use of require.context in src, and the real tree has none", () => {
    expect(requireContextUsers(real)).toEqual([]);
    expect(requireContextUsers(real.with({ [planted]: 'export const p = require.context("./", true, /x/u);\n' }))).toEqual([planted]);
    expect(requireContextUsers(real.with({ [planted]: 'export const p = require["context"]("./");\n' }))).toEqual([planted]);
    expect(requireContextUsers(real.with({ [planted]: 'export const p = require.resolve("./x");\n// require.context("./")\n' }))).toEqual([]);
  });

  it("lets a file take a type from a part (AppHost.types.ts takes the bridge's handler type)", () => {
    expect(
      hostPartUsers(real.with({ [planted]: 'import type { BridgeHandler } from "@/features/apps-host/bridge";\nexport type H = BridgeHandler;\n' })),
    ).toEqual([]);
  });
});
