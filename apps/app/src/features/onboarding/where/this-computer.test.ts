// This computer's pages in the desktop app: the permissions page can be passed without them (holding your Sylo needs none), and either way
// it answers Computer use's own offer so that doesn't open over the app afterwards; a PC asks for none, so its walk has no such page; Keep it
// on and Moving say only what the computer really does, naming it as its own window does ("this Mac", "this PC").
import { describe, expect, it } from "vitest";

import type { HandsState } from "@/core/desktop/hands-commands";
import { readState } from "../../../core/desktop/hands-commands";
import { thisComputer } from "../../../core/home/copy";
import { LOGIN } from "../../hands/login";
import { type FirstRunAnswer, offersSetup } from "../../hands/macState";

import { AFTER_CHROME, computer, pastAllow, whereRoute } from "./route";
import { ALLOW, allWords, KEEP_ON, MOVING } from "./words";

// the app's tests have no Node types: the one call this makes, typed here
const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: URL, enc: "utf8"): string };
const read = (path: string) => fs.readFileSync(new URL(path, import.meta.url), "utf8");

/** A Mac with hands and nothing granted, set up or linked: the one Computer use's offer opens over. */
const NEW = readState({
  supported: true,
  version: 1,
  paused: false,
  linked: false,
  permissions: { accessibility: "notGranted", screenRecording: "notGranted", fullDiskAccess: "notGranted", calendars: "notAsked", contacts: "notAsked" },
  folders: [],
}) as HandsState;
const GRANTED: HandsState = { ...NEW, permissions: { ...NEW.permissions, accessibility: "granted", screenRecording: "granted" } };
/** The desktop app on a Mac that can hold your Sylo, with the computer's setup on; and on a PC, which asks for no permissions. */
const APP = { holdsHere: true, computer: true, permissions: true };
const PC = { holdsHere: true, computer: true, permissions: false };

describe("the permissions page", () => {
  it("set up later goes straight to Keep it on, past Sylo in Chrome, which is part of Computer use too", () => {
    expect(pastAllow("later", true)).toEqual({ route: AFTER_CHROME, firstRun: "later" });
    expect(pastAllow("later", false)).toEqual({ route: AFTER_CHROME, firstRun: "later" });
    expect(AFTER_CHROME).toBe("/where/keep-on");
  });

  it("continued goes on to Sylo in Chrome where the build has it, else Keep it on, as before", () => {
    expect(pastAllow("allowed", true)).toEqual({ route: "/where/chrome", firstRun: null });
    expect(pastAllow("allowed", false)).toEqual({ route: "/where/keep-on", firstRun: null });
  });

  it("set up later answers Computer use's offer so it doesn't open over the app; continuing answers nothing, so it still can", () => {
    const open = { here: true, open: true, over: false } as const;
    expect(offersSetup({ ...open, state: NEW, answered: undefined })).toBe(true);
    expect(offersSetup({ ...open, state: GRANTED, answered: undefined })).toBe(true);
    expect(pastAllow("allowed", true).firstRun).toBeNull();
    const answered: FirstRunAnswer | null = pastAllow("later", true).firstRun;
    expect(answered).toBe("later");
    expect(offersSetup({ ...open, state: NEW, answered: answered ?? undefined })).toBe(false);
    expect(offersSetup({ ...open, state: GRANTED, answered: answered ?? undefined })).toBe(false);
  });

  it("set up later keeps the setup going: a relaunch opens Keep it on, never the permissions page again", () => {
    expect(whereRoute({ ...computer("this"), allowed: true }, false, APP)).toBe("/where/keep-on");
  });

  it("is never a PC's page: its walk goes from which computer to Keep it on, and Back from there to which computer", () => {
    expect(whereRoute(computer("this"), false, PC)).toBe("/where/keep-on");
    const page = read("./ThisComputer.tsx");
    expect(page).toContain('const BEFORE_KEEP_ON = WHERE_CONTEXT.permissions ? afterAllow(CHROME_HERE) : "/where/which";');
    expect(page).toContain("onBack={() => back(BEFORE_KEEP_ON)}");
  });

  it("offers Set up later beside a Continue that waits for both permissions, and keeps the answer on this Mac", () => {
    const page = read("./ThisComputer.tsx");
    expect(page).toContain('onPress={() => goPastAllow("later")}');
    expect(page).toContain('onPress={() => goPastAllow("allowed", "push", linked)}');
    // a window with no hands had nothing to allow: it answers nothing for Computer use
    expect(page).toContain('goPastAllow(null, "replace")');
    const go = read("./go.ts");
    expect(go).toContain("if (past.firstRun !== null) answerFirstRun(past.firstRun);");
    expect(ALLOW.later).toBe("Set up later");
  });
});

