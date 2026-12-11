// The page's requests to the Mac: one at a time, each followed by a fresh read of the Mac's status, so what shows afterwards is what the Mac
// says. A loosening the person declines on the Mac goes back to what it was; one the Mac says it applied shows only because its status says so.
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Answer, Hands, HandsState, PolicyChange, Verdict } from "@/core/desktop/hands-commands";
import { handsOver, readState } from "../../core/desktop/hands-commands";

/** A Mac with one chosen app, whose answer to the next change the test gives when it likes. */
const mac = vi.hoisted(() => ({
  change: "ask" as "allow" | "ask" | "deny",
  reads: 0,
  sent: [] as unknown[],
  answer: undefined as ((answer: { ok: true; saved: boolean } | { ok: false; code: "declined" | "changed" }) => void) | undefined,
  started: [] as boolean[],
  links: 0,
  desktop: true,
  computerUse: true,
  paused: [] as boolean[],
  unlinks: 0,
  credential: undefined as { kind: "session"; session: string; user: string } | { kind: "dev"; token: string } | undefined,
  login: false as boolean | undefined,
  loginAnswer: undefined as ((answer: { ok: true; enabled: boolean } | { ok: false; code: "declined" }) => void) | undefined,
  watching: [] as ((now: { credential: unknown }, before: { credential: unknown }) => void)[],
  accessibility: "granted" as "granted" | "notGranted",
  fullDiskAccess: "unknown" as "granted" | "notGranted" | "unknown",
  log: [] as { seq: number; at: number; target: string; op: string; outcome: string; code: string | undefined; ms: number; label: string }[],
  kept: new Map<string, string>(),
  relaunches: 0,
}));

function status(): HandsState | undefined {
  mac.reads += 1;
  return readState({
    supported: true,
    version: mac.reads,
    paused: false,
    reset: false,
    linked: true,
    connection: "connected",
    wantsToken: false,
    acting: null,
    asking: false,
    confirming: false,
    permissions: {
      accessibility: mac.accessibility,
      screenRecording: "granted",
      fullDiskAccess: mac.fullDiskAccess,
      calendars: "granted",
      contacts: "granted",
    },
    folders: [{ folder: "~/Documents", sylo: false, see: "allow", change: mac.change, delete: "ask" }],
  });
}

const fake: Hands = {
  ...handsOver(undefined),
  state: () => Promise.resolve(status()),
  setPolicy: (changes: readonly PolicyChange[]) => {
    mac.sent.push(changes);
    return new Promise<Answer<{ saved: boolean }>>((resolve) => {
      mac.answer = resolve;
    });
  },
  pause: (paused: boolean) => {
    mac.paused.push(paused);
    return Promise.resolve({ ok: true, saved: true });
  },
  unlink: () => {
    mac.unlinks += 1;
    return Promise.resolve({ ok: true });
  },
  loginItem: () => Promise.resolve(mac.login),
  setLoginItem: (enabled: boolean) =>
    new Promise<Answer<{ readonly enabled: boolean }>>((resolve) => {
      mac.loginAnswer = (answer) => {
        if (answer.ok) mac.login = enabled;
        resolve(answer);
      };
    }),
  activity: () => Promise.resolve({ ok: true, entries: [...mac.log] }),
};

