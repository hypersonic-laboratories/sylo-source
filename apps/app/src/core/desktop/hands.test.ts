// The page's bridge to the desktop app's own commands: it sends the twenty its window is granted and no other, sends nothing at all outside the desktop
// app's window, reads the host's status strictly, and hands the host a token of its own accord only while the host says it is linked.

import ts from "typescript";
import { afterEach, describe, expect, it, vi } from "vitest";
import { filePathOf } from "../../../test-support/file-path.ts";
import { windowHands as phoneHands } from "./hands.ts";
import { windowHands } from "./hands.web.ts";
import { HANDS_COMMANDS, type Hands, type HandsState, handsOver, type Invoke, MAX_TOKEN, readState } from "./hands-commands.ts";
import {
  MINT_WITHIN_MS,
  RENEW_RETRY_FIRST_MS,
  RENEW_RETRY_LAST_MS,
  renewWait,
  startHandsLink,
  TOKEN_AGAIN_MS,
  TOKEN_EVERY_MS,
  tokenDue,
} from "./hands-link.web.ts";
import { DEVICE_COMMANDS } from "./native-door.ts";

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

const SRC = pathOf("../../");
const DESKTOP = pathOf("../../../../desktop/src-tauri/");

interface Sent {
  readonly command: string;
  readonly args: Readonly<Record<string, unknown>>;
}

/** A host that records what it was sent and answers each command with what the test says, or that the command was done. */
function host(answers: Readonly<Record<string, unknown>> = {}): { readonly invoke: Invoke; readonly sent: Sent[] } {
  const sent: Sent[] = [];
  const invoke: Invoke = (command, args) => {
    sent.push({ command, args });
    return Promise.resolve(answers[command] ?? { supported: true, ok: true });
  };
  return { invoke, sent };
}

const RELINK_DEVICE = { tag: "a-tag", head: new Uint8Array([1, 1, 1]), heads: [new Uint8Array([1, 1, 1]), new Uint8Array([2, 2, 2])] };

/** Every command the page has, once. */
async function everything(hands: Hands): Promise<unknown[]> {
  return [
    await hands.state(),
    await hands.wait(3, 25_000),
    await hands.activity(50, 9),
    await hands.requestPermission({ kind: "accessibility" }),
    await hands.requestPermission({ kind: "calendars" }),
    await hands.requestPermission({ kind: "apps" }),
    await hands.openSettings("screenRecording"),
    await hands.setPolicy([{ kind: "setFolder", folder: "~/Sylo", class: "change", verdict: "ask" }]),
    await hands.pause(true),
    await hands.choose("folder"),
    await hands.choose("vault"),
    await hands.token("an-edge-token"),
    await hands.unlink(),
    await hands.loginItem(),
    await hands.setLoginItem(true),
    await hands.relaunch(),
    await hands.tint("#23211e"),
    await hands.setKeepAwake(true),
    await hands.update(),
    await hands.installUpdate(),
    await hands.checkUpdate(),
    await hands.openUpdateDownload(),
    await hands.takeJoin(),
    await hands.resetPermission("accessibility"),
    await hands.setRemote(true),
    await hands.relink("an-edge-token", RELINK_DEVICE, { replaces: "old-host" }),
    await hands.place("AAAAAAAAAAAAAAAAAAAAAA", "Bison"),
    await hands.notify({ kind: "message", title: "Hedgie", body: "Your table is booked.", chat: "main" }),
    await hands.previews(),
    await hands.setPreviews(false),
    await hands.takeDiagnostics(),
    await hands.setSlackCode(true),
    await hands.session("A".repeat(43)),
    await hands.session("too short"),
    await hands.forgetSession(),
  ];
}

