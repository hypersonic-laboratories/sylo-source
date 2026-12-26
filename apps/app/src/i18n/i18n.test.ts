import { transformSync } from "@babel/core";
import linguiMacro from "@lingui/babel-plugin-lingui-macro";
import ts from "typescript";
import { afterEach, describe, expect, it, vi } from "vitest";

// the settings words read the platform and the app version, which Node has no build of
vi.mock("react-native", () => ({ Platform: { OS: "ios" } }));
vi.mock("expo-constants", () => ({ default: { expoConfig: { version: "1.0.0" } } }));

import { cardCount, codeCount, themeWord } from "@/features/settings/words";
import { filePathOf } from "../../test-support/file-path";
import { catalogOf } from "./catalogs";
import { i18n, setLocale } from "./index";
import { languageChoiceOf, localeOfTag, resolveLocale } from "./locales";
import { shownName, unnamedSylo } from "./words";

// the macro plugin's own defaults, handed over as the plugin itself (Babel looks a name up from the repo root in CI, where this package's dependencies are not), so it never looks for lingui.config.ts from whatever folder the tests run in
const LINGUI_CONFIG = {
  macro: { corePackage: ["@lingui/macro", "@lingui/core/macro"], jsxPackage: ["@lingui/macro", "@lingui/react/macro"] },
  runtimeConfigModule: { i18n: ["@/i18n", "i18n"], useLingui: ["@lingui/react", "useLingui"], Trans: ["@lingui/react", "Trans"] },
};

const LOCALES_DIR = filePathOf(new URL("../locales", import.meta.url));
/** The areas of lingui.config.ts: one catalog each. */
const AREAS = ["chat", "mepedia", "settings", "people", "music", "core"] as const;

/** A PO file's messages, id, translation and context, as the extractor writes them (one quoted string per line, joined when wrapped). */
function readPo(path: string): { id: string; str: string; context?: string }[] {
  const out: { id: string; str: string; context?: string }[] = [];
  let field: "id" | "str" | null = null;
  let context: string | undefined;
  for (const line of (ts.sys.readFile(path) ?? "").split("\n")) {
    if (line.startsWith("msgctxt ")) {
      context = JSON.parse(line.slice(8)) as string;
      field = null;
    } else if (line.startsWith("msgid ")) {
      out.push({ id: JSON.parse(line.slice(6)) as string, str: "", ...(context === undefined ? {} : { context }) });
      context = undefined;
      field = "id";
    } else if (line.startsWith("msgstr ")) {
      (out.at(-1) as { str: string }).str = JSON.parse(line.slice(7)) as string;
      field = "str";
    } else if (line.startsWith('"') && field && out.length) {
      (out.at(-1) as { id: string; str: string })[field] += JSON.parse(line) as string;
    }
  }
  return out.filter((m) => m.id !== "");
}

/** The {names} a message holds, sorted: a translation must use the same ones. */
function placeholders(text: string): string[] {
  return [...new Set([...text.matchAll(/(?<!\b(?:zero|one|two|few|many|other)\s*)\{(\w+)\s*[,}]/g)].map((m) => m[1] as string))].sort();
}

const SRC = filePathOf(new URL("..", import.meta.url));

/** Every source file that writes its words with a translation macro: the translated surfaces. */
function translatedFiles(): string[] {
  return ts.sys
    .readDirectory(SRC, [".ts", ".tsx"], ["**/locales/**", "**/node_modules/**", "**/*.test.ts", "**/*.test.tsx"])
    .filter((path) => /@lingui\/(?:core|react)\/macro/.test(ts.sys.readFile(path) ?? ""));
}

const IDS = new Map<string, string[]>();

