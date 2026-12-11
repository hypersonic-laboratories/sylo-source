// The entry's hint for the language catalog the app will show (./language.ts): the same language the app picks, and a preload only for a catalog it fetches.
import { describe, expect, it } from "vitest";

import { languageChoiceOf, resolveLocale } from "../i18n/locales";
import { hintLanguage, LOOK_KEY, pageLocale } from "./language";

const stored = (language: unknown) => JSON.stringify({ state: { language, chatTheme: "blue" }, version: 1 });

function page(meta: string | undefined, storage: Record<string, string>, languages: string[]) {
  const added: { rel: string; as: string; href: string }[] = [];
  const doc = {
    querySelector: (selector: string) => (selector === 'meta[name="sylo-locales"]' && meta !== undefined ? { content: meta } : null),
    createElement: () => ({ rel: "", as: "", href: "" }),
    head: { appendChild: (link: { rel: string; as: string; href: string }) => added.push(link) },
  } as unknown as Document;
  const win = { localStorage: { getItem: (key: string) => storage[key] ?? null }, navigator: { languages, language: languages[0] ?? "" } } as unknown as Window;
  return { doc, win, added };
}

const META = "es=/_expo/static/js/web/catalog-es-1.js,ko=/_expo/static/js/web/catalog-ko-2.js";

describe("the page's language", () => {
  it("is the one the app shows, for every stored choice and browser language", () => {
    for (const choice of ["system", "en", "ko", "es", "fr", undefined]) {
      for (const tag of ["ko-KR", "es-MX", "en-US", "ko", "fr-FR", ""]) {
        expect(pageLocale(stored(choice), [tag]), `${choice} ${tag}`).toBe(resolveLocale(languageChoiceOf(choice), tag));
      }
    }
  });

  it("follows the browser when nothing or something unreadable is stored", () => {
    expect(pageLocale(null, ["ko-KR"])).toBe("ko");
    expect(pageLocale("{not json", ["es-ES"])).toBe("es");
  });
});

describe("the language hint", () => {
  it("preloads Korean's chunk for a person who chose Korean", () => {
    const { doc, win, added } = page(META, { [LOOK_KEY]: stored("ko") }, ["en-US"]);
    hintLanguage(doc, win);
    expect(added).toEqual([{ rel: "preload", as: "script", href: "/_expo/static/js/web/catalog-ko-2.js" }]);
  });

  it("preloads Spanish's for a Spanish browser with no choice", () => {
    const { doc, win, added } = page(META, {}, ["es-MX", "en"]);
    hintLanguage(doc, win);
    expect(added.map((link) => link.href)).toEqual(["/_expo/static/js/web/catalog-es-1.js"]);
  });

  it("hints nothing for English, nor on a page that names no chunks", () => {
    const english = page(META, { [LOOK_KEY]: stored("en") }, ["ko-KR"]);
    hintLanguage(english.doc, english.win);
    const unnamed = page(undefined, {}, ["ko-KR"]);
    hintLanguage(unnamed.doc, unnamed.win);
    expect([...english.added, ...unnamed.added]).toEqual([]);
  });
});