vi.mock("@/nav/desktop", () => ({
  get DESKTOP() {
    return mac.desktop;
  },
}));
vi.mock("@/release", () => ({
  RELEASE: {
    get computerUse() {
      return mac.computerUse;
    },
  },
}));
vi.mock("@/session/session", () => ({
  useSession: {
    getState: () => ({ edgeToken: undefined, credential: mac.credential }),
    subscribe: (listener: (typeof mac.watching)[number]) => {
      mac.watching.push(listener);
      return () => undefined;
    },
  },
}));
vi.mock("@/core/desktop/hands", () => ({
  windowHands: (desktop: boolean) => {
    mac.started.push(desktop);
    return fake;
  },
}));
vi.mock("@/core/desktop/app", () => ({
  setAppStandIn: () => undefined,
  // the window can't reopen itself here: the host refused
  relaunchApp: () => {
    mac.relaunches += 1;
    return Promise.resolve({ ok: false, code: "unavailable" });
  },
}));
vi.mock("@/core/desktop/this-machine", () => ({ noteMachine: () => undefined }));
vi.mock("@/core/desktop/hands-link", () => ({
  startHandsLink: (options: { hands: Hands; onState: (state: HandsState | undefined) => void }) => {
    mac.links += 1;
    return {
      refresh: async () => options.onState(await options.hands.state()),
      link: async () => ({ ok: false, code: "unsupported" }),
      stop: () => undefined,
    };
  },
}));
vi.mock("@/state/storage", () => ({
  kv: {
    getString: (key: string) => mac.kept.get(key),
    set: (key: string, value: string) => mac.kept.set(key, value),
    remove: (key: string) => mac.kept.delete(key),
  },
}));
vi.stubGlobal("__DEV__", false);

const {
  answerFirstRun,
  ask,
  dismissNotice,
  firstRunAnswer,
  hands,
  pauseNow,
  keepSetupProgress,
  leftAt,
  readLoginItem,
  refreshHands,
  reopenSylo,
  setHandsState,
  setLoginItem,
  setupProgress,
  startHands,
  useHands,
  HANDS_HERE,
} = await import("./store");
const { controlKey, draftFor, FULL_KINDS, rowAction, shown, standing } = await import("./model");

const KEY = controlKey("folder", "~/Documents", "change");
const showing = () => shown(useHands.getState().state?.folders[0]?.change ?? "deny", useHands.getState().draft, KEY);

/** Who is signed in changes, as the session publishes it. */
async function signedIn(credential: typeof mac.credential) {
  const before = { credential: mac.credential };
  mac.credential = credential;
  for (const tell of mac.watching) tell({ credential }, before);
  for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
}

/** The person picks `to` on a folder's "Make and change files", as its row does. */
function pick(to: Verdict) {
  const from = useHands.getState().state?.folders[0]?.change ?? "deny";
  return ask(KEY, () => hands.setPolicy([{ kind: "setFolder", folder: "~/Documents", class: "change", verdict: to }]), draftFor(KEY, from, to));
}

beforeEach(async () => {
  mac.change = "ask";
  mac.sent = [];
  mac.answer = undefined;
  mac.paused = [];
  startHands();
  await refreshHands();
});

