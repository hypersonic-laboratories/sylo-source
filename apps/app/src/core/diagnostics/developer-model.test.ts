// The developer screen's rows, and Copy all's text: the same rows, every one, so a tester pastes what they saw; the warning when your Sylo is
// newer than the app; and what each part says when it has nothing to show.
import { describe, expect, it } from "vitest";
import type { LogEntry } from "./app-log.ts";
import type { BuildFacts } from "./build-facts.ts";
import { type DeveloperInput, developerSections, developerText, entryLine, OLDER_THAN_SYLO, zoneOf } from "./developer-model.ts";
import type { LinkFacts } from "./link-facts.ts";
import type { SyloRecordView } from "./sylo-side.ts";

const AT = new Date(2026, 9, 13, 9, 41, 2).getTime();

/** A commit's 40 hex digits, of no particular commit. */
const COMMIT = "c0ffee".repeat(7).slice(0, 40);

const BUILD: BuildFacts = {
  platform: "android",
  osVersion: "16",
  apiLevel: 36,
  appVersion: "1.0.0",
  nativeBuild: "6",
  distribution: undefined,
  isSyloDev: false,
  profile: "play",
  profileFrom: "remembered",
  commit: COMMIT,
  env: "staging",
  update: { id: "a1b2c3d4-0000-4000-8000-000000000000", publishedAt: AT, isEmbedded: false, isEmergency: false, runtimeVersion: "f00d", channel: "staging" },
  protocolMinor: 8,
  server: "edge.staging.example.com",
  reporting: "on",
};

const LINK: LinkFacts = {
  state: "open",
  since: AT,
  closeCode: undefined,
  closedByApp: undefined,
  helloMinor: 8,
  welcomeMinor: 8,
  syloMinor: undefined,
  isOutdated: false,
};

const LOG: readonly LogEntry[] = [
  { n: 2, at: AT, level: "info", event: "welcome", fields: { minor: 8, sealed: true } },
  { n: 1, at: AT - 1000, level: "info", event: "connection.open", fields: {} },
];

const INPUT: DeveloperInput = {
  build: BUILD,
  link: LINK,
  chat: { status: { kind: "connecting", attempt: 1 }, isOpen: true, isOutdated: false },
  keys: undefined,
  notifications: { permission: "granted", canAskAgain: false, registered: true, registeredAt: AT, failure: undefined },
  log: LOG,
  sylo: undefined,
};

function rowsOf(input: DeveloperInput, id: string): ReadonlyMap<string, string> {
  const section = developerSections(input).find((each) => each.id === id);
  return new Map((section?.rows ?? []).map((row) => [row.label, row.value]));
}

