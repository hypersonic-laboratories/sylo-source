// The page's bridge to the desktop app's home commands: exactly the ones capabilities/home.json grants, nothing sent outside the desktop
// app's window or from a phone, and the answers read strictly.

import { encodeBase64url } from "@sylo/protocol/base64url";
import ts from "typescript";
import { afterEach, describe, expect, it, vi } from "vitest";
import { filePathOf } from "../../../test-support/file-path.ts";
import { windowHome as phoneHome } from "./home.ts";
import { windowHome } from "./home.web.ts";
import {
  carriesRotationAtHome,
  HOME_COMMANDS,
  type HomeInvoke,
  homeOver,
  readCancelAnswer,
  readHomeSettings,
  readHomeStatus,
  readSwitchAnswer,
  readTakeInAnswer,
  TAKE_IN_REFUSALS,
} from "./home-commands.ts";

// TypeScript's own reader: the app's tests have no Node types. On Windows a file URL's path is /B:/..., read without that slash.
function pathOf(relative: string): string {
  return filePathOf(new URL(relative, import.meta.url));
}

function read(path: string): string {
  const text = ts.sys.readFile(path);
  if (text === undefined) {
    throw new Error(`can't read ${path}`);
  }
  return text;
}

const DESKTOP = pathOf("../../../../desktop/src-tauri/");

afterEach(() => {
  vi.unstubAllGlobals();
});

function host(answers: Partial<Record<string, unknown>>) {
  const sent: { command: string; args: Readonly<Record<string, unknown>> }[] = [];
  const invoke: HomeInvoke = async (command, args) => {
    sent.push({ command, args });
    return answers[command];
  };
  return { invoke, sent };
}

