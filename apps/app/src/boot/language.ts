// The web's Korean and Spanish catalogs are chunks of their own (src/i18n/catalogs.web.ts), and the app's first frame waits for the one it shows. The entry
// asks for that one at the start, beside the app's own downloads, so a Korean or Spanish reader doesn't wait for it after the app has run. The build names
// the chunks in <meta name="sylo-locales"> (scripts/web-preload.mjs). Nothing is imported: the entry stays this small (entry-graph.guard.test.ts).

/** The look store's entry in the browser's storage (src/state/look.ts, kept by MMKV's web build in its instance "sylo"). */
export const LOOK_KEY = "sylo\\sylo.look";

type PageLocale = "en" | "ko" | "es";

/** The language the app will show, as src/i18n/locales.ts decides it: the stored choice, else the browser's first language (ko* Korean, es* Spanish). */
export function pageLocale(stored: string | null, tags: readonly string[]): PageLocale {
  let choice: unknown;
  try {
    choice = (JSON.parse(stored ?? "null") as { state?: { language?: unknown } } | null)?.state?.language;
  } catch {
    choice = undefined;
  }
  if (choice === "en" || choice === "ko" || choice === "es") {
    return choice;
  }
  const language = /^([a-z]{2,3})(?:[-_]|$)/i.exec(tags[0] ?? "")?.[1]?.toLowerCase();
  return language === "ko" || language === "es" ? language : "en";
}

/** The chunk of each language the page names (`ko=<url>,es=<url>`). */
export function localeChunks(doc: Pick<Document, "querySelector">): Partial<Record<PageLocale, string>> {
  const content = doc.querySelector<HTMLMetaElement>('meta[name="sylo-locales"]')?.content ?? "";
  const chunks: Partial<Record<PageLocale, string>> = {};
  for (const pair of content.split(",")) {
    const [locale, url] = pair.split("=");
    if ((locale === "ko" || locale === "es") && url) {
      chunks[locale] = url;
    }
  }
  return chunks;
}

/** Hints the download of the catalog the app will show, when it is one the app fetches; whatever goes wrong, nothing is hinted. */
export function hintLanguage(doc: Document = document, page: Pick<Window, "localStorage" | "navigator"> = window): void {
  try {
    const tags = page.navigator.languages?.length ? page.navigator.languages : [page.navigator.language];
    const url = localeChunks(doc)[pageLocale(page.localStorage.getItem(LOOK_KEY), tags)];
    if (url === undefined) {
      return;
    }
    const link = doc.createElement("link");
    link.rel = "preload";
    link.as = "script";
    link.href = url;
    doc.head.appendChild(link);
  } catch {
    // a page with no storage (a private window that refuses it) shows English until the app has read its choice
  }
}