describe("developerSections", () => {
  it("says what this app is", () => {
    const app = rowsOf(INPUT, "app");
    expect(app.get("Platform")).toBe("android 16 (API 36)");
    expect(app.get("App version")).toBe("1.0.0 (build 6)");
    expect(app.get("Build profile")).toBe("play (from this build's own launch), on the staging channel");
    expect(app.get("Commit")).toBe(COMMIT.slice(0, 12));
    expect(app.get("Runs")).toBe("update a1b2c3d4-0000-4000-8000-000000000000, published 2026-10-13 09:41:02");
    expect(app.get("Client protocol")).toBe("1.8");
    expect(app.get("Server")).toBe("edge.staging.example.com");
    expect(app.get("Error reporting")).toBe("on, to our GlitchTip");
  });

  it("names the update channel beside the build profile, so a review build shows as one even while an update runs", () => {
    const review = { ...BUILD, profile: "review" as const, profileFrom: "bundle" as const, update: { ...BUILD.update, channel: "review" } } as BuildFacts;
    expect(rowsOf({ ...INPUT, build: review }, "app").get("Build profile")).toBe("review, on the review channel");
    const unknown = { ...review, profile: undefined, profileFrom: undefined };
    expect(rowsOf({ ...INPUT, build: unknown }, "app").get("Build profile")).toBe(
      "not known: this launch runs an update, and this build's own launch wasn't seen here; on the review channel",
    );
    const web = { ...BUILD, platform: "web", profile: undefined, profileFrom: undefined, update: undefined };
    expect(rowsOf({ ...INPUT, build: web }, "app").get("Build profile")).toBe("none: not an EAS build, and it takes no updates");
    expect([...rowsOf(INPUT, "app").keys()]).not.toContain("Update channel");
  });

  it("says Sylo Dev's build profile and channel as they are: no EAS profile, updates from its own server", () => {
    const dev = { ...BUILD, isSyloDev: true, profile: undefined, profileFrom: undefined, update: { ...BUILD.update, channel: undefined } } as BuildFacts;
    expect(rowsOf({ ...INPUT, build: dev }, "app").get("Build profile")).toBe("dev (Sylo Dev, not an EAS build), taking updates from its own server");
    // a build that is not Sylo Dev, running an update with no channel and no known profile, keeps saying it does not know
    expect(rowsOf({ ...INPUT, build: { ...dev, isSyloDev: false } }, "app").get("Build profile")).toMatch(/^not known/);
  });

  it("says how the connection stands, and warns when your Sylo is newer than the app", () => {
    expect(rowsOf(INPUT, "sylo").get("Connection")).toBe("connected since 2026-10-13 09:41:02");
    expect(rowsOf(INPUT, "sylo").get("The connection speaks")).toBe("1.8");
    expect(rowsOf(INPUT, "sylo").get("Warning")).toBeUndefined();
    const newer = developerSections({ ...INPUT, link: { ...LINK, syloMinor: 9 } }).find((each) => each.id === "sylo");
    expect(newer?.rows.find((row) => row.isWarning === true)?.value).toBe(OLDER_THAN_SYLO);
    const outdated = rowsOf({ ...INPUT, chat: { status: { kind: "stopped" }, isOpen: false, isOutdated: true } }, "sylo");
    expect(outdated.get("Warning")).toBe(OLDER_THAN_SYLO);
  });

  it("says why it isn't connected", () => {
    const closed = { ...LINK, state: "closed" as const, closeCode: 1006, closedByApp: false };
    const retrying = rowsOf(
      { ...INPUT, link: closed, chat: { status: { kind: "retrying", attempt: 3, delayMs: 4000, wasOpened: true }, isOpen: false, isOutdated: false } },
      "sylo",
    );
    expect(retrying.get("Connection")).toBe(
      "not connected, trying again in 4 s (attempt 3); closed 2026-10-13 09:41:02, code 1006, by your Sylo or the network",
    );
    expect(rowsOf({ ...INPUT, chat: undefined }, "sylo").get("Connection")).toBe("none: nobody is signed in on this device");
  });

  it("says where notifications stand", () => {
    expect([...rowsOf(INPUT, "notifications")]).toEqual([
      ["Permission", "granted, not asked again"],
      ["Push token", "registered at 2026-10-13 09:41:02"],
      ["Last registration error", "none this launch"],
    ]);
    const failed = rowsOf(
      { ...INPUT, notifications: { ...INPUT.notifications, registered: false, failure: { at: AT, code: "refused" } } as DeveloperInput["notifications"] },
      "notifications",
    );
    expect(failed.get("Last registration error")).toBe("refused at 2026-10-13 09:41:02");
  });

  it("lists the app's log newest first", () => {
    const log = developerSections(INPUT).find((each) => each.id === "app-log");
    expect(log?.rows.map((row) => row.value)).toEqual(["10-13 09:41:02 welcome minor=8 sealed=true", "10-13 09:41:01 connection.open"]);
  });

  it("lists your Sylo's record and says how it stands, or why there is none", () => {
    const answered: SyloRecordView = {
      state: "answered",
      summary: { serverMinor: 10, model: false, keys: "sleeping", approvals: 1, routineCards: 0, routines: 2 },
      entries: [{ n: 42, at: AT, event: "command.ran", fields: { name: "test send", outcome: "card", duration_ms: 35 } }],
      more: true,
      isAsking: false,
    };
    const sylo = developerSections({ ...INPUT, sylo: answered });
    const record = sylo.find((each) => each.id === "sylo-log");
    expect(record?.rows.map((row) => row.value)).toEqual(['10-13 09:41:02 command.ran name="test send" outcome=card duration_ms=35']);
    expect(record?.note).toBe("1 entry, newest first; older ones are left.");
    const stands = sylo.find((each) => each.id === "sylo")?.rows ?? [];
    expect(stands.find((row) => row.label === "Model")).toEqual({
      label: "Model",
      value: "none configured: no turn starts, and your messages wait",
      isWarning: true,
    });
    expect(stands.find((row) => row.label === "Its version")?.value).toBe("not named by its deployment");
    const noteOf = (view: SyloRecordView | undefined) => developerSections({ ...INPUT, sylo: view }).find((each) => each.id === "sylo-log")?.note;
    expect(noteOf({ ...answered, state: "unsupported", entries: [], summary: undefined })).toBe(
      "Your Sylo doesn't keep this record yet, and the record came in 1.10.",
    );
    expect(noteOf({ ...answered, state: "offline", entries: [] })).toBe("Not asked: the app isn't connected to your Sylo. Ask again once it is.");
    expect(noteOf(undefined)).toBe("None: nobody is signed in on this device.");
    // A Sylo that speaks the record but has written none yet still says how it stands.
    const empty = developerSections({ ...INPUT, sylo: { ...answered, entries: [], more: false } });
    expect(empty.find((each) => each.id === "sylo-log")?.note).toBe("No entries yet: your Sylo has recorded nothing it can show.");
    expect(empty.find((each) => each.id === "sylo")?.rows.some((row) => row.label === "Keys")).toBe(true);
  });
});

describe("developerText", () => {
  it("copies every row of every section, the warnings marked", () => {
    const input = { ...INPUT, link: { ...LINK, syloMinor: 9 } };
    const sections = developerSections(input);
    const text = developerText(sections, AT);
    expect(text.startsWith(`Sylo developer screen\nCopied 2026-10-13 09:41:02 (${zoneOf(AT)})\n`)).toBe(true);
    for (const section of sections) {
      expect(text).toContain(`== ${section.title} ==`);
      for (const row of section.rows) {
        expect(text).toContain(row.value);
      }
    }
    expect(text).toContain(`! Warning: ${OLDER_THAN_SYLO}`);
    expect(text).toContain("10-13 09:41:02 welcome minor=8 sealed=true");
  });
});

describe("entryLine and zoneOf", () => {
  it("writes one entry on one line, and the device's offset", () => {
    expect(entryLine(AT, "connection.close", { code: 1006, by_app: false })).toBe("10-13 09:41:02 connection.close code=1006 by_app=false");
    expect(zoneOf(AT)).toMatch(/^UTC[+-]\d{2}:\d{2}$/);
  });
});
