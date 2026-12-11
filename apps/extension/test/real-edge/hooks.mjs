// biome-ignore-all lint/complexity/useOptionalChain: a test rig, not product code
// Node's loader hook for the rig: the app's chat store reads its version from `app.json` with a plain import, which Metro takes and Node does not
// (Node wants an import attribute). The module is answered here with the file's own text, as a JSON module would be. And the app imports some of its own
// modules without an extension ("./crypto"), which Metro resolves by platform: here the web file (`.ts`) is the answer, as the web build takes it. And `react-native-mmkv`
// (the app's screen and shelf keep their words in it) is answered by the app's own in-memory stand-in.
import { existsSync, readFileSync } from "node:fs";
import { createRequire, registerHooks } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

// The app's words are written with Lingui's macros (t, msg, plural), which Metro's Babel turns into message calls: the same plugin, with the same settings as the
// app's own tests (apps/app/test-support/lingui-macro.ts), does it here for any app file that imports one, so the rig runs the app's real modules.
const appRequire = createRequire(new URL("../../../app/package.json", import.meta.url));
const MACRO = /@lingui\/(core|react)\/macro/;
function withMacros(source, url) {
  const { transformSync } = appRequire("@babel/core");
  const plugin = appRequire("@lingui/babel-plugin-lingui-macro");
  const config = {
    macro: { corePackage: ["@lingui/macro", "@lingui/core/macro"], jsxPackage: ["@lingui/macro", "@lingui/react/macro"] },
    // biome-ignore lint/style/useNamingConvention: the Lingui transform names this option so.
    runtimeConfigModule: { i18n: ["@/i18n", "i18n"], useLingui: ["@lingui/react", "useLingui"], Trans: ["@lingui/react", "Trans"] },
  };
  const out = transformSync(source, {
    filename: fileURLToPath(url),
    babelrc: false,
    configFile: false,
    parserOpts: { plugins: ["typescript", "jsx"] },
    plugins: [[plugin.default ?? plugin, { linguiConfig: config }]],
  });
  return out?.code ?? source;
}

registerHooks({
  // the approver turns any error it did not expect into "Something went wrong"; the rig prints that error so a pairing that fails says why
  load(url, context, nextLoad) {
    const loaded = nextLoad(url, context);
    if (url.includes("/apps/app/src/") && !url.includes("/node_modules/") && loaded.source != null && MACRO.test(String(loaded.source))) {
      return { ...loaded, format: loaded.format ?? "module-typescript", source: withMacros(String(loaded.source), url) };
    }
    if (url.endsWith("/apps/app/src/core/pairing/approver.ts") && loaded.source != null) {
      const text = String(loaded.source).replace(
        /(this\.#end\(run, error instanceof Ended \? error\.code : "unexpected"\);)/,
        'if (!(error instanceof Ended)) { console.error("approver: unexpected", error); }\n        $1',
      );
      return { ...loaded, source: text };
    }
    return loaded;
  },
  resolve(specifier, context, nextResolve) {
    // react-native-mmkv needs react-native, which Node cannot parse (the app's own tests alias it the same way, apps/app/vitest.config.ts): the app's in-memory stand-in answers it
    if (specifier === "react-native-mmkv" && context.parentURL !== undefined && context.parentURL.includes("/apps/app/src/")) {
      return nextResolve(new URL(`../../../${["app", "test-support", "mmkv-in-memory.ts"].join("/")}`, import.meta.url).href, context);
    }
    // the macros' runtime calls name the app's own `@/i18n`, an alias Metro and Vite know and Node does not
    if (specifier === "@/i18n" && context.parentURL !== undefined && context.parentURL.includes("/apps/app/src/")) {
      return nextResolve(new URL("../../../app/src/i18n/index.ts", import.meta.url).href, context);
    }
    if (specifier.endsWith("/app.json") && context.parentURL !== undefined && context.parentURL.includes("/apps/app/src/")) {
      const file = fileURLToPath(new URL(specifier, context.parentURL));
      const text = readFileSync(file, "utf8");
      return { url: `data:text/javascript,${encodeURIComponent(`export default ${text};`)}`, shortCircuit: true };
    }
    if (/^\.{1,2}\//.test(specifier) && !/\.[cm]?[jt]sx?$|\.json$/.test(specifier) && context.parentURL?.includes("/apps/app/src/")) {
      const base = fileURLToPath(new URL(specifier, context.parentURL));
      for (const candidate of [`${base}.ts`, `${base}.tsx`, `${base}/index.ts`, `${base}/index.tsx`]) {
        if (existsSync(candidate)) {
          return nextResolve(pathToFileURL(candidate).href, context);
        }
      }
    }
    return nextResolve(specifier, context);
  },
});