describe("the home's commands", () => {
  it("are the ones capabilities/home.json grants, and the app's own list", () => {
    const capability: unknown = JSON.parse(read(`${DESKTOP}capabilities/home.json`));
    const permissions: unknown = typeof capability === "object" && capability !== null ? Reflect.get(capability, "permissions") : undefined;
    const granted = Array.isArray(permissions)
      ? permissions.map((name) =>
          String(name)
            .replace(/^allow-/, "")
            .replaceAll("-", "_"),
        )
      : [];
    expect(granted).toEqual([...HOME_COMMANDS]);
    const native = read(`${DESKTOP}src/home/commands.rs`);
    const listed = native.split(/pub const COMMANDS: \[&str; \d+\] =\s*\[/)[1]?.split("];")[0] ?? "";
    expect([...listed.matchAll(/"([a-z_]+)"/g)].map((match) => match[1])).toEqual([...HOME_COMMANDS]);
  });

  it("send the switch alone, and nothing with the status", async () => {
    const { invoke, sent } = host({ home_status: { ok: true }, home_updates: { ok: true } });
    const home = homeOver(invoke);
    await home.status();
    expect(await home.setAutoUpdate(false)).toEqual({ ok: true });
    expect(await home.updateNeeded()).toEqual({ ok: false, code: "unavailable" });
    expect(sent).toEqual([
      { command: "home_status", args: {} },
      { command: "home_updates", args: { auto: false } },
      { command: "home_update_needed", args: {} },
    ]);
  });

  it("send the take-in only this device's key set's name and the account's public chain, and nothing with the cancel", async () => {
    const { invoke, sent } = host({ home_take_in: { ok: true }, home_cancel: { ok: true } });
    const home = homeOver(invoke);
    const heads = [Uint8Array.of(1, 2, 3), Uint8Array.of(4)];
    expect(await home.takeIn("TagAbc", heads)).toEqual({ ok: true });
    expect(await home.cancel()).toEqual({ ok: true });
    expect(sent).toEqual([
      { command: "home_take_in", args: { tag: "TagAbc", heads: heads.map(encodeBase64url) } },
      { command: "home_cancel", args: {} },
    ]);
  });

  it("send nothing from a phone, or from a browser tab", async () => {
    let called = 0;
    vi.stubGlobal("__TAURI_INTERNALS__", { invoke: () => called++ });
    expect(await phoneHome(true).status()).toEqual({ ok: false });
    expect(await windowHome(false).status()).toEqual({ ok: false });
    expect(await windowHome(false).setAutoUpdate(true)).toEqual({ ok: false, code: "unsupported" });
    expect(await windowHome(false).updateNeeded()).toEqual({ ok: false, code: "unsupported" });
    expect(await windowHome(false).takeIn("TagAbc", [Uint8Array.of(1)])).toEqual({ ok: false, code: "unsupported" });
    expect(await phoneHome(true).cancel()).toEqual({ ok: false, code: "unsupported" });
    expect(called).toBe(0);
  });

  it("go to Tauri's own invoke in the desktop window", async () => {
    const calls: unknown[] = [];
    vi.stubGlobal("__TAURI_INTERNALS__", {
      invoke: (command: string, args: unknown) => {
        calls.push([command, args]);
        return Promise.resolve({ ok: true, state: "none", runtime: {}, update: { auto: true } });
      },
    });
    expect(await windowHome(true).status()).toEqual({ ok: true, update: { auto: true } });
    expect(calls).toEqual([["home_status", {}]]);
  });
});

describe("home_status's update member", () => {
  it("is the switch on a computer that hosts, a Mac or a PC", () => {
    const pc = { ok: true, state: "home", done: ["space", "keys", "moving", "checking"], runtime: {}, update: { auto: true } };
    expect(readHomeStatus(pc)).toEqual({ ok: true, where: { place: "home", done: ["space", "keys", "moving", "checking"] }, update: { auto: true } });
    expect(readHomeStatus({ ok: true, update: { auto: false } })).toEqual({ ok: true, update: { auto: false } });
    // a switch that doesn't read is no switch
    expect(readHomeStatus({ ...pc, update: { auto: "yes" } })).toEqual({ ok: true, where: { place: "home", done: ["space", "keys", "moving", "checking"] } });
  });

  it("is refused by a Mac that hosts nothing", async () => {
    expect(await homeOver(host({ home_updates: { ok: false, code: "not_home" } }).invoke).setAutoUpdate(true)).toEqual({ ok: false, code: "not_home" });
  });
});

describe("home_status's answer", () => {
  it("reads past the backups an earlier Mac build said, as a computer keeps none", () => {
    expect(readHomeStatus({ ok: true, state: "none", runtime: {} })).toEqual({ ok: true });
    expect(readHomeStatus({ ok: true, backup: { on: true, state: "full", last_at: 7 }, update: { auto: true } })).toEqual({ ok: true, update: { auto: true } });
    expect(readHomeStatus({ ok: true, backup: { on: "yes", state: "paused" } })).toEqual({ ok: true });
  });

  it("says what the running agent carries, and only the words this build knows", () => {
    const carrying = readHomeStatus({ ok: true, state: "none", runtime: {}, carries: ["rotation_at_home", "anything_else"] });
    expect(carrying).toEqual({ ok: true, carries: ["rotation_at_home"] });
    expect(carriesRotationAtHome(carrying)).toBe(true);
    // an agent from before it, a member that isn't a list, or no answer: nothing is carried
    for (const answer of [{ ok: true }, { ok: true, carries: "rotation_at_home" }, { ok: true, carries: [7] }, { ok: false, code: "unavailable" }]) {
      expect(carriesRotationAtHome(readHomeStatus(answer))).toBe(false);
    }
  });

  it("is no answer when it doesn't read", () => {
    expect(readHomeStatus({ ok: false, code: "unsupported" })).toEqual({ ok: false });
    expect(readHomeStatus(undefined)).toEqual({ ok: false });
  });
});

describe("home_status's take-in members", () => {
  it("say where the take-in stands, its step and those done", () => {
    expect(readHomeStatus({ ok: true, state: "moving", step: "moving", done: ["space", "keys"], runtime: {} })).toEqual({
      ok: true,
      where: { place: "moving", step: "moving", done: ["space", "keys"] },
    });
    expect(readHomeStatus({ ok: true, state: "failed", step: "keys", done: ["space"], code: "declined" })).toEqual({
      ok: true,
      where: { place: "failed", step: "keys", done: ["space"], code: "declined" },
    });
    expect(readHomeStatus({ ok: true, state: "home", done: ["space", "keys", "moving", "checking"] })).toEqual({
      ok: true,
      where: { place: "home", done: ["space", "keys", "moving", "checking"] },
    });
  });

  it("are left out when they don't read", () => {
    expect(readHomeStatus({ ok: true, state: "elsewhere", done: [] })).toEqual({ ok: true });
    expect(readHomeStatus({ ok: true, state: "moving", step: "flying", done: [] })).toEqual({ ok: true });
    expect(readHomeStatus({ ok: true, state: "moving", done: ["space", "warp"] })).toEqual({ ok: true });
    expect(readHomeStatus({ ok: true, state: "failed", done: [], code: "Not A Code" })).toEqual({ ok: true, where: { place: "failed", done: [] } });
  });
});

describe("home_status's leave member", () => {
  it("says where a move back to the cloud stands on this computer: its step, the cloud's word told, when it began and why it stopped", () => {
    expect(readHomeStatus({ ok: true, state: "home", done: [], leave: { step: "commit", back: false, since: 1_800_000_000_000 } })).toEqual({
      ok: true,
      where: { place: "home", done: [] },
      leave: { step: "commit", back: false, since: 1_800_000_000_000 },
    });
    expect(readHomeStatus({ ok: true, leave: { step: "left", back: true } })).toEqual({ ok: true, leave: { step: "left", back: true } });
    expect(readHomeStatus({ ok: true, leave: { step: "keys", back: false, code: "too_big" } })).toEqual({
      ok: true,
      leave: { step: "keys", back: false, code: "too_big" },
    });
  });

  it("is left out when it doesn't read, and the rest of the answer stands", () => {
    for (const leave of [null, "left", { step: "flying", back: false }, { step: "left" }, { step: "left", back: "yes" }]) {
      expect(readHomeStatus({ ok: true, state: "home", done: [], leave }), JSON.stringify(leave)).toEqual({ ok: true, where: { place: "home", done: [] } });
    }
    expect(readHomeStatus({ ok: true, leave: { step: "left", back: false, since: -1, code: "Not A Code" } })).toEqual({
      ok: true,
      leave: { step: "left", back: false },
    });
  });

  it("says what the move's package sent while it packages, counts alone, and nothing of it at any other step", () => {
    const writing = { parts: 3, files: 0, sent: 7_000_000 };
    const uploading = { parts: 3, files: 12, sent: 9_000_000, of: 40, size: 90_000_000 };
    expect(readHomeStatus({ ok: true, leave: { step: "package", back: false, upload: writing } })).toEqual({
      ok: true,
      leave: { step: "package", back: false, upload: writing },
    });
    expect(readHomeStatus({ ok: true, leave: { step: "package", back: false, upload: uploading } })).toEqual({
      ok: true,
      leave: { step: "package", back: false, upload: uploading },
    });
    expect(readHomeStatus({ ok: true, leave: { step: "commit", back: false, upload: uploading } })).toEqual({
      ok: true,
      leave: { step: "commit", back: false },
    });
    // An upload member that doesn't read is left out, and the leave stands.
    for (const upload of [
      { ...writing, of: 40 },
      { ...uploading, files: 41 },
      { ...uploading, sent: 90_000_001 },
      { ...writing, parts: -1 },
      { ...writing, sent: "7 MB" },
    ]) {
      expect(readHomeStatus({ ok: true, leave: { step: "package", back: false, upload } }), JSON.stringify(upload)).toEqual({
        ok: true,
        leave: { step: "package", back: false },
      });
    }
  });

  it("says a leave record there can't be read, so the page tells the person this computer keeps its copy", () => {
    expect(readHomeStatus({ ok: true, state: "home", done: [], leave: { unreadable: true } })).toEqual({
      ok: true,
      where: { place: "home", done: [] },
      leaveUnreadable: true,
    });
    expect(readHomeStatus({ ok: true, leave: { unreadable: true, step: "left" } })).toEqual({ ok: true });
    expect(readHomeStatus({ ok: true, leave: { unreadable: "yes" } })).toEqual({ ok: true });
  });
});

describe("home_take_in's answer", () => {
  it("is home, a head to post, or the Mac's reason, and failed for anything else", () => {
    expect(readTakeInAnswer({ ok: true })).toEqual({ ok: true });
    expect(readTakeInAnswer({ ok: false, code: "commit", head: "AQID" })).toEqual({ ok: false, code: "commit", head: Uint8Array.of(1, 2, 3) });
    for (const code of TAKE_IN_REFUSALS) {
      expect(readTakeInAnswer({ ok: false, code })).toEqual({ ok: false, code });
    }
    expect(readTakeInAnswer({ ok: false, code: "commit" })).toEqual({ ok: false, code: "failed" });
    expect(readTakeInAnswer({ ok: false, code: "commit", head: "" })).toEqual({ ok: false, code: "failed" });
    expect(readTakeInAnswer({ ok: false, code: "commit", head: "not base64url!" })).toEqual({ ok: false, code: "failed" });
    expect(readTakeInAnswer({ ok: false, code: "moved" })).toEqual({ ok: false, code: "failed" });
    expect(readTakeInAnswer("yes")).toEqual({ ok: false, code: "failed" });
  });

  it("and home_cancel's is done, too late, or why not", () => {
    expect(readCancelAnswer({ ok: true })).toEqual({ ok: true });
    // The move the page ends at the cloud, which a cancel during it hands back (client protocol, rule 959).
    const move = "A".repeat(43);
    expect(readCancelAnswer({ ok: true, abort: move })).toEqual({ ok: true, abort: move });
    expect(readCancelAnswer({ ok: true, abort: "not an id" })).toEqual({ ok: true });
    expect(readCancelAnswer({ ok: false, code: "committed" })).toEqual({ ok: false, code: "committed" });
    expect(readCancelAnswer({ ok: false, code: "gone" })).toEqual({ ok: false, code: "unavailable" });
  });
});

describe("a switch's answer", () => {
  it("is done, or the host's reason, and unavailable for anything else", async () => {
    expect(readSwitchAnswer({ ok: true })).toEqual({ ok: true });
    for (const code of ["declined", "throttled", "busy", "refused", "not_home", "unavailable", "unsupported"]) {
      expect(readSwitchAnswer({ ok: false, code })).toEqual({ ok: false, code });
    }
    expect(readSwitchAnswer({ ok: false, code: "full" })).toEqual({ ok: false, code: "unavailable" });
    expect(readSwitchAnswer(null)).toEqual({ ok: false, code: "unavailable" });
    const failing = homeOver(() => Promise.reject(new Error("gone")));
    expect(await failing.setAutoUpdate(false)).toEqual({ ok: false, code: "unavailable" });
    expect(await failing.status()).toEqual({ ok: false });
  });
});

describe("home_settings's answer", () => {
  it("is where your Sylo is stored and the awake switch, read strictly", () => {
    expect(
      readHomeSettings({ ok: true, storedOn: { volume: "Macintosh HD", folder: "~/Application Support/Sylo" }, keepAwake: true, canKeepAwake: true }),
    ).toEqual({
      ok: true,
      storedOn: { volume: "Macintosh HD", folder: "~/Application Support/Sylo" },
      keepAwake: true,
      canKeepAwake: true,
    });
    // no volume told: the row says nothing of it, the rest still reads
    expect(readHomeSettings({ ok: true, keepAwake: false, canKeepAwake: false })).toEqual({ ok: true, keepAwake: false, canKeepAwake: false });
    expect(readHomeSettings({ ok: true, storedOn: { volume: "", folder: "~" }, keepAwake: true, canKeepAwake: true })).toEqual({
      ok: true,
      keepAwake: true,
      canKeepAwake: true,
    });
    expect(readHomeSettings({ ok: true, storedOn: { volume: "A\u0000B", folder: "~" }, keepAwake: true, canKeepAwake: true })).toEqual({
      ok: true,
      keepAwake: true,
      canKeepAwake: true,
    });
    expect(readHomeSettings({ ok: true, storedOn: { volume: "Macintosh HD" }, keepAwake: true, canKeepAwake: true })).toEqual({
      ok: true,
      keepAwake: true,
      canKeepAwake: true,
    });
  });

  it("takes a PC's folder as Windows writes it, and keeps the volume strict and control characters out", () => {
    // as Windows' stored_on writes the home under the person's own folder, with Windows' separator
    const folder = ["~", "AppData", "Local", "Sylo", "home"].join("\\");
    const pc = { ok: true, storedOn: { volume: "C:", folder }, keepAwake: true, canKeepAwake: true };
    expect(readHomeSettings(pc)).toEqual({
      ok: true,
      storedOn: { volume: "C:", folder },
      keepAwake: true,
      canKeepAwake: true,
    });
    expect(readHomeSettings({ ...pc, storedOn: { volume: "C:", folder: "D:\\Sylo\\home" } })).toMatchObject({ storedOn: { volume: "C:" } });
    for (const storedOn of [
      { volume: "\\\\server\\share", folder: "~\\Sylo" },
      { volume: "C:", folder: "~\\Sylo\nhome" },
      { volume: "C:", folder: "~\\Sylo\u0000" },
    ]) {
      expect(readHomeSettings({ ...pc, storedOn }), JSON.stringify(storedOn)).toEqual({ ok: true, keepAwake: true, canKeepAwake: true });
    }
  });

  it("is a reason when it isn't a Mac that hosts, and unavailable for anything else", () => {
    expect(readHomeSettings({ ok: false, code: "not_home" })).toEqual({ ok: false, code: "not_home" });
    expect(readHomeSettings({ ok: false, code: "weird" })).toEqual({ ok: false, code: "unavailable" });
    expect(readHomeSettings({ ok: true, keepAwake: "yes", canKeepAwake: true })).toEqual({ ok: false, code: "unavailable" });
    expect(readHomeSettings({ ok: true, keepAwake: true })).toEqual({ ok: false, code: "unavailable" });
    expect(readHomeSettings(undefined)).toEqual({ ok: false, code: "unavailable" });
  });

  it("and the awake switch send the switch alone, and nothing from a phone or a browser tab", async () => {
    const { invoke, sent } = host({ home_settings: { ok: true, keepAwake: true, canKeepAwake: true }, home_keep_awake: { ok: true } });
    const home = homeOver(invoke);
    expect(await home.settings()).toEqual({ ok: true, keepAwake: true, canKeepAwake: true });
    expect(await home.setKeepAwake(false)).toEqual({ ok: true });
    expect(sent).toEqual([
      { command: "home_settings", args: {} },
      { command: "home_keep_awake", args: { on: false } },
    ]);
    const none = homeOver(undefined);
    expect(await none.settings()).toEqual({ ok: false, code: "unavailable" });
    expect(await none.setKeepAwake(true)).toEqual({ ok: false, code: "unsupported" });
    expect(await homeOver(() => Promise.reject(new Error("gone"))).settings()).toEqual({ ok: false, code: "unavailable" });
  });
});
