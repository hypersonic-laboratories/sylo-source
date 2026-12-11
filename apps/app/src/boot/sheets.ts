// The stylesheets a view loads when it is first drawn. The build takes them out of the page's <head> (scripts/web-preload.mjs), where each held the first paint
// until it was in though no first screen uses it, and names them in <meta name="sylo-sheets"> (`name=url`, comma-separated): the map's and the terminal's.

type SheetDoc = Pick<Document, "querySelector" | "createElement" | "head">;

/** Per page: the sheets asked for and not failed, and those in. */
const askedBy = new WeakMap<object, Map<string, Promise<void>>>();
const inBy = new WeakMap<object, Set<string>>();

/** The sheets the page names, by name. */
export function namedSheets(doc: Pick<Document, "querySelector">): Map<string, string> {
  const content = doc.querySelector<HTMLMetaElement>('meta[name="sylo-sheets"]')?.content ?? "";
  const named = new Map<string, string>();
  for (const pair of content.split(",")) {
    const at = pair.indexOf("=");
    if (at > 0) {
      named.set(pair.slice(0, at), pair.slice(at + 1));
    }
  }
  return named;
}

function pageDoc(): SheetDoc | undefined {
  return Reflect.get(globalThis, "document") as SheetDoc | undefined;
}

/**
 * Adds the sheet the page names `name` to its <head>, once, and resolves when it is in, or failed (a view drawn without it beats none; the next view asks again).
 * Resolves at once where the page names none: the dev server, where the view's own import of the CSS adds it.
 */
export function sheet(name: string, doc: SheetDoc | undefined = pageDoc()): Promise<void> {
  const url = doc === undefined ? undefined : namedSheets(doc).get(name);
  if (doc === undefined || url === undefined) {
    return Promise.resolve();
  }
  const asked = askedBy.get(doc) ?? new Map<string, Promise<void>>();
  const done = inBy.get(doc) ?? new Set<string>();
  askedBy.set(doc, asked);
  inBy.set(doc, done);
  const had = asked.get(name);
  if (had !== undefined) {
    return had;
  }
  const link = doc.createElement("link");
  const loading = new Promise<void>((resolve) => {
    link.onload = () => {
      done.add(name);
      resolve();
    };
    link.onerror = () => {
      link.remove();
      asked.delete(name);
      resolve();
    };
  });
  asked.set(name, loading);
  link.rel = "stylesheet";
  link.href = url;
  doc.head.appendChild(link);
  return loading;
}

/** Whether a view may be drawn now without waiting for its sheet `name`: it is in, or the page names none to load. */
export function sheetIn(name: string, doc: SheetDoc | undefined = pageDoc()): boolean {
  if (doc === undefined || !namedSheets(doc).has(name)) {
    return true;
  }
  return inBy.get(doc)?.has(name) === true;
}
