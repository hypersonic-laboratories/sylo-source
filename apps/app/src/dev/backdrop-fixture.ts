/**
 * Dev-only: which built-in picture a developer asked for as the app's background (./backdrop-scenes.ts paints and plans it), so a picture behind the
 * app can be looked at before choosing one is built.
 *
 *   web:  /chat?backdrop=sunset          iOS:  simctl launch … -SyloBackdrop sunset
 *
 * And a picture file on an iPhone simulator, made into a background the way a chosen one is (design/backdrop/import.ts), so the phone's reading,
 * softening and writing can be run with no photo picker to tap through:
 *
 *   iOS:  simctl launch … -SyloBackdropFile file:///…/Documents/photo.heic        (its timing and result go to Metro's log)
 *         … -SyloBackdropKeep 1                                                    (and kept, as a chosen one is: launch again without the file)
 *
 * And keeping in a browser on sample data, which has no sign-in and so no cache for a kept background to lie beside:
 *
 *   web:  /settings/appearance?backdrop-keep=1     (opens the app's cache as a web login's is: the real shelf and its real encryption, under a key of this page's own)
 */
import { Platform, Settings } from "react-native";

import { openCacheSealedAtRest } from "@/core/cache/cache";
import { atRestUnder, indexedDbCacheKeys } from "@/core/companion/companion-cache";
import { browserIndexedDb, browserSubtle } from "@/core/companion/session-key";
import { type Imported, importPicture } from "@/design/backdrop/import";
import { openPicture } from "@/features/settings/background/open-picture";

export { fixturePhoto } from "./backdrop-scenes";

/** The scene a developer asked for at launch: `?backdrop=<scene>` on the web, `-SyloBackdrop <scene>` on an iPhone. */
export function devBackdropName(): string | null {
  if (!__DEV__) return null;
  if (Platform.OS === "web") return typeof location === "undefined" ? null : new URLSearchParams(location.search).get("backdrop");
  if (Platform.OS !== "ios" || !Settings) return null;
  const name: unknown = Settings.get("SyloBackdrop");
  return typeof name === "string" && name.length > 0 ? name : null;
}

/** The picture file a developer asked for at launch on an iPhone: `-SyloBackdropFile <address>`. */
export function devBackdropFile(): string | null {
  if (!__DEV__ || Platform.OS !== "ios" || !Settings) return null;
  const uri: unknown = Settings.get("SyloBackdropFile");
  return typeof uri === "string" && uri.length > 0 ? uri : null;
}

/** Whether that file is to be kept as a chosen one is (features/settings/background/keep.ts), not only shown: `-SyloBackdropKeep 1`. */
export function devBackdropKeep(): boolean {
  return __DEV__ && Platform.OS === "ios" && !!Settings && Settings.get("SyloBackdropKeep") === "1";
}

let keeping: Promise<void> | undefined;
/**
 * `?backdrop-keep=1` in a browser: opens the app's cache the way a web login's opens (a key that cannot be taken out of the browser, kept in IndexedDB;
 * core/companion/companion-cache.ts), so a background chosen on sample data is kept on the real shelf, encrypted, and is there after a reload. Once a page.
 */
export function devBackdropKeepOnWeb(): Promise<void> {
  if (!__DEV__ || Platform.OS !== "web" || typeof location === "undefined") return Promise.resolve();
  if (new URLSearchParams(location.search).get("backdrop-keep") !== "1") return Promise.resolve();
  keeping ??= (async () => {
    const subtle = browserSubtle();
    if (subtle === undefined) return;
    const key = await indexedDbCacheKeys(browserIndexedDb()).ensure({ account: "dev", grant: "dev" }, subtle, Date.now());
    await openCacheSealedAtRest({ owner: "web.dev.dev", atRest: atRestUnder(subtle, key) });
  })().catch((e: unknown) => console.warn("[backdrop]", e));
  return keeping;
}

/** That file as a background, as it was made, or null when it could not be made into one. */
export async function filePhoto(uri: string): Promise<Extract<Imported, { ok: true }> | null> {
  const began = Date.now();
  const opened = await openPicture({ source: uri }, "#000000");
  // how long each of the phone's own steps took; what is left of the whole is our measuring and softening
  const steps: string[] = [`open ${Date.now() - began}`];
  const timed =
    <A extends unknown[], R>(name: string, run: (...args: A) => Promise<R>) =>
    async (...args: A): Promise<R> => {
      const at = Date.now();
      try {
        const out = await run(...args);
        steps.push(`${name} ${Date.now() - at}`);
        return out;
      } catch (e) {
        steps.push(`${name} FAILED after ${Date.now() - at}: ${String(e)}`);
        throw e;
      }
    };
  const made = await importPicture(
    opened === null
      ? null
      : {
          ...opened,
          keep: timed("keep", opened.keep),
          pixels: timed("pixels", opened.pixels),
          encode: timed("encode", opened.encode),
          ...(opened.soft ? { soft: timed("soft", opened.soft) } : {}),
        },
  );
  const took = `${Date.now() - began} ms (${steps.join(", ")})`;
  if (!made.ok) {
    console.warn(`[backdrop] ${uri}: ${made.why} (${took})`);
    return null;
  }
  const { photo } = made;
  console.warn(
    `[backdrop] ${photo.width}x${photo.height} in ${took}; dark dim ${photo.dark.dim} blur ${photo.dark.blur}; light ${photo.light ? photo.light.dim : "none"}; shown ${photo.uri === photo.original ? "as kept" : "softened"}`,
  );
  return made;
}
