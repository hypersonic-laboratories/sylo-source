import type { LinguiConfig } from "@lingui/cli";
import { formatter } from "@lingui/format-po";

// English is the source: its text is the message id, written inline where it is used. `pnpm i18n:extract` reads src and keeps one PO catalog per area and language,
// so lanes translating different areas never edit the same file. The area map is listed in src/i18n/README.md; keep the two in step.
const src = (path: string) => `<rootDir>/src/${path}`;
const area = (name: string, include: string[], exclude: string[] = []) => ({
  path: `<rootDir>/src/locales/{locale}/${name}`,
  include: include.map(src),
  exclude: [...exclude.map(src), "**/*.test.ts", "**/*.test.tsx", "**/locales/**", "**/mock/**", "**/dev/**"],
});

const chat = [
  "features/chat",
  "features/sylo",
  "features/call",
  "features/calls",
  "features/voice",
  "features/sidechats",
  "features/stickers",
  "app/(app)/chat",
  "app/sylo",
  "app/call.tsx",
];
const mepedia = [
  "features/mepedia",
  "features/ideas",
  "features/library",
  "features/things",
  "features/today",
  "features/feed",
  "app/(app)/mepedia",
  "app/(app)/ideas",
  "app/(app)/things",
  "app/(app)/today",
  "app/(app)/feed",
  "app/library",
  "app/idea.tsx",
];
const settings = [
  "features/settings",
  "features/vault",
  "features/onboarding",
  "features/pairing",
  "features/keys",
  "features/autonomy",
  "features/privacy",
  "features/unlock-log",
  "features/web-device",
  "screens/(onboarding)",
  "app/settings",
  "app/pairing",
];
/** Music: the app's own folder and its routes. */
const music = ["apps/music", "app/(app)/music"];
/** Everything another person can see or send: every file here writes its words with the macros, with no bare text (scripts/people-words.guard.test.ts reads this list). */
export const people = ["features/people", "features/people-chats"];

const config: LinguiConfig = {
  locales: ["en", "ko", "es"],
  sourceLocale: "en",
  catalogs: [
    area("chat", chat),
    area("mepedia", mepedia),
    area("settings", settings),
    area("people", people),
    area("music", music),
    // everything else in src: a path listed above never lands here
    area("core", [""], [...chat, ...mepedia, ...settings, ...people, ...music]),
  ],
  format: formatter({ lineNumbers: false, origins: true }),
  compileNamespace: "ts",
  // every macro call reads the app's own instance (src/i18n/index.ts), which brings a language's catalog in when shown and speaks English until one is chosen
  // biome-ignore lint/style/useNamingConvention: Trans is Lingui's own export name
  runtimeConfigModule: { i18n: ["@/i18n", "i18n"], useLingui: ["@lingui/react", "useLingui"], Trans: ["@lingui/react", "Trans"] },
};

export default config;