describe("a request to the Mac", () => {
  it("is made only in the desktop window, in a build with Computer use", async () => {
    expect(HANDS_HERE).toBe(true);
    // Computer use's bridge, and the app's own (Open at login) beside it
    expect(mac.started).toEqual([true, true]);
    expect(mac.links).toBe(1);
    for (const [desktop, computerUse] of [
      [false, true],
      [true, false],
    ]) {
      mac.desktop = desktop === true;
      mac.computerUse = computerUse === true;
      vi.resetModules();
      const elsewhere = await import("./store");
      const reads = mac.reads;
      elsewhere.startHands();
      await elsewhere.refreshHands();
      expect(elsewhere.HANDS_HERE).toBe(false);
      // Computer use's bridge is told this isn't the place, nothing is started, and the Mac is never read (the app's own bridge is the window's)
      expect(mac.started.slice(-2)).toEqual([false, desktop]);
      expect(mac.links).toBe(1);
      expect(mac.reads).toBe(reads);
      // the credential's watcher (who is signed in) and the one that looks for a link a device move left behind
      expect(mac.watching).toHaveLength(2);
      expect(elsewhere.useHands.getState().state).toBeUndefined();
    }
    mac.desktop = true;
    mac.computerUse = true;
  });

  it("shows a loosening as waiting, and goes back to the Mac's setting when the person declines there", async () => {
    const asked = pick("allow");
    expect(showing()).toEqual({ verdict: "allow", tentative: true });
    expect(useHands.getState().busy).toBe(KEY);
    mac.answer?.({ ok: false, code: "declined" });
    expect(await asked).toEqual({ ok: false, code: "declined" });
    expect(showing()).toEqual({ verdict: "ask", tentative: false });
    expect(useHands.getState()).toMatchObject({ busy: null, draft: null });
  });

  it("shows a loosening as applied only once the Mac's own status says so", async () => {
    const asked = pick("allow");
    const before = mac.reads;
    mac.change = "allow";
    mac.answer?.({ ok: true, saved: true });
    await asked;
    expect(mac.reads).toBe(before + 1);
    expect(showing()).toEqual({ verdict: "allow", tentative: false });
  });

  it("never takes the answer's word for it: an OK the status doesn't bear out shows the old setting", async () => {
    const asked = pick("allow");
    mac.answer?.({ ok: true, saved: true });
    await asked;
    expect(showing()).toEqual({ verdict: "ask", tentative: false });
  });

  it("reads the status again after a refusal too, so a change made elsewhere meanwhile shows", async () => {
    const asked = pick("allow");
    mac.change = "deny";
    mac.answer?.({ ok: false, code: "changed" });
    await asked;
    expect(showing()).toEqual({ verdict: "deny", tentative: false });
  });

  it("shows a tightening at once, never as waiting", async () => {
    const asked = pick("deny");
    expect(showing()).toEqual({ verdict: "deny", tentative: false });
    mac.change = "deny";
    mac.answer?.({ ok: true, saved: true });
    await asked;
    expect(showing()).toEqual({ verdict: "deny", tentative: false });
  });

  it("goes out one at a time: a second isn't sent while the Mac is asking", async () => {
    const first = pick("allow");
    expect(await pick("deny")).toBeNull();
    expect(mac.sent).toHaveLength(1);
    expect(showing()).toEqual({ verdict: "allow", tentative: true });
    mac.answer?.({ ok: false, code: "declined" });
    await first;
  });

  it("never holds Pause back: it goes out while the Mac is still asking about something else", async () => {
    const first = pick("allow");
    const reads = mac.reads;
    expect(await pauseNow()).toEqual({ ok: true, saved: true });
    expect(mac.paused).toEqual([true]);
    expect(mac.reads).toBe(reads + 1);
    // the other request is still out, and still shows as waiting
    expect(useHands.getState().busy).toBe(KEY);
    expect(showing()).toEqual({ verdict: "allow", tentative: true });
    mac.answer?.({ ok: false, code: "declined" });
    await first;
  });
});

describe("who is signed in", () => {
  it("unlinks this Mac when they sign out, or someone else signs in, and never for the same person", async () => {
    await signedIn({ kind: "session", session: "one", user: "user-a" });
    expect(mac.unlinks).toBe(0);
    // the same person, their session published again
    await signedIn({ kind: "session", session: "one", user: "user-a" });
    expect(mac.unlinks).toBe(0);
    const reads = mac.reads;
    await signedIn(undefined);
    expect(mac.unlinks).toBe(1);
    expect(mac.reads).toBe(reads + 1);
    await signedIn({ kind: "session", session: "two", user: "user-b" });
    expect(mac.unlinks).toBe(1);
    await signedIn({ kind: "session", session: "three", user: "user-c" });
    expect(mac.unlinks).toBe(2);
  });

  it("notes when the person unlinked, whichever way, so a move never links a Mac they let go of again", async () => {
    await signedIn({ kind: "session", session: "one", user: "user-a" });
    mac.kept.delete("sylo.hands.leftAt");
    expect(leftAt()).toBeUndefined();
    await signedIn({ kind: "session", session: "one", user: "user-a" });
    expect(leftAt(), "a session published again is no unlink").toBeUndefined();
    const before = Date.now();
    await signedIn(undefined);
    expect(leftAt()).toBeGreaterThanOrEqual(before);
    mac.kept.delete("sylo.hands.leftAt");
    await hands.unlink();
    expect(leftAt(), "the person's own unlink in Settings").toBeGreaterThanOrEqual(before);
    mac.kept.set("sylo.hands.leftAt", '"yesterday"');
    expect(leftAt(), "a record that isn't a time reads as never").toBeUndefined();
  });

  it("asks nothing of a window without hands", async () => {
    await signedIn({ kind: "session", session: "one", user: "user-a" });
    useHands.setState({ state: null });
    const unlinks = mac.unlinks;
    await signedIn(undefined);
    expect(mac.unlinks).toBe(unlinks);
  });
});