describe("Keep it on", () => {
  it("names the computer as its own window does, a Mac or a PC", () => {
    expect(thisComputer("mac")).toBe("this Mac");
    expect(thisComputer("pc")).toBe("this PC");
    expect(KEEP_ON.title(thisComputer("mac"))).toBe("Keep this Mac on and plugged in");
    expect(KEEP_ON.title(thisComputer("pc"))).toBe("Keep this PC on and plugged in");
    expect(KEEP_ON.lede(thisComputer("pc"))).toBe("Your Sylo is only there while this PC is awake and online.");
    const page = read("./ThisComputer.tsx");
    expect(page).toContain("title={KEEP_ON.title(HERE)}");
    expect(page).toContain("const HERE = thisComputer(thisSystem);");
  });

  it("shows a PC none of the Mac's words: no Open at login toggle, whose line is the menu bar's, and no Mac-only place", () => {
    // the Mac's window starts in the menu bar at login; a PC's has no login start and no tray item, so its toggle stays off a PC
    expect(LOGIN.line).toMatch(/menu bar/);
    const page = read("./ThisComputer.tsx");
    expect(page).toContain('const OPENS_AT_LOGIN = thisSystem !== "pc";');
    expect(page).toContain("const canLogin = useLoginItem() && OPENS_AT_LOGIN;");
    expect(page).toContain('{canLogin ? <LoginToggle key="login" note={LOGIN_NOTE} /> : null}');
    const pc = thisComputer("pc");
    const shown = [
      KEEP_ON.title(pc),
      KEEP_ON.lede(pc),
      KEEP_ON.awake.title,
      KEEP_ON.awake.line,
      KEEP_ON.restart.title,
      KEEP_ON.restart.line,
      KEEP_ON.closing,
      KEEP_ON.go,
      MOVING.title,
      MOVING.lede,
      MOVING.failed(pc),
      ...Object.values(MOVING.steps(pc)).flat(),
    ];
    for (const line of shown) expect(line, line).not.toMatch(/\b(Mac|macOS|menu bar|Dock|Finder|System Settings|Touch ID)\b/);
  });

  it("never says quitting stops your Sylo: the background process keeps it running, and only moving it to the cloud stops it", () => {
    expect(KEEP_ON.closing).not.toMatch(/menu bar/i);
    expect(KEEP_ON.closing).toMatch(/quitting keeps your Sylo running/);
    expect(KEEP_ON.closing).toMatch(/move it to the cloud in Settings/);
  });

  it("says what the Mac does once your Sylo lives here: awake on power only, and back at login after a restart", () => {
    expect(KEEP_ON.awake.title).toMatch(/plugged in/);
    expect(KEEP_ON.awake.line).toMatch(/battery/);
    expect(KEEP_ON.restart.line).toBe("Your Sylo wakes when you log in.");
    const page = read("./ThisComputer.tsx");
    expect(page).toContain("KEEP_ON.awake.title");
    expect(page).toContain("KEEP_ON.restart.title");
    expect(page).toContain("KEEP_ON.closing");
  });
});

describe("Moving in", () => {
  it("says nothing of backups, which a computer keeps none of, and names the PC in its steps and its failure", () => {
    expect(read("./ThisComputer.tsx")).not.toMatch(/backup/i);
    expect(MOVING.steps(thisComputer("pc")).space).toEqual(["Making a private space on this PC", "Made a private space on this PC"]);
    expect(MOVING.steps(thisComputer("mac")).space[0]).toBe("Making a private space on this Mac");
    expect(MOVING.failed(thisComputer("pc"))).toBe("Your Sylo couldn't move in on this PC.");
    for (const line of Object.values(MOVING.steps(thisComputer("pc"))).flat()) expect(line, line).not.toMatch(/\bMac\b/);
  });

  it("and every new line is in the copy lint's list", () => {
    const words = allWords();
    for (const line of [
      ALLOW.later,
      KEEP_ON.awake.title,
      KEEP_ON.awake.line,
      KEEP_ON.restart.title,
      KEEP_ON.restart.line,
      KEEP_ON.title("Jack's MacBook Air"),
    ]) {
      expect(words).toContain(line);
    }
  });
});