const STATE = {
  supported: true,
  version: 4,
  paused: false,
  reset: false,
  linked: false,
  connection: "off",
  wantsToken: false,
  session: "held",
  acting: null,
  asking: false,
  confirming: false,
  permissions: { accessibility: "granted", screenRecording: "notGranted", fullDiskAccess: "unknown", calendars: "notAsked", contacts: "denied" },
  folders: [{ folder: "~/Sylo", sylo: true, see: "allow", change: "allow", delete: "ask" }],
  keepAwake: true,
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("the page's commands", () => {
  it("are the twenty-eight the window's two capabilities grant, and the app's own list", () => {
    const granted = (file: string): string[] => {
      const capability: unknown = JSON.parse(read(`${DESKTOP}capabilities/${file}`));
      const permissions: unknown = typeof capability === "object" && capability !== null ? Reflect.get(capability, "permissions") : undefined;
      return Array.isArray(permissions)
        ? permissions.map((name) =>
            String(name)
              .replace(/^allow-/, "")
              .replaceAll("-", "_"),
          )
        : [];
    };
    // device.json also grants the keys' and the crypto core's commands, which native-door.ts sends (DEVICE_COMMANDS there), never this bridge.
    const device = granted("device.json").filter((command) => !(DEVICE_COMMANDS as readonly string[]).includes(command));
    expect(device).toEqual([
      "update_state",
      "update_install",
      "update_check",
      "update_open_download",
      "notify_show",
      "notify_previews_get",
      "notify_previews_set",
      "diagnostics_take",
    ]);
    expect(granted("device.json").filter((command) => (DEVICE_COMMANDS as readonly string[]).includes(command))).toEqual([...DEVICE_COMMANDS]);
    expect([...granted("hands.json"), ...device].sort()).toEqual([...HANDS_COMMANDS].sort());
    const native = read(`${DESKTOP}src/hands/commands.rs`);
    const listed = native.split("pub const COMMANDS: [&str; 31] = [")[1]?.split("];")[0] ?? "";
    expect([...listed.matchAll(/"([a-z_]+)"/g)].map((match) => match[1])).toEqual([...HANDS_COMMANDS]);
  });

  it("send no command outside the twenty-eight, each with the arguments the app takes", async () => {
    const { invoke, sent } = host();
    await everything(handsOver(invoke));
    expect([...new Set(sent.map((one) => one.command))]).toEqual([...HANDS_COMMANDS]);
    expect(sent).toEqual([
      { command: "hands_state", args: {} },
      { command: "hands_wait", args: { after: 3, timeoutMs: 25_000 } },
      { command: "hands_activity", args: { limit: 50, before: 9 } },
      { command: "hands_request_permission", args: { kind: "accessibility" } },
      { command: "hands_request_permission", args: { kind: "calendars" } },
      { command: "hands_request_permission", args: { kind: "apps" } },
      { command: "hands_open_settings", args: { pane: "screenRecording" } },
      { command: "hands_set_policy", args: { changes: [{ kind: "setFolder", folder: "~/Sylo", class: "change", verdict: "ask" }] } },
      { command: "hands_pause", args: { paused: true } },
      { command: "hands_choose", args: { kind: "folder" } },
      { command: "hands_choose", args: { kind: "vault" } },
      { command: "hands_token", args: { token: "an-edge-token" } },
      { command: "hands_unlink", args: {} },
      { command: "login_item_get", args: {} },
      { command: "login_item_set", args: { enabled: true } },
      { command: "app_relaunch", args: {} },
      { command: "window_tint", args: { color: "#23211e" } },
      { command: "hands_set_keep_awake", args: { enabled: true } },
      { command: "update_state", args: {} },
      { command: "update_install", args: {} },
      { command: "update_check", args: {} },
      { command: "update_open_download", args: {} },
      { command: "hands_take_join", args: {} },
      { command: "hands_reset_permission", args: { pane: "accessibility" } },
      { command: "hands_set_remote", args: { on: true } },
      {
        command: "hands_relink",
        args: { token: "an-edge-token", device: { tag: "a-tag", head: "AQEB", heads: ["AQEB", "AgIC"] }, replaces: "old-host" },
      },
      { command: "hands_place", args: { device: "AAAAAAAAAAAAAAAAAAAAAA", name: "Bison" } },
      { command: "notify_show", args: { kind: "message", title: "Hedgie", body: "Your table is booked.", chat: "main" } },
      { command: "notify_previews_get", args: {} },
      { command: "notify_previews_set", args: { previews: false } },
      { command: "diagnostics_take", args: {} },
      { command: "hands_set_slack_code", args: { on: true } },
      { command: "hands_session", args: { session: "A".repeat(43) } },
      { command: "hands_session_forget", args: {} },
    ]);
  });

  it("show a notification, and read and set the setting its words follow", async () => {
    const shown = handsOver(
      host({
        notify_show: { supported: true, ok: true, shown: true },
        notify_previews_get: { supported: true, ok: true, previews: false },
        notify_previews_set: { supported: true, ok: true, previews: true },
      }).invoke,
    );
    const notice = { kind: "card", title: "Hedgie", body: "Asks to send a message", chat: "side_7f3a" } as const;
    expect(await shown.notify(notice)).toEqual({ ok: true, shown: true });
    expect(await shown.previews()).toBe(false);
    expect(await shown.setPreviews(true)).toEqual({ ok: true, previews: true });
    // looked at: nothing shows, and that's no failure
    const looked = handsOver(host({ notify_show: { supported: true, ok: true, shown: false } }).invoke);
    expect(await looked.notify(notice)).toEqual({ ok: true, shown: false });
    const refused = handsOver(
      host({ notify_show: { supported: true, ok: false, code: "throttled" }, notify_previews_set: { supported: true, ok: false, code: "not_saved" } }).invoke,
    );
    expect(await refused.notify(notice)).toEqual({ ok: false, code: "throttled" });
    expect(await refused.setPreviews(false)).toEqual({ ok: false, code: "not_saved" });
    expect(await handsOver(host({ notify_previews_get: { supported: true, ok: true, previews: "yes" } }).invoke).previews()).toBeUndefined();
    // nowhere to show one: a phone, a browser tab
    expect(await handsOver(undefined).notify(notice)).toEqual({ ok: false, code: "unsupported" });
    expect(await phoneHands(true).previews()).toBeUndefined();
  });

  it("take the native side's report once, read strictly", async () => {
    const panic = { file: "src/hands/exec.rs", line: 412, category: "hands", version: "1.4.0", at: 1, count: 1 };
    const taken = handsOver(host({ diagnostics_take: { supported: true, ok: true, panic, uncleanExit: true, system: "windows", version: "1.4.0" } }).invoke);
    expect(await taken.takeDiagnostics()).toEqual({
      panic: { file: "src/hands/exec.rs", line: 412, category: "hands", version: "1.4.0" },
      uncleanExit: true,
      system: "windows",
      version: "1.4.0",
    });
    const nothing = handsOver(
      host({ diagnostics_take: { supported: true, ok: true, panic: null, uncleanExit: false, system: "macos", version: "1.4.0" } }).invoke,
    );
    expect(await nothing.takeDiagnostics()).toEqual({ panic: undefined, uncleanExit: false, system: "macos", version: "1.4.0" });
    // a record whose words aren't the record's own shape is no record
    const odd = handsOver(
      host({
        diagnostics_take: { supported: true, ok: true, panic: { ...panic, category: "Ana's card 4111" }, uncleanExit: false, system: "linux", version: "1" },
      }).invoke,
    );
    expect((await odd.takeDiagnostics())?.panic).toBeUndefined();
    const spaced = handsOver(
      host({ diagnostics_take: { supported: true, ok: true, panic: { ...panic, file: "/Users/ana pérez/x.rs" }, system: "linux", version: "1" } }).invoke,
    );
    expect((await spaced.takeDiagnostics())?.panic).toBeUndefined();
    expect(await handsOver(host({ diagnostics_take: { supported: true, ok: true, system: "beos" } }).invoke).takeDiagnostics()).toBeUndefined();
    expect(await handsOver(undefined).takeDiagnostics()).toBeUndefined();
  });

  it("take the code the extension handed the Mac once, or none, and say why when the host won't", async () => {
    const code = handsOver(host({ hands_take_join: { supported: true, ok: true, code: "K7MPQ9WX4J" } }).invoke);
    expect(await code.takeJoin()).toEqual({ ok: true, code: "K7MPQ9WX4J" });
    // with this Mac's own name beside it, when the host read one
    const named = handsOver(host({ hands_take_join: { supported: true, ok: true, code: "K7MPQ9WX4J", computer: "Bison" } }).invoke);
    expect(await named.takeJoin()).toEqual({ ok: true, code: "K7MPQ9WX4J", computer: "Bison" });
    const none = handsOver(host({ hands_take_join: { supported: true, ok: true } }).invoke);
    expect(await none.takeJoin()).toEqual({ ok: true, code: undefined });
    // a code that is not text is no code
    const odd = handsOver(host({ hands_take_join: { supported: true, ok: true, code: 7 } }).invoke);
    expect(await odd.takeJoin()).toEqual({ ok: true, code: undefined });
    const closed = handsOver(host({ hands_take_join: { supported: true, ok: false, code: "unavailable" } }).invoke);
    expect(await closed.takeJoin()).toEqual({ ok: false, code: "unavailable" });
    // a window with no hands never has a join
    expect(await handsOver(undefined).takeJoin()).toEqual({ ok: false, code: "unsupported" });
    expect(await phoneHands(true).takeJoin()).toEqual({ ok: false, code: "unsupported" });
  });

  it("read whether the app opens at login, and what turning it on or off came to", async () => {
    const on = handsOver(
      host({ login_item_get: { supported: true, ok: true, enabled: true }, login_item_set: { supported: true, ok: true, enabled: false } }).invoke,
    );
    expect(await on.loginItem()).toBe(true);
    expect(await on.setLoginItem(false)).toEqual({ ok: true, enabled: false });
    const outside = handsOver(
      host({
        login_item_get: { supported: true, ok: false, code: "unavailable" },
        login_item_set: { supported: true, ok: false, code: "declined" },
        app_relaunch: { supported: true, ok: false, code: "unavailable" },
      }).invoke,
    );
    expect(await outside.loginItem()).toBeUndefined();
    expect(await outside.setLoginItem(true)).toEqual({ ok: false, code: "declined" });
    expect(await outside.relaunch()).toEqual({ ok: false, code: "unavailable" });
    expect(await handsOver(host({ login_item_get: { supported: true, ok: true, enabled: "yes" } }).invoke).loginItem()).toBeUndefined();
    expect(await handsOver(undefined).relaunch()).toEqual({ ok: false, code: "unsupported" });
  });

  it("read where the app's update stands, and what installing it came to", async () => {
    const ready = handsOver(host({ update_state: { supported: true, ok: true, state: "ready", version: "1.4.0" } }).invoke);
    expect(await ready.update()).toEqual({ state: "ready", version: "1.4.0" });
    const downloading = handsOver(host({ update_state: { supported: true, ok: true, state: "downloading", version: "1.4.0", percent: 42 } }).invoke);
    expect(await downloading.update()).toEqual({ state: "downloading", version: "1.4.0", percent: 42 });
    const unsized = handsOver(host({ update_state: { supported: true, ok: true, state: "downloading", version: "1.4.0", percent: null } }).invoke);
    expect(await unsized.update()).toEqual({ state: "downloading", version: "1.4.0", percent: undefined });
    const over = handsOver(host({ update_state: { supported: true, ok: true, state: "downloading", version: "1.4.0", percent: 101 } }).invoke);
    expect(await over.update()).toEqual({ state: "downloading", version: "1.4.0", percent: undefined });
    const stuck = handsOver(host({ update_state: { supported: true, ok: true, state: "ready", version: "1.4.0", problem: "permission" } }).invoke);
    expect(await stuck.update()).toEqual({ state: "ready", version: "1.4.0", problem: "permission" });
    const strange = handsOver(host({ update_state: { supported: true, ok: true, state: "ready", version: "1.4.0", problem: "other kind" } }).invoke);
    expect(await strange.update()).toEqual({ state: "ready", version: "1.4.0" });
    const waiting = handsOver(host({ update_state: { supported: true, ok: true, state: "waiting", version: "1.4.0" } }).invoke);
    expect(await waiting.update()).toEqual({ state: "waiting", version: "1.4.0" });
    const finishing = handsOver(host({ update_state: { supported: true, ok: true, state: "waiting", version: "1.4.0", on: "sylo" } }).invoke);
    expect(await finishing.update()).toEqual({ state: "waiting", version: "1.4.0", on: "sylo" });
    const restarting = handsOver(host({ update_state: { supported: true, ok: true, state: "restarting", version: "1.4.0" } }).invoke);
    expect(await restarting.update()).toEqual({ state: "restarting", version: "1.4.0" });
    const unnamed = handsOver(host({ update_state: { supported: true, ok: true, state: "restarting", version: null } }).invoke);
    expect(await unnamed.update(), "a press whose check for a build is still running").toEqual({ state: "restarting", version: undefined });
    expect(await handsOver(host({ update_state: { supported: true, ok: true, state: "move" } }).invoke).update()).toEqual({ state: "move" });
    const failed = handsOver(host({ update_state: { supported: true, ok: true, state: "failed", code: "signature", version: "1.4.0" } }).invoke);
    expect(await failed.update()).toEqual({ state: "failed", code: "signature", version: "1.4.0" });
    const placeless = handsOver(host({ update_state: { supported: true, ok: true, state: "failed", code: "not_writable", version: null } }).invoke);
    expect(await placeless.update()).toEqual({ state: "failed", code: "not_writable", version: undefined });
    expect(await handsOver(host({ update_state: { supported: true, ok: true, state: "failed", code: "other" } }).invoke).update()).toBeUndefined();
    expect(await handsOver(host({ update_state: { supported: true, ok: true, state: "current" } }).invoke).update()).toEqual({ state: "current" });
    const available = handsOver(host({ update_state: { supported: true, ok: true, state: "available", version: "1.4.0" } }).invoke);
    expect(await available.update()).toEqual({ state: "available", version: "1.4.0" });
    // no feed in this build, a state this page doesn't know, a newer build with no version: nothing to show
    expect(await handsOver(host({ update_state: { supported: true, ok: false, code: "unavailable" } }).invoke).update()).toBeUndefined();
    expect(await handsOver(host({ update_state: { supported: true, ok: true, state: "installing" } }).invoke).update()).toBeUndefined();
    expect(await handsOver(host({ update_state: { supported: true, ok: true, state: "ready" } }).invoke).update()).toBeUndefined();
    expect(await handsOver(undefined).update()).toBeUndefined();
    const refused = handsOver(host({ update_install: { supported: true, ok: false, code: "unavailable" } }).invoke);
    expect(await refused.installUpdate()).toEqual({ ok: false, code: "unavailable" });
    expect(await handsOver(host({ update_install: { supported: true, ok: true, waiting: true } }).invoke).installUpdate()).toEqual({ ok: true, waiting: true });
    expect(await handsOver(host({ update_install: { supported: true, ok: true } }).invoke).installUpdate()).toEqual({ ok: true, waiting: false });
    expect(await handsOver(undefined).installUpdate()).toEqual({ ok: false, code: "unsupported" });
    expect(await handsOver(host({ update_open_download: { supported: true, ok: true } }).invoke).openUpdateDownload()).toEqual({ ok: true });
    expect(await handsOver(host({ update_open_download: { supported: true, ok: false, code: "unavailable" } }).invoke).openUpdateDownload()).toEqual({
      ok: false,
      code: "unavailable",
    });
    expect(await handsOver(undefined).openUpdateDownload()).toEqual({ ok: false, code: "unsupported" });
  });

  it("ask the feed now, and read what it found with the state after", async () => {
    const none = handsOver(host({ update_check: { supported: true, ok: true, state: "current", checked: "none" } }).invoke);
    expect(await none.checkUpdate()).toEqual({ checked: "none", status: { state: "current" } });
    const newer = handsOver(
      host({ update_check: { supported: true, ok: true, state: "downloading", version: "1.4.1", percent: null, checked: "newer" } }).invoke,
    );
    expect(await newer.checkUpdate()).toEqual({ checked: "newer", status: { state: "downloading", version: "1.4.1", percent: undefined } });
    const unreached = handsOver(host({ update_check: { supported: true, ok: true, state: "ready", version: "1.4.1", checked: "failed" } }).invoke);
    expect(await unreached.checkUpdate()).toEqual({ checked: "failed", status: { state: "ready", version: "1.4.1" } });
    // no updater in this build, an answer this page doesn't know, no window: nothing to say
    expect(await handsOver(host({ update_check: { supported: true, ok: false, code: "unavailable" } }).invoke).checkUpdate()).toBeUndefined();
    expect(await handsOver(host({ update_check: { supported: true, ok: true, state: "current", checked: "maybe" } }).invoke).checkUpdate()).toBeUndefined();
    expect(await handsOver(undefined).checkUpdate()).toBeUndefined();
  });

  it("read what turning keeping the Mac awake on or off came to", async () => {
    const turned = handsOver(host({ hands_set_keep_awake: { supported: true, ok: true, enabled: true } }).invoke);
    expect(await turned.setKeepAwake(true)).toEqual({ ok: true, enabled: true });
    const declined = handsOver(host({ hands_set_keep_awake: { supported: true, ok: false, code: "declined" } }).invoke);
    expect(await declined.setKeepAwake(true)).toEqual({ ok: false, code: "declined" });
    expect(await handsOver(undefined).setKeepAwake(true)).toEqual({ ok: false, code: "unsupported" });
  });

  it("keep a wait and a read of the log within what the host holds", async () => {
    const { invoke, sent } = host();
    const hands = handsOver(invoke);
    await hands.wait(1, 90_000);
    await hands.activity(5000);
    expect(sent.map((one) => one.args)).toEqual([{ after: 1, timeoutMs: 25_000 }, { limit: 100 }]);
  });

  it("never send a token the host would refuse for its length", async () => {
    const { invoke, sent } = host();
    const hands = handsOver(invoke);
    expect(await hands.token("")).toEqual({ ok: false, code: "invalid" });
    expect(await hands.token("x".repeat(MAX_TOKEN + 1))).toEqual({ ok: false, code: "invalid" });
    expect(sent).toEqual([]);
  });

  it("read what the host answered: done, refused with its code, or not supported", async () => {
    const refusing = handsOver(
      host({ hands_set_policy: { supported: true, ok: false, code: "declined" }, hands_pause: { supported: true, ok: false, code: "new" } }).invoke,
    );
    expect(await refusing.setPolicy([{ kind: "keepSyloFolder" }])).toEqual({ ok: false, code: "declined" });
    expect(await refusing.pause(false)).toEqual({ ok: false, code: "unavailable" });
    const saving = handsOver(
      host({ hands_pause: { supported: true, ok: true, saved: true }, hands_choose: { supported: true, ok: true, saved: true, folder: "~/Documents" } }).invoke,
    );
    expect(await saving.pause(true)).toEqual({ ok: true, saved: true });
    expect(await saving.choose("folder")).toEqual({ ok: true, chosen: "~/Documents" });
    // The vault picker: the folder the host kept, and that it needs Full Disk Access to look inside, or that it is no vault.
    const vault = handsOver(host({ hands_choose: { supported: true, ok: true, saved: true, folder: "~/Documents/Notes", needsFullDiskAccess: true } }).invoke);
    expect(await vault.choose("vault")).toEqual({ ok: true, chosen: "~/Documents/Notes", needsFullDiskAccess: true });
    expect(await saving.choose("vault")).toEqual({ ok: true, chosen: "~/Documents" });
    const noVault = handsOver(host({ hands_choose: { supported: true, ok: false, code: "not_a_vault" } }).invoke);
    expect(await noVault.choose("vault")).toEqual({ ok: false, code: "not_a_vault" });
    // The host's answer for a command it doesn't have yet, and a system without hands: neither is an error.
    const without = handsOver(host({ hands_token: { supported: true, ok: false, code: "unsupported" }, hands_unlink: { supported: false } }).invoke);
    expect(await without.token("an-edge-token")).toEqual({ ok: false, code: "unsupported" });
    expect(await without.unlink()).toEqual({ ok: false, code: "unsupported" });
    const failing = handsOver(() => Promise.reject(new Error("not allowed")));
    expect(await failing.state()).toBeUndefined();
    expect(await failing.pause(true)).toEqual({ ok: false, code: "unsupported" });
  });
});

describe("the host's status", () => {
  it("is read as the host gave it", () => {
    expect(readState(STATE)).toEqual({
      version: 4,
      paused: false,
      reset: false,
      linked: false,
      connection: "off",
      wantsToken: false,
      session: "held",
      acting: undefined,
      asking: false,
      confirming: false,
      permissions: STATE.permissions,
      folders: STATE.folders,
      remote: false,
      slackCode: false,
      keepAwake: true,
      chromeExtension: false,
    });
  });

  it("reads Remote on this Mac as on only when the host plainly says so", () => {
    expect(readState({ ...STATE, remote: true })?.remote).toBe(true);
    expect(readState({ ...STATE, remote: false })?.remote).toBe(false);
    expect(readState({ ...STATE, remote: "yes" })?.remote).toBe(false);
    expect(readState(STATE)?.remote).toBe(false);
  });

  it("reads Slack's Code switch on this Mac as on only when the host plainly says so, and asks the Mac to turn it on or off", async () => {
    expect(readState({ ...STATE, slackCode: true })?.slackCode).toBe(true);
    expect(readState({ ...STATE, slackCode: "yes" })?.slackCode).toBe(false);
    expect(readState(STATE)?.slackCode).toBe(false);
    const { invoke, sent } = host({ hands_set_slack_code: { supported: true, ok: true, saved: true } });
    expect(await handsOver(invoke).setSlackCode(true)).toEqual({ ok: true, saved: true });
    expect(sent).toEqual([{ command: "hands_set_slack_code", args: { on: true } }]);
    expect(await handsOver(undefined).setSlackCode(true)).toEqual({ ok: false, code: "unsupported" });
  });

  it("asks the Mac to turn Remote on or off and reads whether it was kept", async () => {
    const { invoke, sent } = host({ hands_set_remote: { supported: true, ok: true, saved: true } });
    const hands = handsOver(invoke);
    expect(await hands.setRemote(true)).toEqual({ ok: true, saved: true });
    expect(sent).toEqual([{ command: "hands_set_remote", args: { on: true } }]);
    const declined = handsOver(host({ hands_set_remote: { supported: true, ok: false, code: "declined" } }).invoke);
    expect(await declined.setRemote(true)).toEqual({ ok: false, code: "declined" });
    expect(await handsOver(undefined).setRemote(true)).toEqual({ ok: false, code: "unsupported" });
  });

  it("reads which device the Mac's link was made under, strictly: both members or nothing", () => {
    expect(readState({ ...STATE, linked: true, link: { hostId: "h1", made: "other" } })?.link).toEqual({ hostId: "h1", made: "other" });
    expect(readState({ ...STATE, linked: true, link: { hostId: "h1", made: "this" } })?.link).toEqual({ hostId: "h1", made: "this" });
    expect(readState({ ...STATE, linked: true, link: { hostId: "h1", made: "unknown" } })?.link).toEqual({ hostId: "h1", made: "unknown" });
    for (const link of [
      { hostId: "h1" },
      { made: "other" },
      { hostId: "", made: "other" },
      { hostId: "h1", made: "someone" },
      { hostId: 7, made: "other" },
      "other",
      null,
    ]) {
      expect(readState({ ...STATE, linked: true, link })).not.toHaveProperty("link");
    }
    expect(readState(STATE)).not.toHaveProperty("link");
  });

  it("asks the Mac to link again under the device it names, for the host it replaces or the computer it is, and reads what was replaced", async () => {
    const { invoke, sent } = host({ hands_relink: { supported: true, ok: true, replaced: "old-host" } });
    const hands = handsOver(invoke);
    expect(await hands.relink("an-edge-token", RELINK_DEVICE, { replaces: "old-host" })).toEqual({ ok: true, replaced: "old-host" });
    expect(await hands.relink("an-edge-token", RELINK_DEVICE, { machine: "machine-bison" })).toEqual({ ok: true, replaced: "old-host" });
    expect(sent.map((one) => one.args)).toEqual([
      { token: "an-edge-token", device: { tag: "a-tag", head: "AQEB", heads: ["AQEB", "AgIC"] }, replaces: "old-host" },
      { token: "an-edge-token", device: { tag: "a-tag", head: "AQEB", heads: ["AQEB", "AgIC"] }, machine: "machine-bison" },
    ]);
    const unlinked = handsOver(host({ hands_relink: { supported: true, ok: true } }).invoke);
    expect(await unlinked.relink("an-edge-token", RELINK_DEVICE, { machine: "machine-bison" })).toEqual({ ok: true, replaced: undefined });
  });

  it("sends no relink without a token or without the device's heads, and reads the host's refusals", async () => {
    const { invoke, sent } = host();
    const hands = handsOver(invoke);
    expect(await hands.relink("", RELINK_DEVICE, { replaces: "old-host" })).toEqual({ ok: false, code: "invalid" });
    expect(await hands.relink("an-edge-token", { tag: "a-tag", head: new Uint8Array([1]) }, { replaces: "old-host" })).toEqual({ ok: false, code: "invalid" });
    expect(await hands.relink("an-edge-token", { ...RELINK_DEVICE, heads: [] }, { replaces: "old-host" })).toEqual({ ok: false, code: "invalid" });
    expect(sent).toEqual([]);
    const refused = handsOver(host({ hands_relink: { supported: true, ok: false, code: "not_this_mac" } }).invoke);
    expect(await refused.relink("an-edge-token", RELINK_DEVICE, { machine: "machine-bison" })).toEqual({ ok: false, code: "not_this_mac" });
    expect(await handsOver(undefined).relink("an-edge-token", RELINK_DEVICE, { replaces: "old-host" })).toEqual({ ok: false, code: "unsupported" });
  });

  it("carries the computer's id the Mac keeps for the account, and none when it names none", () => {
    expect(readState({ ...STATE, linked: true, machine: "machine-bison" })?.machine).toBe("machine-bison");
    expect(readState({ ...STATE, machine: 7 })).not.toHaveProperty("machine");
    expect(readState(STATE)).not.toHaveProperty("machine");
    // the name System Settings gives the Mac: what the sidebar calls it until the person has named its device
    expect(readState({ ...STATE, computerName: "Jack’s MacBook Pro" })?.computerName).toBe("Jack’s MacBook Pro");
    expect(readState({ ...STATE, computerName: 7 })).not.toHaveProperty("computerName");
    expect(readState({ ...STATE, computerName: "" })).not.toHaveProperty("computerName");
  });

  it("is no status when hands aren't supported, or a setting isn't one the page knows", () => {
    expect(readState({ supported: false })).toBeUndefined();
    expect(readState(undefined)).toBeUndefined();
    expect(readState({ ...STATE, version: "4" })).toBeUndefined();
    // a host from before this build still lists apps: they are not read, and the page offers none
    expect(readState({ ...STATE, apps: [{ app: "com.apple.Notes" }], suggested: [] })).not.toHaveProperty("apps");
    expect(readState({ ...STATE, folders: [{ folder: "~/Sylo", sylo: true, see: "allow", change: "allow" }] })).toBeUndefined();
    // A folder the host can't look inside (macOS guards it, no Full Disk Access) is a vault of unknown, not a folder that holds none.
    const folders = [
      { folder: "~/Documents/Locked", sylo: false, see: "allow", change: "allow", delete: "ask", vault: null },
      { folder: "~/Notes", sylo: false, see: "allow", change: "allow", delete: "ask", vault: true },
      { folder: "~/Plain", sylo: false, see: "allow", change: "ask", delete: "ask", vault: false },
    ];
    expect(readState({ ...STATE, folders })?.folders.map((one) => one.vault)).toEqual([null, true, undefined]);
    expect(readState({ ...STATE, permissions: { ...STATE.permissions, accessibility: "yes" } })).toBeUndefined();
  });

  it("reads what isn't plainly said the careful way", () => {
    const { paused: _paused, linked: _linked, ...rest } = STATE;
    const state = readState(rest);
    expect(state?.paused).toBe(true);
    expect(state?.linked).toBe(false);
    expect(readState({ ...STATE, keepAwake: "yes" })?.keepAwake).toBe(false);
    // the extension's folder is a short text or nothing
    expect(readState({ ...STATE, extensionFolder: "~/Library/Application Support/im.sylo.desktop/chrome-extension" })?.extensionFolder).toBe(
      "~/Library/Application Support/im.sylo.desktop/chrome-extension",
    );
    expect(readState({ ...STATE, extensionFolder: null })?.extensionFolder).toBeUndefined();
    expect(readState({ ...STATE, extensionFolder: "" })?.extensionFolder).toBeUndefined();
    expect(readState({ ...STATE, extensionFolder: 7 })?.extensionFolder).toBeUndefined();
  });

  it("reads whether the extension is in this Mac's Chrome as a plain yes, and anything else as no", () => {
    expect(readState({ ...STATE, chromeExtension: true })?.chromeExtension).toBe(true);
    expect(readState({ ...STATE, chromeExtension: false })?.chromeExtension).toBe(false);
    expect(readState(STATE)?.chromeExtension).toBe(false);
    expect(readState({ ...STATE, chromeExtension: "yes" })?.chromeExtension).toBe(false);
  });

  it("reads whether Chrome is installed only when the host says it, never guessing that it is missing", () => {
    expect(readState({ ...STATE, chromeInstalled: true })?.chromeInstalled).toBe(true);
    expect(readState({ ...STATE, chromeInstalled: false })?.chromeInstalled).toBe(false);
    expect(readState(STATE)).not.toHaveProperty("chromeInstalled");
    expect(readState({ ...STATE, chromeInstalled: "no" })).not.toHaveProperty("chromeInstalled");
  });
});

describe("outside the desktop window", () => {
  it("nothing is invoked: not in a browser tab, and not on a phone", async () => {
    const tauri = host({ hands_state: STATE });
    const standIn = host({ hands_state: STATE });
    vi.stubGlobal("__TAURI_INTERNALS__", { invoke: tauri.invoke });
    for (const hands of [windowHands(false, standIn.invoke), phoneHands(true, standIn.invoke), phoneHands(false)]) {
      const [state, ...answers] = await everything(hands);
      expect(state).toBeUndefined();
      expect(answers.slice(0, 2)).toEqual([undefined, { ok: false, code: "unsupported" }]);
    }
    expect(tauri.sent).toEqual([]);
    expect(standIn.sent).toEqual([]);
  });

  it("the window's own invoke carries the commands, and a stand-in only where the window has none", async () => {
    const tauri = host({ hands_state: STATE });
    const standIn = host({ hands_state: { ...STATE, version: 9 } });
    const hands = windowHands(true, standIn.invoke);
    expect((await hands.state())?.version).toBe(9);
    vi.stubGlobal("__TAURI_INTERNALS__", { invoke: tauri.invoke });
    expect((await hands.state())?.version).toBe(4);
    expect(tauri.sent).toEqual([{ command: "hands_state", args: {} }]);
    expect(standIn.sent).toEqual([{ command: "hands_state", args: {} }]);
  });

  it("a window without a host answers that hands aren't supported", async () => {
    const hands = windowHands(true);
    expect(await hands.state()).toBeUndefined();
    expect(await hands.pause(true)).toEqual({ ok: false, code: "unsupported" });
  });

  it("only the three bridges reach for the window's internals: the host's, the device's (keys and the crypto core) and the Code link's channel to its host", () => {
    const sources = ts.sys.readDirectory(SRC, [".ts", ".tsx"]).filter((path) => !/\.test\.tsx?$/.test(path));
    expect(sources.length).toBeGreaterThan(100);
    const reaching = sources.filter((path) => /__TAURI|@tauri-apps/.test(read(path))).map((path) => path.slice(path.indexOf("/src/") + 5));
    expect(reaching.sort()).toEqual(["apps/code/data/ipc-link.ts", "core/desktop/hands.web.ts", "core/desktop/native-window.ts"]);
  });
});

/** A host whose status the test sets, whose waits the test ends, and which records every token it was handed. */
function linkedHost(first: Partial<HandsState>) {
  let state: HandsState | undefined = { ...(readState(STATE) as HandsState), ...first };
  const tokens: string[] = [];
  const sessions: string[] = [];
  const devices: (string | undefined)[] = [];
  const chains: (number | undefined)[] = [];
  const waits: ((version: number | undefined) => void)[] = [];
  let asked = 0;
  const hands: Hands = {
    ...handsOver(undefined),
    state: () => Promise.resolve(state),
    wait: () => new Promise((resolve) => waits.push(resolve)),
    token: (token, device) => {
      tokens.push(token);
      devices.push(device?.tag);
      chains.push(device?.heads?.length);
      return Promise.resolve({ ok: true });
    },
    session: (session) => {
      sessions.push(session);
      return Promise.resolve({ ok: true });
    },
  };
  const clock = { now: 1_000_000 };
  const seen: (HandsState | undefined)[] = [];
  const settle = async (): Promise<void> => {
    for (let turn = 0; turn < 20; turn += 1) {
      await Promise.resolve();
    }
  };
  return {
    hands,
    tokens,
    sessions,
    devices,
    chains,
    waits,
    clock,
    seen,
    settle,
    asked: () => asked,
    source: () => {
      asked += 1;
      return Promise.resolve(`edge-${asked}`);
    },
    /** The host's status changes, without its wait ending yet. */
    set: (next: Partial<HandsState>) => {
      state = state === undefined ? undefined : { ...state, ...next, version: state.version + 1 };
    },
    /** The host's status changes, and its wait ends as the host's does. */
    change: async (next: Partial<HandsState> | undefined) => {
      state = next === undefined || state === undefined ? undefined : { ...state, ...next, version: state.version + 1 };
      waits.shift()?.(state?.version);
      await settle();
    },
    /** The host's wait ends with nothing changed, `ms` later. */
    idle: async (ms: number) => {
      clock.now += ms;
      waits.shift()?.(state?.version);
      await settle();
    },
  };
}

describe("the host's token", () => {
  it("is due only while the host is linked: when it asks, and every 10 minutes", () => {
    const memo = { since: 0, handedAt: undefined, handedFor: undefined };
    expect(tokenDue({ linked: false, wantsToken: true, version: 1 }, memo, TOKEN_EVERY_MS * 9)).toBe(false);
    expect(tokenDue({ linked: true, wantsToken: true, version: 1 }, undefined, 0)).toBe(false);
    expect(tokenDue({ linked: true, wantsToken: true, version: 1 }, memo, 0)).toBe(true);
    expect(tokenDue({ linked: true, wantsToken: false, version: 1 }, memo, TOKEN_EVERY_MS - 1)).toBe(false);
    expect(tokenDue({ linked: true, wantsToken: false, version: 1 }, memo, TOKEN_EVERY_MS)).toBe(true);
    const handed = { since: 0, handedAt: 5000, handedFor: 1 };
    expect(tokenDue({ linked: true, wantsToken: true, version: 1 }, handed, 5000 + TOKEN_AGAIN_MS - 1)).toBe(false);
    expect(tokenDue({ linked: true, wantsToken: true, version: 1 }, handed, 5000 + TOKEN_AGAIN_MS)).toBe(true);
    expect(tokenDue({ linked: true, wantsToken: true, version: 2 }, handed, 5001)).toBe(true);
    expect(tokenDue({ linked: true, wantsToken: false, version: 2 }, handed, 5000 + TOKEN_EVERY_MS - 1)).toBe(false);
  });

  it("is never pushed while the host isn't linked, whatever the host says it wants", async () => {
    const mac = linkedHost({ linked: false, wantsToken: true });
    const link = startHandsLink({
      hands: mac.hands,
      token: () => mac.source,
      onState: (state) => mac.seen.push(state),
      now: () => mac.clock.now,
      sleep: () => Promise.resolve(),
    });
    await mac.settle();
    await mac.change({ wantsToken: true });
    await mac.idle(TOKEN_EVERY_MS * 3);
    await mac.change({ paused: true });
    expect(mac.tokens).toEqual([]);
    expect(mac.asked()).toBe(0);
    expect(mac.seen.map((state) => state?.version)).toEqual([4, 5, 6]);
    link.stop();
  });

  it("is pushed once the host is linked and asks, then every 10 minutes, and no more once it is unlinked", async () => {
    const mac = linkedHost({ linked: false, wantsToken: false });
    const link = startHandsLink({
      hands: mac.hands,
      token: () => mac.source,
      onState: (state) => mac.seen.push(state),
      now: () => mac.clock.now,
      sleep: () => Promise.resolve(),
    });
    await mac.settle();
    await mac.change({ linked: true, wantsToken: true });
    expect(mac.tokens).toEqual(["edge-1"]);
    await mac.change({ wantsToken: false });
    await mac.idle(TOKEN_EVERY_MS - 1000);
    expect(mac.tokens).toEqual(["edge-1"]);
    await mac.idle(1000);
    expect(mac.tokens).toEqual(["edge-1", "edge-2"]);
    await mac.change({ linked: false, wantsToken: true });
    await mac.idle(TOKEN_EVERY_MS * 2);
    expect(mac.tokens).toEqual(["edge-1", "edge-2"]);
    link.stop();
  });

  it("is handed to a host that wants one the turn the session holds a token, not at the host's next change", async () => {
    const mac = linkedHost({ linked: true, wantsToken: true });
    let source: (() => Promise<string>) | undefined;
    let ready: (() => void) | undefined;
    const link = startHandsLink({
      hands: mac.hands,
      token: () => source,
      onToken: (fn) => {
        ready = fn;
        return () => undefined;
      },
      onState: () => undefined,
      now: () => mac.clock.now,
      sleep: () => Promise.resolve(),
    });
    await mac.settle();
    expect(mac.tokens).toEqual([]);
    source = mac.source;
    ready?.();
    await mac.settle();
    expect(mac.tokens).toEqual(["edge-1"]);
    link.stop();
  });

  it("hands the host the session once it is linked, again only for another, and again after the host was unlinked", async () => {
    const mac = linkedHost({ linked: false, wantsToken: false });
    let session: string | undefined = "S".repeat(43);
    const link = startHandsLink({
      hands: mac.hands,
      token: () => mac.source,
      session: () => session,
      onState: () => undefined,
      now: () => mac.clock.now,
      sleep: () => Promise.resolve(),
    });
    await mac.settle();
    expect(mac.sessions, "nothing is handed to a host that isn't linked").toEqual([]);
    await mac.change({ linked: true });
    expect(mac.sessions, "at the start of the page, once linked").toEqual(["S".repeat(43)]);
    await mac.idle(1000);
    await mac.idle(1000);
    expect(mac.sessions, "the same session is not handed again").toEqual(["S".repeat(43)]);
    session = "T".repeat(43);
    await mac.idle(1000);
    expect(mac.sessions, "a session signed in since is").toEqual(["S".repeat(43), "T".repeat(43)]);
    await mac.change({ linked: false });
    await mac.change({ linked: true });
    expect(mac.sessions, "a host unlinked and linked again forgot it").toEqual(["S".repeat(43), "T".repeat(43), "T".repeat(43)]);
    session = undefined;
    await mac.idle(1000);
    expect(mac.sessions, "signed out or on a dev token: nothing is handed").toHaveLength(3);
    expect(mac.tokens, "the token loop is as it was: none unless the host asks or ten minutes pass").toEqual([]);
    link.stop();
  });

  it("asks a host that still wants a token again after 5 s, and holds its wait to that long", async () => {
    expect(TOKEN_AGAIN_MS).toBe(5000);
    const mac = linkedHost({ linked: true, wantsToken: true });
    const asked: number[] = [];
    const wait = mac.hands.wait;
    mac.hands.wait = (version, ms) => {
      asked.push(ms);
      return wait(version, ms);
    };
    const link = startHandsLink({
      hands: mac.hands,
      token: () => mac.source,
      onState: () => undefined,
      now: () => mac.clock.now,
      sleep: () => Promise.resolve(),
    });
    await mac.settle();
    expect(mac.tokens).toEqual(["edge-1"]);
    expect(asked).toEqual([TOKEN_AGAIN_MS]);
    await mac.idle(TOKEN_AGAIN_MS - 1);
    expect(mac.tokens).toEqual(["edge-1"]);
    await mac.idle(1);
    expect(mac.tokens).toEqual(["edge-1", "edge-2"]);
    link.stop();
  });

  it("goes with the device the host signs as, when the session names one, and alone when it names none or can't read it", async () => {
    const mac = linkedHost({ linked: false, wantsToken: false });
    let device: (() => Promise<{ readonly tag: string; readonly head: Uint8Array } | undefined>) | undefined = () =>
      Promise.resolve({ tag: "TagAbc", head: new Uint8Array([1, 2, 3]) });
    const link = startHandsLink({
      hands: mac.hands,
      token: () => mac.source,
      device: () => device,
      onState: () => undefined,
      now: () => mac.clock.now,
      sleep: () => Promise.resolve(),
    });
    await mac.settle();
    await mac.change({ linked: true, wantsToken: true });
    device = () => Promise.reject(new Error("no keys now"));
    await mac.idle(TOKEN_EVERY_MS);
    device = undefined;
    await mac.idle(TOKEN_EVERY_MS);
    expect(mac.tokens).toEqual(["edge-1", "edge-2", "edge-3"]);
    expect(mac.devices).toEqual(["TagAbc", undefined, undefined]);
    link.stop();
  });

  it("carries the claim the host turned a token away for, so the page can say why this Mac didn't link", async () => {
    const answer = (extra: object) => host({ hands_token: { supported: true, ok: false, code: "invalid", ...extra } }).invoke;
    expect(await handsOver(answer({ why: "wrong_env" })).token("t")).toEqual({ ok: false, code: "invalid", why: "wrong_env" });
    // a word this page doesn't know is no reason at all
    expect(await handsOver(answer({ why: "something_new" })).token("t")).toEqual({ ok: false, code: "invalid" });
    expect(await handsOver(answer({})).token("t")).toEqual({ ok: false, code: "invalid" });
  });

  it("names the device to the host as the app takes it: its tag, and its head in base64url", async () => {
    const { invoke, sent } = host();
    await handsOver(invoke).token("an-edge-token", { tag: "TagAbc", head: new Uint8Array([1, 2, 3]) });
    expect(sent).toEqual([{ command: "hands_token", args: { token: "an-edge-token", device: { tag: "TagAbc", head: "AQID" } } }]);
  });

  it("names the chain to the host as the app takes it: each head in base64url, in order", async () => {
    const { invoke, sent } = host();
    await handsOver(invoke).token("an-edge-token", { tag: "TagAbc", head: new Uint8Array([3]), heads: [new Uint8Array([1, 2, 3]), new Uint8Array([3])] });
    expect(sent).toEqual([{ command: "hands_token", args: { token: "an-edge-token", device: { tag: "TagAbc", head: "Aw", heads: ["AQID", "Aw"] } } }]);
  });

  // The host keeps the account's chain in memory only: after the app restarts, the renewal that comes with its first token is what gives it back, so a
  // grant signed since (Hub add or remove) verifies.
  it("hands the chain over with the person's own link and with every renewal", async () => {
    const mac = linkedHost({ linked: false, wantsToken: false });
    const device = () => Promise.resolve({ tag: "TagAbc", head: new Uint8Array([3]), heads: [new Uint8Array([1, 2, 3]), new Uint8Array([3])] });
    const link = startHandsLink({
      hands: mac.hands,
      token: () => mac.source,
      device: () => device,
      onState: () => undefined,
      now: () => mac.clock.now,
      sleep: () => Promise.resolve(),
    });
    await mac.settle();
    await link.link();
    expect(mac.chains).toEqual([2]);
    await mac.change({ linked: true, wantsToken: true });
    await mac.idle(TOKEN_EVERY_MS);
    expect(mac.chains.length).toBeGreaterThan(1);
    expect(mac.chains.every((chain) => chain === 2)).toBe(true);
    link.stop();
  });

  it("isn't pushed while nobody is signed in, or the session can't give one", async () => {
    const mac = linkedHost({ linked: true, wantsToken: true });
    let source: (() => Promise<string>) | undefined;
    const link = startHandsLink({ hands: mac.hands, token: () => source, onState: () => undefined, now: () => mac.clock.now, sleep: () => Promise.resolve() });
    await mac.settle();
    source = () => Promise.reject(new Error("signed out"));
    await mac.change({ paused: true });
    expect(mac.tokens).toEqual([]);
    link.stop();
  });

  it("isn't pushed to a host that was unlinked while the session renewed its token", async () => {
    const mac = linkedHost({ linked: true, wantsToken: true });
    let renewed: (token: string) => void = () => undefined;
    const slow = () =>
      new Promise<string>((resolve) => {
        renewed = resolve;
      });
    const link = startHandsLink({ hands: mac.hands, token: () => slow, onState: () => undefined, now: () => mac.clock.now, sleep: () => Promise.resolve() });
    await mac.settle();
    // the person unlinks, and the page reads the status again, before the token arrives
    mac.set({ linked: false });
    await link.refresh();
    renewed("edge-late");
    await mac.settle();
    expect(mac.tokens).toEqual([]);
    link.stop();
  });

  it("isn't pushed for a session that ended, or gave way to another, while it renewed its token", async () => {
    const mac = linkedHost({ linked: true, wantsToken: true });
    let renewed: (token: string) => void = () => undefined;
    const slow = () =>
      new Promise<string>((resolve) => {
        renewed = resolve;
      });
    let source: (() => Promise<string>) | undefined = slow;
    const link = startHandsLink({ hands: mac.hands, token: () => source, onState: () => undefined, now: () => mac.clock.now, sleep: () => Promise.resolve() });
    await mac.settle();
    // the person signs out before the token arrives
    source = undefined;
    renewed("edge-late");
    await mac.settle();
    expect(mac.tokens).toEqual([]);
    // and someone else signs in while the token setup asked for is on its way
    source = slow;
    const linking = link.link();
    await mac.settle();
    source = mac.source;
    renewed("edge-not-theirs");
    expect(await linking).toEqual({ ok: false, code: "unavailable" });
    expect(mac.tokens).toEqual([]);
    link.stop();
  });

  it("never holds up the page's reading of the host: a token that is slow to renew, or never comes, is waited for apart", async () => {
    const mac = linkedHost({ linked: true, wantsToken: true });
    let renewed: (token: string) => void = () => undefined;
    let asked = 0;
    const slow = () =>
      new Promise<string>((resolve) => {
        asked += 1;
        renewed = resolve;
      });
    const link = startHandsLink({
      hands: mac.hands,
      token: () => slow,
      onState: (state) => mac.seen.push(state),
      now: () => mac.clock.now,
      sleep: () => Promise.resolve(),
    });
    await mac.settle();
    await mac.change({ paused: true });
    await mac.change({ paused: false });
    expect(mac.seen.map((state) => state?.version)).toEqual([4, 5, 6]);
    // one renewal at a time, however often the status moves meanwhile
    expect(asked).toBe(1);
    renewed("edge-slow");
    await mac.settle();
    expect(mac.tokens).toEqual(["edge-slow"]);
    link.stop();
  });

  it("gives up a hand-over that hangs and asks again, so one stuck step never holds the host's token off for good", async () => {
    const mac = linkedHost({ linked: true, wantsToken: true });
    let tries = 0;
    const giveUps: number[] = [];
    let giveUp: () => void = () => undefined;
    let release: () => void = () => undefined;
    const source = () => {
      tries += 1;
      return tries === 1 ? new Promise<string>(() => undefined) : mac.source();
    };
    const link = startHandsLink({
      hands: mac.hands,
      token: () => source,
      onState: () => undefined,
      now: () => mac.clock.now,
      sleep: () => Promise.resolve(),
      giveUpAfter: (ms) =>
        new Promise<void>((resolve) => {
          giveUps.push(ms);
          giveUp = resolve;
        }),
      retryAfter: () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    });
    await mac.settle();
    expect(tries).toBe(1);
    expect(mac.tokens).toEqual([]);
    expect(giveUps[0]).toBe(MINT_WITHIN_MS);
    giveUp();
    await mac.settle();
    release();
    await mac.settle();
    expect(mac.tokens).toEqual(["edge-1"]);
    link.stop();
  });

  it("keeps handing the host tokens after the loop's own read throws once", async () => {
    const mac = linkedHost({ linked: true, wantsToken: true });
    const state = mac.hands.state;
    let reads = 0;
    mac.hands.state = () => {
      reads += 1;
      return reads === 1 ? Promise.reject(new Error("invoke failed")) : state();
    };
    const link = startHandsLink({
      hands: mac.hands,
      token: () => mac.source,
      onState: () => undefined,
      now: () => mac.clock.now,
      sleep: () => Promise.resolve(),
    });
    await mac.settle();
    expect(mac.tokens).toEqual(["edge-1"]);
    link.stop();
  });

  // After a sleep the network is often not back when the host first asks: the session can't renew, and the next status of the host may be a long way off.
  it("a renewal the session couldn't make is tried again by itself, 2 s then longer, until the host has its token, and never once it wants none", async () => {
    const mac = linkedHost({ linked: true, wantsToken: true });
    let network = false as boolean;
    const waits: number[] = [];
    let release: () => void = () => undefined;
    const link = startHandsLink({
      hands: mac.hands,
      token: () => (network ? mac.source : () => Promise.reject(new Error("offline"))),
      onState: () => undefined,
      now: () => mac.clock.now,
      sleep: () => Promise.resolve(),
      retryAfter: (ms) =>
        new Promise<void>((resolve) => {
          waits.push(ms);
          release = resolve;
        }),
    });
    await mac.settle();
    // the first renewal failed: a retry is waiting, at the first wait
    expect(mac.tokens).toEqual([]);
    expect(waits).toEqual([RENEW_RETRY_FIRST_MS]);
    release();
    await mac.settle();
    expect(waits).toEqual([RENEW_RETRY_FIRST_MS, RENEW_RETRY_FIRST_MS * 2]);
    release();
    await mac.settle();
    expect(waits.slice(2)).toEqual([RENEW_RETRY_FIRST_MS * 4]);
    // the network is back: the next try hands the token over and the retries end
    network = true;
    release();
    await mac.settle();
    expect(mac.tokens).toEqual(["edge-1"]);
    expect(waits).toHaveLength(3);
    link.stop();
  });

  it("the waits between renewals grow to a ceiling and a host that stops wanting a token is not retried", async () => {
    expect([1, 2, 3, 4, 5, 6, 12].map(renewWait)).toEqual([2000, 4000, 8000, 16_000, RENEW_RETRY_LAST_MS, RENEW_RETRY_LAST_MS, RENEW_RETRY_LAST_MS]);
    const mac = linkedHost({ linked: true, wantsToken: true });
    let release: () => void = () => undefined;
    let tries = 0;
    const link = startHandsLink({
      hands: mac.hands,
      token: () => () => {
        tries += 1;
        return Promise.reject(new Error("offline"));
      },
      onState: () => undefined,
      now: () => mac.clock.now,
      sleep: () => Promise.resolve(),
      retryAfter: () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    });
    await mac.settle();
    expect(tries).toBe(1);
    // the host connected some other way, and wants nothing: the pending retry ends without asking the session
    mac.set({ wantsToken: false });
    await link.refresh();
    release();
    await mac.settle();
    expect(tries).toBe(1);
    link.stop();
  });

  it("the network coming back hands a host that wants a token one at once, without waiting for the next retry", async () => {
    const listeners = new Map<string, () => void>();
    vi.stubGlobal("addEventListener", (type: string, listener: () => void) => listeners.set(type, listener));
    vi.stubGlobal("removeEventListener", (type: string, listener: () => void) => {
      if (listeners.get(type) === listener) {
        listeners.delete(type);
      }
    });
    const mac = linkedHost({ linked: true, wantsToken: true });
    let network = false as boolean;
    const waits: number[] = [];
    const link = startHandsLink({
      hands: mac.hands,
      token: () => (network ? mac.source : () => Promise.reject(new Error("offline"))),
      onState: () => undefined,
      now: () => mac.clock.now,
      sleep: () => Promise.resolve(),
      // never released: only the page's own `online` can hand the token in this test
      retryAfter: (ms) => {
        waits.push(ms);
        return new Promise<void>(() => undefined);
      },
    });
    await mac.settle();
    expect(mac.tokens).toEqual([]);
    expect(waits).toEqual([RENEW_RETRY_FIRST_MS]);
    expect(listeners.has("online")).toBe(true);
    network = true;
    listeners.get("online")?.();
    await mac.settle();
    expect(mac.tokens).toEqual(["edge-1"]);
    // a host that wants no token is handed none by it
    mac.set({ wantsToken: false });
    await link.refresh();
    listeners.get("online")?.();
    await mac.settle();
    expect(mac.tokens).toEqual(["edge-1"]);
    link.stop();
    expect(listeners.has("online"), "stopping the link lets go of the listener").toBe(false);
  });

  it("the retries of a renewal end when nobody is signed in, and none starts for a window with no one", async () => {
    const mac = linkedHost({ linked: true, wantsToken: true });
    let session: (() => Promise<string>) | undefined = () => Promise.reject(new Error("offline"));
    const waits: number[] = [];
    let release: () => void = () => undefined;
    const link = startHandsLink({
      hands: mac.hands,
      token: () => session,
      onState: () => undefined,
      now: () => mac.clock.now,
      sleep: () => Promise.resolve(),
      retryAfter: (ms) =>
        new Promise<void>((resolve) => {
          waits.push(ms);
          release = resolve;
        }),
    });
    await mac.settle();
    expect(waits).toEqual([RENEW_RETRY_FIRST_MS]);
    // the person signs out while a retry waits: it asks nobody and does not wait again
    session = undefined;
    release();
    await mac.settle();
    expect(waits).toHaveLength(1);
    expect(mac.tokens).toEqual([]);
    link.stop();

    // a window with no one signed in never starts one
    const alone = linkedHost({ linked: true, wantsToken: true });
    const none: number[] = [];
    const idle = startHandsLink({
      hands: alone.hands,
      token: () => undefined,
      onState: () => undefined,
      now: () => alone.clock.now,
      sleep: () => Promise.resolve(),
      retryAfter: (ms) => {
        none.push(ms);
        return new Promise<void>(() => undefined);
      },
    });
    await alone.settle();
    expect(none).toEqual([]);
    expect(alone.tokens).toEqual([]);
    idle.stop();
  });

  it("goes to an unlinked host only by the person's own act in setup, once", async () => {
    const mac = linkedHost({ linked: false, wantsToken: false });
    const link = startHandsLink({
      hands: mac.hands,
      token: () => mac.source,
      onState: (state) => mac.seen.push(state),
      now: () => mac.clock.now,
      sleep: () => Promise.resolve(),
    });
    await mac.settle();
    expect(await link.link()).toEqual({ ok: true });
    expect(mac.tokens).toEqual(["edge-1"]);
    await mac.idle(TOKEN_EVERY_MS * 2);
    expect(mac.tokens).toEqual(["edge-1"]);
    link.stop();
  });

  it("is asked of nobody in a window without hands", async () => {
    const mac = linkedHost({});
    await mac.change(undefined);
    const link = startHandsLink({
      hands: mac.hands,
      token: () => mac.source,
      onState: (state) => mac.seen.push(state),
      now: () => mac.clock.now,
      sleep: () => Promise.resolve(),
    });
    await mac.settle();
    expect(mac.seen).toEqual([undefined]);
    expect(mac.waits).toEqual([]);
    expect(await link.link()).toEqual({ ok: false, code: "unsupported" });
    expect(mac.asked()).toBe(0);
    expect(mac.tokens).toEqual([]);
    link.stop();
  });
});
