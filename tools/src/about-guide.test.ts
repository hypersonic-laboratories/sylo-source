import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ATTACH_LIMITS } from "@sylo/protocol/client/attachments";
import { STARTERS } from "@sylo/protocol/client/starters";
import { MAX_VOICE_MS } from "@sylo/protocol/client/voice";
import { describe, expect, it } from "vitest";

// What `sylo about show` tells the person (packages/cli/src/about.ts) against the app it describes. The guide is words, so it can only drift
// from the app by someone changing one side: each check below ties a claim to the line of the app that makes it true, and fails with what to
// edit. Nothing here reads a model; the always-on cost of the guide is the prompt measure's (`pnpm prompt:measure`), as the guide itself is
// fetched only when someone asks.
const SRC = fileURLToPath(new URL("../../apps/app/src/", import.meta.url));
const { ABOUT_TOPICS } = (await import(new URL("../../packages/cli/src/about.ts", import.meta.url).href)) as {
  ABOUT_TOPICS: Record<string, { readonly text: readonly string[] }>;
};
const { RELEASE } = (await import(new URL("../../apps/app/src/release.ts", import.meta.url).href)) as {
  RELEASE: { readonly tabs: Record<string, boolean>; readonly settings: { readonly calendarSoon: boolean } };
};

const app = (path: string): string => readFileSync(join(SRC, path), "utf8").replaceAll("’", "'").replaceAll("\u00a0", " ");
const guide = (topic: string): string => {
  const entry = ABOUT_TOPICS[topic];
  if (entry === undefined) {
    throw new Error(`the about guide has no topic "${topic}"`);
  }
  return entry.text.join("\n");
};
const NUMBER_WORDS: Readonly<Record<number, string>> = { 3: "three", 4: "four", 5: "five", 6: "six", 7: "seven" };
const allGuide = Object.keys(ABOUT_TOPICS).map(guide).join("\n");

/** Every source file of the app under `dir`, tests left out. */
function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: "utf8" })
    .filter((name) => /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name))
    .map((name) => join(dir, name));
}

/** Each phrase the guide says as the app's own words, with the file that draws it. The guide says it in `topic`, and the file still has it. */
const LABELS: readonly { readonly topic: string; readonly file: string; readonly say: readonly string[] }[] = [
  { topic: "side-chats", file: "features/sidechats/SidebarBody.tsx", say: ["New side chat", "Archived"] },
  { topic: "side-chats", file: "features/sidechats/ThreadMenu.tsx", say: ["Rename", "Pin", "Archive", "Unarchive", "Delete"] },
  { topic: "voice-and-files", file: "features/chat/attachments/AttachSheet.tsx", say: ["Add to this message", "Camera", "Photos", "Files"] },
  { topic: "voice-and-files", file: "features/settings/SettingsScreen.tsx", say: ["Custom words"] },
  { topic: "things", file: "features/things/tasks.ts", say: ["Now", "To Do", "Done"] },
  { topic: "feed", file: "features/feed/FeedParts.tsx", say: ["Customize feed"] },
  { topic: "feed", file: "features/feed/FeedPost.tsx", say: ["Discuss", "Why I created this post"] },
  { topic: "ideas", file: "features/ideas/IdeaSheet.tsx", say: ["Let's do it", "More like this", "Not interested"] },
  { topic: "ideas", file: "features/ideas/model.ts", say: ["Getting started"] },
  { topic: "mepedia", file: "features/mepedia/header.ts", say: ["Import memories", "Memory settings"] },
  { topic: "mepedia", file: "features/mepedia/MemoryScreen.tsx", say: ["What Sylo keeps", "Memory"] },
  { topic: "mepedia", file: "features/mepedia/memory-view.ts", say: ["Export your facts", "Forget everything"] },
  { topic: "mepedia", file: "features/mepedia/welcome.ts", say: ["Add a fact"] },
  { topic: "emergency-kit", file: "features/onboarding/kit/EmergencyKit.tsx", say: ["Show words", "I've saved it", "Wipe the fog"] },
  { topic: "emergency-kit", file: "features/settings/AccountScreen.tsx", say: ["Emergency Kit"] },
  // the first steps' titles are the protocol's (`STARTER_TITLES`): the Tasks screen, `sylo todo list` and the edge all say them from there
  { topic: "emergency-kit", file: "../../../packages/protocol/src/client/starters.ts", say: ["Save your Emergency Kit"] },
  { topic: "plan", file: "features/settings/PlanScreen.tsx", say: ["Plan & Sparks", "opens when Sylo launches"] },
  { topic: "connectors", file: "features/settings/ConnectorsScreen.tsx", say: ["Connectors"] },
  { topic: "connectors", file: "features/things/starter-words.ts", say: ["Connect email"] },
  { topic: "browser", file: "features/background/BrowserPreview.tsx", say: ["Watch"] },
  { topic: "browser", file: "features/chat/browser/LiveBrowserScreen.tsx", say: ["Take control", "Hand back to Sylo", "Stop"] },
  { topic: "routines", file: "../../../packages/protocol/src/client/starters.ts", say: ["Set up morning brief"] },
];

