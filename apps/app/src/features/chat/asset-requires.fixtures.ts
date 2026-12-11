import { node } from "../../ui/headlessChrome.ts";

/** The parts of Node's module loader this reads: its own hook for where a `require` lands, which has no public name. */
type Loader = Record<"_resolveFilename", (request: string, ...rest: unknown[]) => string>;
const loader = node.getBuiltinModule("node:module") as Loader;
const urls = node.getBuiltinModule("node:url") as unknown as { fileURLToPath(url: URL): string };

/**
 * Lets a test load a module that `require`s the app's pictures, clips and fonts (Metro turns each into a number): every such name resolves to
 * one stand-in file. Imports of assets are Vite's; these are Node's own `require`s, which Vite does not see.
 */
export function stubAssetRequires(): void {
  const stand = urls.fileURLToPath(new URL("../../../test-support/asset.cjs", import.meta.url));
  const real = loader._resolveFilename;
  loader._resolveFilename = function (request: string, ...rest: unknown[]) {
    return /\.(webp|png|jpe?g|gif|ttf|otf|mp4|mp3|wav|riv|lottie|m4a|svg)$/.test(request) ? stand : real.call(this, request, ...rest);
  };
}
