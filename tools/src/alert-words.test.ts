// The notifications' fixed words in each language the app speaks (backend API spec, rule 109): the backend's English alert and its keys, the
// iPhone's Localizable.strings (app.config.ts's locales) and the Android strings.xml (modules/sylo-notify) say the same words, for every kind.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const APP = `${ROOT}apps/app/`;
const RES = `${APP}modules/sylo-notify/android/src/main/res/`;

type Language = "en" | "es" | "ko";
type Words = Readonly<Record<Language, string>>;
type AppConfigModule = {
  readonly ALERT_LANGUAGES: readonly Language[];
  readonly ALERT_WORDS: Readonly<Record<string, Words>>;
  readonly alertLocales: () => Record<string, { readonly ios: { readonly "Localizable.strings": Readonly<Record<string, string>> } }>;
  readonly default: (context: { config: Record<string, unknown> }) => { readonly locales?: Readonly<Record<string, unknown>> };
};
type NotificationsModule = {
  readonly ALERTS: Readonly<Record<string, string>>;
  readonly apnsLocKey: (kind: string) => string;
  readonly fcmLocKey: (kind: string) => string;
};

const app = (await import(new URL("../../apps/app/app.config.ts", import.meta.url).href)) as AppConfigModule;
const api = (await import(new URL("../../apps/api/src/push/notifications.ts", import.meta.url).href)) as NotificationsModule;
// Expo's own reading of the locales, as the build's prebuild runs it.
const expoRequire = createRequire(createRequire(`${APP}x.js`).resolve("expo/package.json"));
interface Resolved {
  readonly localesMap: Readonly<Record<string, Readonly<Record<string, string>>>>;
  // biome-ignore lint/style/useNamingConvention: Expo's own name for it.
  readonly localizableStringsIOS: Readonly<Record<Language, Readonly<Record<string, string>>>>;
}
const expoLocales = expoRequire("@expo/config-plugins/build/utils/locales") as {
  getResolvedLocalesAsync: (root: string, input: unknown, platform: "ios" | "android") => Promise<Resolved>;
};
const r8 = createRequire(`${APP}x.js`)(`${APP}plugins/with-sylo-android-r8.js`) as { KEEP_XML: string };

const FOLDERS: Readonly<Record<Language, string>> = { en: "values", es: "values-es", ko: "values-ko" };