/** The ids the macros in a file become: what the app asks the catalog for. Read once a file: Babel over the whole app is the test's cost. */
function idsOf(path: string): string[] {
  const known = IDS.get(path);
  if (known) return known;
  const out = transformSync(ts.sys.readFile(path) ?? "", {
    filename: path,
    babelrc: false,
    configFile: false,
    parserOpts: { plugins: ["typescript", "jsx"] },
    plugins: [[linguiMacro, { linguiConfig: LINGUI_CONFIG }]],
  });
  const ids = [...(out?.code ?? "").matchAll(/\{\s*id:\s*"([^"]+)"\s*,\s*message:/g)].map((m) => m[1] as string);
  IDS.set(path, ids);
  return ids;
}

afterEach(() => setLocale("en"));

describe("the language", () => {
  it("is Korean for any ko tag, Spanish for any es tag and English for everything else", () => {
    expect(["ko", "ko-KR", "ko_KR", "KO-kr"].map(localeOfTag)).toEqual(["ko", "ko", "ko", "ko"]);
    expect(["es", "es-MX", "es_419", "ES-ar", "es-Latn-419"].map(localeOfTag)).toEqual(["es", "es", "es", "es", "es"]);
    expect(["en-US", "ja-JP", "kok", "esperanto", "", undefined, null].map(localeOfTag)).toEqual(["en", "en", "en", "en", "en", "en", "en"]);
  });

  it("is the person's choice over the device's, and follows the device on system", () => {
    expect(resolveLocale("system", "ko-KR")).toBe("ko");
    expect(resolveLocale("system", "fr-FR")).toBe("en");
    expect(resolveLocale("en", "ko-KR")).toBe("en");
    expect(resolveLocale("ko", "en-US")).toBe("ko");
    expect(resolveLocale("system", "es-MX")).toBe("es");
    expect(languageChoiceOf("fr")).toBe("system");
    expect(languageChoiceOf("es")).toBe("es");
  });
});

describe("the catalogs", () => {
  const files = translatedFiles();

  // Reads every translated file the first time: 42 s on a busy CI runner.
  it("find the translated surfaces", () => {
    expect(files.length).toBeGreaterThan(10);
    // the reader of the macros' output works: it finds the messages, so an empty "missing" below means something
    expect(files.flatMap(idsOf).length).toBeGreaterThan(150);
  }, 90_000);

  it("hold a Korean and a Spanish line for every message the translated surfaces use", () => {
    for (const locale of ["ko", "es"] as const) {
      const catalog = catalogOf(locale) as Record<string, unknown>;
      const missing = files.flatMap((file) =>
        idsOf(file)
          .filter((id) => !(catalog[id] as unknown[] | undefined)?.length)
          .map((id) => `${locale} ${file.slice(SRC.length - 1)}: ${id}`),
      );
      expect(missing).toEqual([]);
    }
  }, 20_000);

  // every area has its own catalog per language: 0 missing and nothing left over, so a lane that adds a message cannot ship it untranslated
  it.each(AREAS)("keep the %s area complete in Korean and Spanish, with the same placeholders as the English", (area) => {
    const source = readPo(`${LOCALES_DIR}/en/${area}.po`);
    for (const locale of ["ko", "es"] as const) {
      const translated = readPo(`${LOCALES_DIR}/${locale}/${area}.po`);
      expect(translated.map((m) => m.id)).toEqual(source.map((m) => m.id));
      expect(translated.filter((m) => !m.str.trim()).map((m) => `${locale}: ${m.id}`)).toEqual([]);
      const wrong = translated.filter((m) => placeholders(m.str).join() !== placeholders(m.id).join()).map((m) => `${locale}: ${m.id}`);
      expect(wrong).toEqual([]);
    }
  });
});

/**
 * Messages that one area translates one way and another area another, found when the guard below was written (Dec 24). The catalogs are merged into one
 * per language (catalog-ko.ts, catalog-es.ts), the later area winning, so only one of each pair is ever shown and the others are dead. Each wants a context
 * where the meanings differ ("Report", "Code", "Link"), or the same words where they don't. Taken off this list as each is fixed; nothing is added to it.
 */
const KNOWN_CLASHES: ReadonlySet<string> = new Set([
  "es Add a picture",
  "es Add {0}",
  "es All",
  "es Asking {name} for your plan…",
  "es Changed",
  "es Changes",
  "es Clear",
  "es Created",
  "es How long",
  "es Link",
  "es Made by your Sylo",
  "es Made {day}",
  "es Message {name}",
  "es New",
  "es New chat",
  "es Nothing here yet.",
  "es Nothing was added.",
  "es Pause",
  "es Remove",
  "es Removed",
  "es Rename",
  "es Replaced",
  "es Report",
  "es Reset to default",
  "es Sharing",
  "es This Mac",
  "es This week’s Sparks used",
  "es Today at {time}",
  "es Used",
  "es Yesterday at {time}",
  "es used",
  "es {seconds}s",
  "ko Access",
  "ko Add a picture",
  "ko Add {0}",
  "ko Asking {name} for your plan…",
  "ko Changed",
  "ko Changes",
  "ko Check your connection, then try again.",
  "ko Clear",
  "ko Code",
  "ko Created",
  "ko Editing",
  "ko Heads-up",
  "ko How long",
  "ko Keep holding",
  "ko Link",
  "ko Made by your Sylo",
  "ko Made {day}",
  "ko Mepedia",
  "ko More",
  "ko Move here",
  "ko New",
  "ko Not available yet",
  "ko Nothing was added.",
  "ko Now",
  "ko Pause",
  "ko Phone",
  "ko Place",
  "ko Rename",
  "ko Replaced",
  "ko Report",
  "ko Reset to default",
  "ko Sharing",
  "ko That didn’t work. Try again.",
  "ko This week’s Sparks used",
  "ko Used",
  "ko Voice",
  "ko Yes",
  "ko You said not now. Nothing changed.",
  "ko Your Sylo is busy. Try again in a moment.",
  "ko {count, plural, one {# item} other {# items}}",
  "ko {first} and {second}",
]);

describe("a message two areas share", () => {
  // the merged catalog keeps one translation per id: another area's would change words the person sees today, where this area isn't even on the screen
  it("has the same words in each area, in each language, unless a context tells them apart", () => {
    const found: string[] = [];
    for (const locale of ["ko", "es"] as const) {
      const byId = new Map<string, Map<string, string>>();
      for (const area of AREAS) {
        for (const m of readPo(`${LOCALES_DIR}/${locale}/${area}.po`)) {
          const key = `${m.context ?? ""}\u0004${m.id}`;
          const areas = byId.get(key) ?? new Map<string, string>();
          areas.set(area, m.str);
          byId.set(key, areas);
        }
      }
      for (const [key, areas] of byId) {
        const id = key.split("\u0004")[1] as string;
        if (new Set(areas.values()).size > 1 && !KNOWN_CLASHES.has(`${locale} ${id}`)) {
          found.push(`${locale} ${id}: ${[...areas].map(([area, str]) => `${area} "${str}"`).join(", ")}`);
        }
      }
    }
    expect(found).toEqual([]);
  });

  it("is still a clash for each one allowed above, so a fixed one leaves the list", () => {
    const still = new Set<string>();
    for (const locale of ["ko", "es"] as const) {
      const byId = new Map<string, Set<string>>();
      for (const area of AREAS) {
        for (const m of readPo(`${LOCALES_DIR}/${locale}/${area}.po`)) {
          if (m.context !== undefined) continue;
          byId.set(m.id, (byId.get(m.id) ?? new Set()).add(m.str));
        }
      }
      for (const [id, strs] of byId) if (strs.size > 1) still.add(`${locale} ${id}`);
    }
    expect([...KNOWN_CLASHES].filter((each) => !still.has(each))).toEqual([]);
  });
});

describe("plain functions follow the language", () => {
  it("read English and then Korean from the same call", () => {
    expect(themeWord("dark")).toBe("Dark");
    setLocale("ko");
    expect(themeWord("dark")).toBe("다크");
  });

  it("count in each language's way", () => {
    expect([cardCount(0), cardCount(1), cardCount(3), codeCount(2)]).toEqual(["None", "1 card", "3 cards", "2 codes"]);
    setLocale("ko");
    expect([cardCount(0), cardCount(1), cardCount(3), codeCount(2)]).toEqual(["없음", "카드 1장", "카드 3장", "코드 2개"]);
  });

  it("say the product's name in each language and a name the person gave exactly as given", () => {
    expect([shownName("Sylo"), shownName("Ben"), unnamedSylo()]).toEqual(["Sylo", "Ben", "your Sylo"]);
    setLocale("ko");
    expect([shownName("Sylo"), shownName("Ben"), unnamedSylo()]).toEqual(["사일로", "Ben", "내 사일로"]);
    setLocale("es");
    expect([shownName("Sylo"), shownName("Ben"), unnamedSylo()]).toEqual(["Sylo", "Ben", "tu Sylo"]);
  });

  it("count the Spanish way", () => {
    setLocale("es");
    expect([cardCount(0), cardCount(1), cardCount(3), codeCount(2)]).toEqual(["Ninguno", "1 tarjeta", "3 tarjetas", "2 códigos"]);
    expect(themeWord("dark")).toBe("Oscuro");
  });

  it("write dates the way the language does", () => {
    const noon = new Date(2026, 9, 11, 12).getTime();
    expect(i18n.date(noon, { month: "short", day: "numeric" })).toBe("Oct 11");
    setLocale("ko");
    expect(i18n.date(noon, { month: "short", day: "numeric" })).toBe("10월 11일");
    expect(i18n.number(1250000)).toBe("1,250,000");
  });
});