describe("the about guide", () => {
  it("says each label as the app draws it, and the app still draws it", () => {
    for (const { topic, file, say } of LABELS) {
      const source = app(file);
      for (const phrase of say) {
        expect(guide(topic).includes(phrase), `${topic} no longer says "${phrase}"`).toBe(true);
        expect(
          source.includes(phrase),
          `"${phrase}" is gone from ${file}: say what the app says now in the "${topic}" topic of packages/cli/src/about.ts`,
        ).toBe(true);
      }
    }
  });

  it("names every tab of the build, and none it hides", () => {
    // the tabs only: the page apps (Remote, the Hub) are in the same file, before them
    const table = app("nav/tab-table.ts").split("export const ALL_TABS")[1] ?? "";
    const labels = new Map(
      [...table.matchAll(/id: "(\w+)",\s*segment: "[^"]*",\s*href: "[^"]*",(?:\s*\/\/[^\n]*)*\s*get label\(\) \{\s*return t`([^`]+)`;/g)].map((match) => [
        match[1] ?? "",
        match[2] ?? "",
      ]),
    );
    expect([...labels.keys()].sort()).toEqual(Object.keys(RELEASE.tabs).sort());
    const sylo = guide("sylo");
    for (const [id, shown] of Object.entries(RELEASE.tabs)) {
      const label = labels.get(id) ?? "";
      if (shown) {
        expect(sylo.includes(label), `the tab ${label} is in the app: say it in the "sylo" topic`).toBe(true);
      } else {
        expect(allGuide, `the tab ${label} is hidden in this build: the guide must not send people to it`).not.toMatch(new RegExp(`\\b${label} tab\\b`));
      }
    }
    const count = Object.values(RELEASE.tabs).filter(Boolean).length;
    expect(sylo.includes(`${NUMBER_WORDS[count] ?? count} tabs`), `the build shows ${count} tabs: the "sylo" topic says how many`).toBe(true);
  });

  it("names every Settings row, or says it is early", () => {
    // The phone's list and the rows it is made of; the desktop's General page after them has Appearance's own rows.
    const whole = app("features/settings/SettingsScreen.tsx");
    const settings = whole.slice(0, whole.search(/title=(?:"General"|\{t`General`\})/));
    const rows = [...settings.matchAll(/<Row\s+(?:big\s+)?(?:icon=\{[^}]*\}\s+)?title=(?:"([^"]+)"|\{t`([^`]+)`\})/g)].map(
      (match) => match[1] ?? match[2] ?? "",
    );
    // Computer use is the Mac app's own page and Sign out is an action: neither is a place to go for something.
    const said = new Set([
      "Account",
      "Recovery words",
      "Unlock log",
      "Custom words",
      "Autonomy",
      "Wallet",
      "Appearance",
      "Connectors",
      "Model",
      "Data controls",
      "Privacy",
      "Help & support",
      "Legal info",
      // the voice your Sylo calls in: calls do real work, so it is no early preview
      "Phone calls",
    ]);
    const early = new Set(["Messaging channels", "Devices"]);
    // Language opens Appearance, the page the topic already names
    const left = new Set(["Pod", "Logins", "Personal Info", "Sign out", "Computer use", "Language"]);
    const text = guide("settings");
    for (const title of rows) {
      expect(
        said.has(title) || early.has(title) || left.has(title),
        `Settings has a row "${title}": say it in the "settings" topic, or list it here as left out`,
      ).toBe(true);
    }
    for (const title of said) {
      expect(rows, `Settings lost its row "${title}"`).toContain(title);
      expect(text.includes(title), `the "settings" topic no longer says "${title}"`).toBe(true);
    }
    for (const title of early) {
      expect(rows, `Settings lost its row "${title}"`).toContain(title);
      expect(text.includes(title), `the "settings" topic no longer says "${title}"`).toBe(true);
    }
    expect(text.includes("early previews")).toBe(true);
    expect(text).not.toMatch(/Phone calls[^.]*early previews/);
  });

  it("names the five pages of Your Sylo and the filters of Ideas and Mepedia as the app has them", () => {
    const pages = [...app("features/sylo/section.ts").matchAll(/return t`([^`]+)`/g)].map((match) => match[1] ?? "");
    expect(pages.length).toBeGreaterThan(0);
    for (const label of pages) {
      expect(guide("your-sylo").includes(label), `Your Sylo's page has "${label}"`).toBe(true);
    }
    const pills = [...app("features/ideas/model.ts").matchAll(/label: "([^"]+)"/g)].map((match) => match[1] ?? "");
    for (const label of pills) {
      expect(guide("ideas").includes(label), `Ideas has the pill "${label}"`).toBe(true);
    }
    // the tab's three lists (their labels carry a count: "Facts · 143")
    const lists = [...app("features/mepedia/tab/Parts.tsx").matchAll(/: t`(Facts|Pages|Sources)` \}/g)].map((match) => match[1] ?? "");
    expect(lists).toEqual(["Facts", "Pages", "Sources"]);
    for (const label of lists) {
      expect(guide("mepedia").includes(label), `Mepedia has "${label}"`).toBe(true);
    }
  });

  it("gives every starter task a line, or says why it has none", () => {
    // A starter the guide's "things" topic says in words, by the phrase it uses; the rest are left out for the reason given.
    const said: Record<string, string> = {
      "connect-email": "connect your email",
      import: "bring over your memory",
      "kept-words": "save your emergency kit",
      brief: "set up a morning brief",
    };
    const left: Record<string, string> = {
      connect: "a parent, done when its children are",
      "connect-calendar": "coming soon until a calendar provider is connected, and the connectors topic says Google Calendar works",
      "own-face": "only where your Sylo makes pictures",
      card: "only where the wallet keeps cards, which is an early preview",
      setup: "a parent the flat list does not draw",
      autonomy: "not in the flat list of four",
      feed: "not in the flat list of four",
      named: "done by what onboarding asks",
      hatched: "done by what onboarding asks",
    };
    const things = guide("things").toLowerCase();
    for (const { id } of STARTERS) {
      expect(id in said || id in left, `the starter "${id}" is new: say it in the "things" topic and in this table, or add it to left with a reason`).toBe(
        true,
      );
      const phrase = said[id]?.toLowerCase();
      if (phrase !== undefined) {
        expect(things.includes(phrase), `the "things" topic no longer says "${phrase}"`).toBe(true);
      }
    }
  });

  it("holds the numbers it says to the ones the app enforces", () => {
    const files = guide("voice-and-files");
    expect(files.includes(`up to ${ATTACH_LIMITS.perMessage} to a message`)).toBe(true);
    expect(files.includes(`${ATTACH_LIMITS.perFileBytes / (1024 * 1024)} MB each`)).toBe(true);
    expect(files.includes(`${MAX_VOICE_MS / 60_000} minutes`)).toBe(true);
    const plan = guide("plan");
    const sparks = app("features/settings/sparks.ts");
    for (const figure of ["250M Sparks a week", "5 GB", "$20 a month", "1.25B Sparks a week", "25 GB"]) {
      expect(sparks.includes(figure), `Plans no longer say "${figure}"`).toBe(true);
    }
    for (const figure of ["250M Sparks a week", "5 GB", "$20 a month", "1.25B Sparks", "25 GB"]) {
      expect(plan.includes(figure), `the "plan" topic no longer says "${figure}"`).toBe(true);
    }
  });

  it("says Save it for me only while the app has it", () => {
    // Held in an open pull request when the guide was written: the day the app has the button, the Emergency Kit topic must say it too.
    const has = sourceFiles(SRC).some((file) => readFileSync(file, "utf8").includes("Save it for me"));
    expect(
      guide("emergency-kit").includes("Save it for me"),
      has
        ? 'the app has "Save it for me": say what it does in the "emergency-kit" topic'
        : 'the app has no "Save it for me": stop saying it in the "emergency-kit" topic',
    ).toBe(has);
  });

  it("says calendars work through Google, which Connectors shows as Coming soon only until a calendar provider is connected", () => {
    expect(RELEASE.settings.calendarSoon).toBe(true);
    expect(guide("connectors").includes("Google Calendar")).toBe(true);
    expect(allGuide).not.toContain("Calendar isn't built yet");
    expect(allGuide).not.toContain("Not yet: calendars");
  });

  it("never says a thing the app calls by another name", () => {
    // Words the app and the copy rules retired.
    expect(allGuide).not.toMatch(/\b(assistant|chatbot)\b/i);
    expect(allGuide).not.toMatch(/Settings › Look|\bToday tab\b|\bLibrary tab\b|\bThings tab\b/);
  });
});