describe("open at login", () => {
  it("shows what the Mac says, the person's choice only while the Mac decides", async () => {
    mac.login = false;
    await readLoginItem();
    expect(useHands.getState().login).toBe(false);
    const turning = setLoginItem(true);
    expect(useHands.getState()).toMatchObject({ busy: "login", loginDraft: true });
    mac.loginAnswer?.({ ok: false, code: "declined" });
    expect(await turning).toEqual({ ok: false, code: "declined" });
    expect(useHands.getState()).toMatchObject({ busy: null, loginDraft: null, login: false });
    const again = setLoginItem(true);
    mac.loginAnswer?.({ ok: true, enabled: true });
    expect(await again).toEqual({ ok: true, enabled: true });
    expect(useHands.getState().login).toBe(true);
  });

  it("is read and set in a desktop build with no Computer use too, where Settings is its only switch", async () => {
    mac.computerUse = false;
    mac.login = true;
    vi.resetModules();
    const production = await import("./store");
    expect(production.HANDS_HERE).toBe(false);
    await production.readLoginItem();
    expect(production.useHands.getState().login).toBe(true);
    const turning = production.setLoginItem(false);
    mac.loginAnswer?.({ ok: true, enabled: false });
    await turning;
    expect(production.useHands.getState().login).toBe(false);
    // not in a browser tab or on a phone: nothing is asked of a window that isn't the app's
    mac.desktop = false;
    vi.resetModules();
    const tab = await import("./store");
    await tab.readLoginItem();
    expect(tab.useHands.getState().login).toBeUndefined();
    mac.desktop = true;
    mac.computerUse = true;
  });

  it("is no setting where the Mac has no login item", async () => {
    mac.login = undefined;
    await readLoginItem();
    expect(useHands.getState().login).toBeNull();
  });
});

/** A status read, and the log read the store makes after it. */
async function readAgain() {
  await refreshHands();
  for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
}

describe("full permission's rows", () => {
  const rows = () => {
    const now = useHands.getState().state;
    if (!now) throw new Error("no status");
    return FULL_KINDS.map((kind) => ({ kind, ...standing(kind, now), action: rowAction(kind, now, false) }));
  };

  it("move by themselves when the person flips a switch in System Settings, with no request from the page", async () => {
    mac.accessibility = "notGranted";
    mac.fullDiskAccess = "notGranted";
    await readAgain();
    expect(rows()).toEqual([
      { kind: "accessibility", text: "Not allowed yet", ok: false, action: "ask" },
      { kind: "fullDiskAccess", text: "Not allowed yet", ok: false, action: "settings" },
      { kind: "screenRecording", text: "Allowed", ok: true, action: "none" },
    ]);
    mac.accessibility = "granted";
    await readAgain();
    expect(rows()[0]).toEqual({ kind: "accessibility", text: "Allowed", ok: true, action: "none" });
    expect(rows()[1]?.ok).toBe(false);
    mac.fullDiskAccess = "granted";
    await readAgain();
    expect(rows().every((row) => row.ok && row.action === "none")).toBe(true);
    // and back, as the person switches one off again
    mac.fullDiskAccess = "notGranted";
    await readAgain();
    expect(rows()[1]).toMatchObject({ kind: "fullDiskAccess", ok: false, action: "settings" });
    mac.fullDiskAccess = "unknown";
  });
});

