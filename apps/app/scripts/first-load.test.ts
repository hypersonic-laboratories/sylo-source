// What a phone's release bundle evaluates at two of its steps: the app's start (the language) and a first visit to a tab other than Chat (the screens). The
// files run as Metro emits them (./metro-modules.mts), so a module that a change makes run earlier, or all at once, shows up here as a count.
import { describe, expect, it } from "vitest";

import { esm, runAsBundled } from "./metro-modules.mts";

const AREAS = ["chat", "core", "mepedia", "music", "people", "settings"];
const catalogs = (evaluated: string[]) => evaluated.filter((name) => name.startsWith("locales/")).sort();

/** A stand-in for Lingui's runtime: what the app's i18n module asks of it. */
function lingui() {
  const messages: Record<string, Record<string, unknown>> = {};
  const i18n = {
    locale: undefined as string | undefined,
    load(locale: string, catalog: Record<string, unknown>) {
      messages[locale] = { ...messages[locale], ...catalog };
    },
    activate(locale: string) {
      i18n.locale = locale;
    },
    get messages() {
      return messages[i18n.locale ?? ""] ?? {};
    },
  };
  return esm({ i18n });
}

function startLanguage() {
  const runtime = lingui();
  const run = runAsBundled("i18n/index.ts", {
    platform: "ios",
    follow: (file) => file.startsWith("i18n/"),
    stub: (name) => {
      if (name === "@lingui/core") {
        return runtime;
      }
      if (name.startsWith("locales/")) {
        return esm({ messages: { [`${name}:hello`]: [name] } });
      }
      return esm({ installPluralRules: () => undefined });
    },
  });
  return { ...run, i18n: runtime.i18n };
}

describe("a phone's start", () => {
  // breaks when the catalogs are a table of every language built at import (each language's areas spread into it), which runs all three at launch
  it("parses English's catalog alone", () => {
    const run = startLanguage();
    expect(run.i18n.locale).toBe("en");
    expect(run.i18n.messages).toHaveProperty(["locales/en/chat:hello"]);
    expect(catalogs(run.evaluated)).toEqual([
      "locales/en/chat",
      "locales/en/core",
      "locales/en/mepedia",
      "locales/en/music",
      "locales/en/people",
      "locales/en/settings",
    ]);
  });

  it("parses Korean's when the person switches to Korean, and Spanish's never", () => {
    const run = startLanguage();
    (run.exports.setLocale as (locale: string) => void)("ko");
    expect(catalogs(run.evaluated)).toEqual([...AREAS.map((area) => `locales/en/${area}`), ...AREAS.map((area) => `locales/ko/${area}`)]);
    expect(run.i18n.locale).toBe("ko");
    expect(run.i18n.messages).toHaveProperty(["locales/ko/settings:hello"]);
  });
});

describe("a phone's first visit to a tab other than Chat", () => {
  function lateScreens() {
    const element = (type: unknown, props: unknown) => ({ type, props });
    const screens = new Map<string, () => void>();
    const run = runAsBundled("lazy/screen.ts", {
      platform: "ios",
      follow: (file) => ["lazy/screen.ts", "lazy/screens.ts", "lazy/screens-remote.ts"].includes(file),
      stub: (name) => {
        if (name === "react") {
          return { createElement: element };
        }
        const screen = () => undefined;
        screens.set(name, screen);
        return esm({ default: screen });
      },
    });
    return { run, screens, ran: () => run.evaluated.filter((name) => name.startsWith("screens/") || name.startsWith("lazy/lab-gate")) };
  }

  // breaks when the table holds the screens themselves: building it evaluates every screen of the app (and all they import) on the first visit
  it("evaluates the screen it draws and no other", () => {
    const { run, screens, ran } = lateScreens();
    const Feed = (run.exports.lateScreen as (key: string) => (props: object) => { type: unknown })("(app)/feed/index");
    expect(ran()).toEqual([]);
    const drawn = Feed({});
    expect(ran()).toEqual(["screens/(app)/feed/index"]);
    expect(drawn.type).toBe(screens.get("screens/(app)/feed/index"));
  });

  it("draws the same component each time, and a Remote screen from Remote's table", () => {
    const { run, screens, ran } = lateScreens();
    const lateScreen = run.exports.lateScreen as (key: string) => (props: object) => { type: unknown };
    const first = lateScreen("(app)/mepedia/index")({});
    const again = lateScreen("(app)/mepedia/index")({});
    expect(again.type).toBe(first.type);
    expect(lateScreen("(app)/code/index")({}).type).toBe(screens.get("screens/(app)/code/index"));
    expect(ran()).toEqual(["screens/(app)/mepedia/index", "screens/(app)/code/index"]);
  });
});