/** The strings of one strings.xml, by name; a string with markup or an escape in it is refused, as none of these needs one. */
function androidStrings(language: Language): Record<string, string> {
  const xml = readFileSync(`${RES}${FOLDERS[language]}/strings.xml`, "utf8");
  const found: Record<string, string> = {};
  for (const [, name = "", value = ""] of xml.matchAll(/<string name="([a-z_]+)">([^<]*)<\/string>/g)) {
    expect(value, name).not.toMatch(/[\\'"&@?]/);
    found[name] = value;
  }
  expect(xml.match(/<string /g)?.length).toBe(Object.keys(found).length);
  return found;
}

const kinds = Object.keys(app.ALERT_WORDS);

describe("the notifications' fixed words", () => {
  it("are the backend's alerts in English, kind for kind, with no `keys` (the rotation notice's) yet", () => {
    expect(kinds.sort()).toEqual(Object.keys(api.ALERTS).sort());
    for (const kind of kinds) {
      expect(app.ALERT_WORDS[kind]?.en).toBe(api.ALERTS[kind]);
    }
    expect(kinds).toEqual(expect.arrayContaining(["people", "ask", "group", "review"]));
    expect(kinds).not.toContain("keys");
  });

  it("are in every language the app speaks, none of them empty or the English left in", () => {
    expect([...app.ALERT_LANGUAGES]).toEqual(["en", "es", "ko"]);
    for (const kind of kinds) {
      const words = app.ALERT_WORDS[kind];
      for (const language of app.ALERT_LANGUAGES) {
        expect(words?.[language].trim(), `${kind} ${language}`).not.toBe("");
      }
      expect(words?.es).not.toBe(words?.en);
      expect(words?.ko).toMatch(/[\uAC00-\uD7A3]/);
    }
  });
});

describe("on an iPhone", () => {
  it("each language's Localizable.strings holds every kind under the APNs alert's loc-key", () => {
    const locales = app.alertLocales();
    expect(Object.keys(locales)).toEqual(["en", "es", "ko"]);
    for (const language of app.ALERT_LANGUAGES) {
      const strings = locales[language]?.ios["Localizable.strings"] ?? {};
      expect(Object.keys(strings)).toHaveLength(kinds.length);
      for (const kind of kinds) {
        expect(strings[`"${api.apnsLocKey(kind)}"`], `${kind} ${language}`).toBe(app.ALERT_WORDS[kind]?.[language]);
      }
    }
  });

  it("is what Expo writes into the build: valid .strings lines, Spanish and Korean included", async () => {
    const resolved = await expoLocales.getResolvedLocalesAsync(APP, app.alertLocales(), "ios");
    expect(Object.keys(resolved.localizableStringsIOS)).toEqual(["en", "es", "ko"]);
    // Expo writes `${key} = "${value}";` for each entry, escaping nothing: the key brings its quotes, and nothing holds a quote or backslash.
    for (const [language, strings] of Object.entries(resolved.localizableStringsIOS)) {
      for (const [key, value] of Object.entries(strings)) {
        expect(`${key} = "${value}";`, language).toMatch(/^"[^"\\]+" = "[^"\\]+";$/);
      }
    }
    expect(resolved.localizableStringsIOS.es['"Your Sylo has a message"']).toBe("Tu Sylo tiene un mensaje");
    expect(resolved.localizableStringsIOS.es['"A device was added to your Sylo"']).toBe("Se agregó un dispositivo a tu Sylo");
    // biome-ignore lint/security/noSecrets: words in Korean, which only look random.
    expect(resolved.localizableStringsIOS.ko['"Your Sylo has a message"']).toBe("내 사일로에게서 메시지가 왔어요");
    expect(resolved.localizableStringsIOS.ko['"Someone sent you something"']).toBe("누군가 무언가를 보냈어요");
    // No permission prompt's words change: the Info.plist's strings stay as they are.
    expect(Object.values(resolved.localesMap).every((each) => Object.keys(each).length === 0)).toBe(true);
  });

  it("is set by the app's config for every build", () => {
    expect(app.default({ config: {} }).locales).toEqual(app.alertLocales());
  });
});

describe("on an Android phone", () => {
  it("each language's strings.xml holds every kind under the FCM notification's body_loc_key, the fixed title, a card's line and the channel", () => {
    // The catalogue's words for "Your Sylo", "{sylo} needs you" and "Messages from your Sylo" (apps/app/src/locales), with %1$s for the name.
    const titles: Words = { en: "Your Sylo", es: "Tu Sylo", ko: "내 사일로" };
    const cardLines: Words = { en: "%1$s needs you", es: "%1$s te necesita", ko: "%1$s: 확인이 필요해요" };
    const channels: Words = { en: "Messages from your Sylo", es: "Mensajes de tu Sylo", ko: "내 사일로의 메시지" };
    const fixed = ["sylo_alert_title", "sylo_alert_card_from", "sylo_alert_channel"];
    for (const language of app.ALERT_LANGUAGES) {
      const strings = androidStrings(language);
      expect(Object.keys(strings).sort()).toEqual([...fixed, ...kinds.map((kind) => api.fcmLocKey(kind))].sort());
      expect(strings.sylo_alert_title).toBe(titles[language]);
      expect(strings.sylo_alert_card_from).toBe(cardLines[language]);
      expect(strings.sylo_alert_channel).toBe(channels[language]);
      for (const kind of kinds) {
        expect(strings[api.fcmLocKey(kind)], `${kind} ${language}`).toBe(app.ALERT_WORDS[kind]?.[language]);
      }
    }
    expect(androidStrings("es").sylo_alert_card).toBe("Tu Sylo te necesita");
    expect(androidStrings("es").sylo_alert_people).toBe("Alguien te envió algo");
    expect(androidStrings("ko").sylo_alert_card).toBe("내 사일로가 확인을 기다려요");
    expect(androidStrings("ko").sylo_alert_task).toBe("내 사일로가 작업을 마쳤어요");
  });

  it("draws the fixed words of every kind from those strings when a notice can't be opened, a message's for a kind it doesn't know, and no English of its own", () => {
    const notifier = readFileSync(`${APP}modules/sylo-notify/android/src/main/java/expo/modules/sylo/notify/NoticeNotifier.kt`, "utf8");
    for (const kind of kinds.filter((each) => each !== "message")) {
      expect(notifier).toContain(`"${kind}" -> R.string.sylo_alert_${kind}`);
    }
    expect(notifier).toContain("else -> R.string.sylo_alert_message");
    expect(notifier).toContain("R.string.sylo_alert_title");
    expect(notifier).toContain("getString(R.string.sylo_alert_card_from, spec.agent)");
    expect(notifier).toContain("getString(R.string.sylo_alert_channel)");
    expect(notifier).not.toMatch(/"Your Sylo (has a message|needs you|finished a task)"|needs you"|"Messages from your Sylo"/);
  });

  it("keeps the strings through resource shrinking, as Firebase looks them up by name", () => {
    expect(r8.KEEP_XML).toContain("@string/sylo_alert_*");
  });
});