describe("a permission that went missing", () => {
  it("is told once when turned off, and put away by the person", async () => {
    mac.accessibility = "granted";
    await readAgain();
    expect(useHands.getState()).toMatchObject({ notices: [] });
    mac.accessibility = "notGranted";
    await readAgain();
    expect(useHands.getState().notices).toEqual([{ missing: { kind: "accessibility" }, how: "off" }]);
    await readAgain();
    expect(useHands.getState().notices).toHaveLength(1);
    dismissNotice();
    await readAgain();
    expect(useHands.getState()).toMatchObject({ notices: [] });
    mac.accessibility = "granted";
    await readAgain();
    expect(useHands.getState()).toMatchObject({ notices: [] });
  });

  it("is told once when a step comes back needs_permission, and again only after a later step ran", async () => {
    mac.accessibility = "granted";
    const refused = (seq: number) => ({
      seq,
      at: seq,
      target: "~/Sylo",
      op: "files_read",
      outcome: "not_allowed",
      code: "needs_permission",
      ms: 3,
      label: "Read a file",
    });
    const ran = (seq: number) => ({ ...refused(seq), outcome: "allowed", code: undefined });
    mac.log = [refused(41)];
    await readAgain();
    // the status shows nothing missing, so it can't say which
    expect(useHands.getState().notices).toEqual([{ missing: { kind: "unknown" }, how: "needed" }]);
    mac.log = [refused(42), ...mac.log];
    await readAgain();
    expect(useHands.getState().notices).toHaveLength(1);
    mac.log = [refused(44), ran(43), ...mac.log];
    await readAgain();
    expect(useHands.getState().notices).toHaveLength(1);
    dismissNotice();
    mac.log = [ran(45), ...mac.log];
    await readAgain();
    expect(useHands.getState()).toMatchObject({ notices: [] });
  });

  it("is remembered on this Mac, so a relaunch tells a permission turned off while Sylo was closed", async () => {
    mac.accessibility = "granted";
    await readAgain();
    const kept = JSON.parse(mac.kept.get("sylo.hands.notices") ?? "{}");
    expect(kept.seen.accessibility).toBe(true);
    expect(JSON.stringify(kept)).not.toContain("Mail");
  });
});

describe("this Mac's own answers", () => {
  it("keeps setup's first answer, and reads back only one it wrote", () => {
    mac.kept.delete("sylo.hands.first-run");
    expect(firstRunAnswer()).toBeUndefined();
    answerFirstRun("later");
    expect(firstRunAnswer()).toBe("later");
    mac.kept.set("sylo.hands.first-run", "{not json");
    expect(firstRunAnswer()).toBeUndefined();
  });

  it("keeps the page setup is on, so a quit and reopen comes back to it, and forgets it at a start over", () => {
    mac.kept.delete("sylo.hands.setup");
    expect(setupProgress()).toBeUndefined();
    keepSetupProgress("permissions");
    expect(JSON.parse(mac.kept.get("sylo.hands.setup") ?? "null")).toBe("permissions");
    expect(setupProgress()).toBe("permissions");
    expect(useHands.getState().setup, "the sidebar's row follows").toBe("permissions");
    // a relaunch reads it again from the Mac's own storage
    useHands.setState({ setup: undefined });
    expect(setupProgress()).toBe("permissions");
    keepSetupProgress("finished");
    expect(setupProgress()).toBe("finished");
    keepSetupProgress(undefined);
    expect(setupProgress()).toBeUndefined();
    expect(useHands.getState().setup).toBeUndefined();
    mac.kept.set("sylo.hands.setup", JSON.stringify("intro"));
    expect(setupProgress(), "only a page it wrote").toBeUndefined();
  });

  it("says when the window can't reopen itself, so the page tells the person to", async () => {
    expect(await reopenSylo()).toBe(false);
    expect(mac.relaunches).toBe(1);
  });
});

describe("the status of the Mac, read again", () => {
  it("notifies no reader when the Mac says what the store already holds", () => {
    const held = useHands.getState().state;
    expect(held).toBeTruthy();
    let told = 0;
    const stop = useHands.subscribe(() => {
      told += 1;
    });
    // a repeat that is a different object, as every read of the host is
    setHandsState(JSON.parse(JSON.stringify(held)));
    setHandsState(held ?? null);
    expect(told).toBe(0);
    expect(useHands.getState().state).toBe(held);
    // a status that says something else still reaches them
    setHandsState({ ...(held as NonNullable<typeof held>), paused: !(held as NonNullable<typeof held>).paused });
    expect(told).toBe(1);
    stop();
  });
});
