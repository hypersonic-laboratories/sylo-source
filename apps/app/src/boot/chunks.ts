// The web's async chunk loader, installed before the entry asks for the app (start.web.ts). Metro's `import()` calls `globalThis.__loadBundleAsync(path)`; Expo installs
// its own with the app (expo/src/async-require), which is too late for the entry's own first `import()`, and is not imported here because it would carry expo into the
// first download (entry-graph.guard.test.ts). This one does what Expo's does in a production build: adds a <script src> and resolves when it has run.
//
// Expo's serializer puts every module that two async chunks share into `__common`, a script tag the page loads before the entry. With the app behind an `import()`
// that is nearly the whole app (React, react-native-web, the router, zod), so a page that waited for it would not run the entry, or draw a chat, until it was all
// in. web-preload.mjs takes that script tag out of the page and names it in <meta name="sylo-chunks">; the loader brings those scripts in first, in order, and then
// the chunk asked for (module definitions only run after the chunks they use have, which one script tag each, in this order, guarantees). The build also preloads
// them, so the downloads run side by side and the order costs only the run, not a round trip.
//
// The scripts are added only once `hold` has settled (the kept chat drawn, start.web.ts): they run on the one thread the chat's frame needs, and a warm load, whose
// chunks are in the cache, would otherwise run them all before the frame drew (mobile warm reload, chat first paint: 768 ms with the scripts in the page or added
// at once, 314 ms drawn first; web-boot-4 bench). Page scripts cannot be held, which is why the build preloads them (fetch only) instead of putting them in the page.

/** The scripts to run before any other chunk, as the page's <meta name="sylo-chunks"> names them (a comma-separated list of URLs). */
export function firstChunks(doc: Pick<Document, "querySelector">): string[] {
  const content = doc.querySelector<HTMLMetaElement>('meta[name="sylo-chunks"]')?.content ?? "";
  return content.split(",").filter((url) => url.length > 0);
}

type Loaded = Map<string, Promise<void>>;

function addScript(doc: Document, url: string): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const script = doc.createElement("script");
    script.src = new URL(url, doc.baseURI).href;
    script.onload = () => {
      script.remove();
      resolve();
    };
    script.onerror = () => {
      script.remove();
      reject(new Error(`Loading chunk ${url} failed.`));
    };
    doc.head.appendChild(script);
  });
}

/**
 * `globalThis.__loadBundleAsync`, unless a loader is there already (Expo's, once the app has run, or a dev server's). No script is added before `hold` has
 * settled (start.web.ts caps it); a hold that rejects counts as settled, so the app always starts.
 */
export function installChunkLoader(
  doc: Document = document,
  target: Record<string, unknown> = globalThis as unknown as Record<string, unknown>,
  hold: Promise<unknown> = Promise.resolve(),
): void {
  const key = `${(target.__METRO_GLOBAL_PREFIX__ as string | undefined) ?? ""}__loadBundleAsync`;
  if (target[key] !== undefined) {
    return;
  }
  const loaded: Loaded = new Map();
  const load = (url: string): Promise<void> => {
    let chunk = loaded.get(url);
    if (!chunk) {
      chunk = addScript(doc, url);
      // a failed chunk is asked for again on the next import()
      chunk.catch(() => loaded.delete(url));
      loaded.set(url, chunk);
    }
    return chunk;
  };
  let first: Promise<void> | undefined;
  target[key] = async (path: string): Promise<void> => {
    first ??= firstChunks(doc)
      .reduce<Promise<void>>(
        (done, url) => done.then(() => load(url)),
        hold.then(
          () => {},
          () => {},
        ),
      )
      .catch((error: unknown) => {
        first = undefined;
        throw error;
      });
    await first;
    await load(path);
  };
}
