// Your Sylo's requests to the person's devices (client protocol, rules 819 to 824; commands spec, rules 163 to 165), on their own: a request
// shown, answered once by a full device, declined, expired, withdrawn; the level set on a yes; each end one activity event with `actor` `sylo`;
// and what the model reads, which never holds what the person typed on their device.
import { CommandError } from "@sylo/cli/command";
import type { AuditEvent } from "@sylo/protocol/client/audit";
import { auditEventSchema } from "@sylo/protocol/client/audit";
import { decodeClientFrame } from "@sylo/protocol/client/codec";
import type { ServerFrame } from "@sylo/protocol/client/frames";
import {
  VAULT_DETAILS_MINOR,
  VAULT_REQUEST_MINOR,
  VAULT_REQUEST_WAIT_MS,
  VAULT_SHEET_MINOR,
  type VaultAsk,
  type VaultRequestFrame,
  vaultRequestFrameSchema,
} from "@sylo/protocol/client/vault-requests";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Ask } from "./notifier.ts";
import type { SentStore } from "./transcript-sent.ts";
import { requestEvent, SentFrom, VaultRequestDesk, vaultDetailsFor, vaultMarking, vaultRequestsFor } from "./vault-requests.ts";

afterEach(() => {
  vi.useRealTimers();
});

const LOGIN: VaultAsk = { what: "login", op: "add", site: "netflix.com", username: "sam@example.com" };
const LEVEL: VaultAsk = { what: "autonomy", level: "conservative" };

/** `devices` full devices speaking `minor` (the newest by default), and `browsers` companion connections beside them. */
function desk(
  options: { devices?: number; minor?: number; browsers?: number; setLevel?: boolean | Promise<boolean>; makes?: (socket: WebSocket) => boolean } = {},
) {
  const clock = { now: 1_000_000 };
  const told: ServerFrame[] = [];
  const shown: ServerFrame[] = [];
  const events: AuditEvent[] = [];
  const levels: string[] = [];
  const logged: { readonly event: string; readonly fields: unknown }[] = [];
  const requests = new VaultRequestDesk({
    now: () => clock.now,
    broadcast: (frame) => told.push(frame),
    sendTo: (_to, frame) => shown.push(frame),
    devices: (minor) =>
      (options.minor ?? VAULT_SHEET_MINOR) < minor ? [] : Array.from({ length: options.devices ?? 1 }, (_, index) => sockets[index] ?? ({} as WebSocket)),
    ...(options.makes === undefined ? {} : { makes: options.makes }),
    browsers: () => options.browsers ?? 0,
    setLevel: async (level) => {
      levels.push(level);
      return options.setLevel ?? true;
    },
    audited: (event) => events.push(event),
    changed: () => undefined,
    log: (event, fields) => logged.push({ event, fields }),
  });
  return { requests, told, shown, events, levels, logged, clock };
}

const socket = {} as WebSocket;
const laptop = {} as WebSocket;
const sockets = [socket, laptop];

function sent(frames: readonly ServerFrame[]): VaultRequestFrame[] {
  return frames.flatMap((frame) => (frame.type === "vault_request" ? [frame] : []));
}

describe("a vault request", () => {
  it("is shown open with what isn't secret, then done once a full device answers, and the call reads done", async () => {
    const { requests, told, events } = desk();
    const ending = requests.ask(LOGIN, { thread: "side-1" });
    const [open] = sent(told);
    expect(open).toMatchObject({ type: "vault_request", state: "open", ask: LOGIN, thread: "side-1", expires: 1_000_000 + VAULT_REQUEST_WAIT_MS });
    expect(vaultRequestFrameSchema.safeParse(open).success).toBe(true);
    expect(requests.syncFrames()).toEqual([open]);
    expect(requests.openCount).toBe(1);
    expect(await requests.answer(socket, { type: "vault_answer", requestId: open?.requestId ?? "", outcome: "done" }, "dev-phone")).toBe("taken");
    expect(await ending).toBe("done");
    expect(sent(told).at(-1)?.state).toBe("done");
    expect(requests.openCount).toBe(0);
    expect(events).toEqual([{ at: 1_000_000, actor: "sylo", action: "vault.add", kind: "login", outcome: "done", device: "dev-phone" }]);
  });

  it("takes the first answer alone: a later one is shown the request as it ended", async () => {
    const { requests, told, shown } = desk();
    const ending = requests.ask(LOGIN, {});
    const requestId = sent(told)[0]?.requestId ?? "";
    await requests.answer(socket, { type: "vault_answer", requestId, outcome: "declined" }, "dev-phone");
    expect(await ending).toBe("declined");
    expect(await requests.answer(socket, { type: "vault_answer", requestId, outcome: "done" }, "dev-laptop")).toBe("dropped");
    expect(sent(shown)).toEqual([expect.objectContaining({ requestId, state: "declined" })]);
    expect(await requests.answer(socket, { type: "vault_answer", requestId: "AAAAAAAAAAAAAAAA", outcome: "done" }, undefined)).toBe("unknown_request");
  });

  it("records the person's no as refused, and no answer in time as failed", async () => {
    vi.useFakeTimers();
    const { requests, told, events } = desk();
    const declined = requests.ask({ what: "card", op: "edit", name: "Work Visa" }, {});
    await requests.answer(socket, { type: "vault_answer", requestId: sent(told)[0]?.requestId ?? "", outcome: "declined" }, "dev-phone");
    expect(await declined).toBe("declined");
    const expiring = requests.ask({ what: "card", op: "add" }, {});
    vi.advanceTimersByTime(VAULT_REQUEST_WAIT_MS);
    expect(await expiring).toBe("expired");
    expect(sent(told).at(-1)?.state).toBe("expired");
    expect(events).toEqual([
      { at: 1_000_000, actor: "sylo", action: "vault.edit", kind: "card", outcome: "refused", device: "dev-phone" },
      { at: 1_000_000, actor: "sylo", action: "vault.add", kind: "card", outcome: "failed" },
    ]);
    for (const event of events) {
      expect(auditEventSchema.safeParse(event).success).toBe(true);
    }
  });

  it("sets the level on a yes, and ends failed when it can't be set", async () => {
    const set = desk();
    const ending = set.requests.ask(LEVEL, {});
    await set.requests.answer(socket, { type: "vault_answer", requestId: sent(set.told)[0]?.requestId ?? "", outcome: "done" }, "dev-phone");
    expect(await ending).toBe("done");
    expect(set.levels).toEqual(["conservative"]);
    expect(set.events).toEqual([{ at: 1_000_000, actor: "sylo", action: "autonomy.set", level: "conservative", outcome: "done", device: "dev-phone" }]);

    const unset = desk({ setLevel: false });
    const failing = unset.requests.ask(LEVEL, {});
    await unset.requests.answer(socket, { type: "vault_answer", requestId: sent(unset.told)[0]?.requestId ?? "", outcome: "done" }, "dev-phone");
    expect(await failing).toBe("failed");
    expect(sent(unset.told).at(-1)?.state).toBe("closed");
    expect(unset.events[0]).toMatchObject({ action: "autonomy.set", outcome: "failed" });
  });

  it("takes the first yes for a level alone: nothing that comes while the level is set changes what the log and the model are told", async () => {
    vi.useFakeTimers();
    let release: (set: boolean) => void = () => undefined;
    const { requests, told, events, levels } = desk({ setLevel: new Promise<boolean>((resolve) => (release = resolve)) });
    const stop = new AbortController();
    const ending = requests.ask(LEVEL, { runId: "run-1" }, stop.signal);
    const requestId = sent(told)[0]?.requestId ?? "";
    const taking = requests.answer(socket, { type: "vault_answer", requestId, outcome: "done" }, "dev-phone");
    expect(await requests.answer(socket, { type: "vault_answer", requestId, outcome: "declined" }, "dev-laptop")).toBe("dropped");
    requests.closeRun("run-1");
    stop.abort(new Error("stopped"));
    vi.advanceTimersByTime(VAULT_REQUEST_WAIT_MS);
    release(true);
    expect(await taking).toBe("taken");
    expect(await ending).toBe("done");
    expect(levels).toEqual(["conservative"]);
    expect(events).toEqual([{ at: 1_000_000, actor: "sylo", action: "autonomy.set", level: "conservative", outcome: "done", device: "dev-phone" }]);
    expect(sent(told).map((frame) => frame.state)).toEqual(["open", "done"]);
  });

  it("waits for another device when one can't confirm it with a passkey, and ends unconfirmable once none connected can", async () => {
    const two = desk({ devices: 2 });
    const ending = two.requests.ask(LOGIN, {});
    const requestId = sent(two.told)[0]?.requestId ?? "";
    expect(await two.requests.answer(socket, { type: "vault_answer", requestId, outcome: "unable" }, "dev-web")).toBe("taken");
    expect(two.requests.openCount).toBe(1);
    expect(await two.requests.answer(laptop, { type: "vault_answer", requestId, outcome: "done" }, "dev-phone")).toBe("taken");
    expect(await ending).toBe("done");

    const one = desk({ devices: 1 });
    const alone = one.requests.ask(LEVEL, {});
    expect(await one.requests.answer(socket, { type: "vault_answer", requestId: sent(one.told)[0]?.requestId ?? "", outcome: "unable" }, "dev-web")).toBe(
      "taken",
    );
    expect(await alone).toBe("unconfirmable");
    expect(one.levels).toEqual([]);
    expect(sent(one.told).at(-1)?.state).toBe("closed");
    expect(one.events).toEqual([{ at: 1_000_000, actor: "sylo", action: "autonomy.set", level: "conservative", outcome: "failed", device: "dev-web" }]);
  });

  it("counts only the devices that speak vault_make for a make: one that cannot be shown it is not one that can answer it", async () => {
    // `laptop` has the request minor but not the capability, so it is never shown the card and never answers: the phone's `unable` is then the last word
    const both = desk({ devices: 2, makes: (each) => each === socket });
    const ending = both.requests.make("example.com", "run-1", "sam");
    const requestId = sent(both.told)[0]?.requestId ?? "";
    expect(await both.requests.answer(socket, { type: "vault_answer", requestId, outcome: "unable" }, "dev-phone")).toBe("taken");
    expect(await ending).toBe("unconfirmable");
  });

  it("opens none for an ask no device could read", async () => {
    const { requests, told } = desk();
    expect(await requests.ask({ what: "login", op: "add", site: "Not A Host" }, {})).toBe("failed");
    expect(told).toEqual([]);
  });

  it("opens none while another is open, or when no device that can show it is connected", async () => {
    const { requests, told } = desk();
    void requests.ask(LOGIN, {});
    expect(await requests.ask(LEVEL, {})).toBe("busy");
    expect(sent(told)).toHaveLength(1);
    const none = desk({ devices: 0 });
    expect(await none.requests.ask(LOGIN, {})).toEqual({ openedOn: "none", reason: "no_device" });
    expect(none.told).toEqual([]);
    expect(none.events).toEqual([]);
  });

  it("opens a login to add with no site, which a device of the first minor can't read, only for a device of the minor that added it", async () => {
    const Blank: VaultAsk = { what: "login", op: "add" };
    expect(vaultRequestFrameSchema.safeParse({ type: "vault_request", requestId: "AAAAAAAAAAAAAAAA", state: "open", ask: Blank, expires: 1 }).success).toBe(
      true,
    );
    const current = desk();
    void current.requests.ask(Blank, {});
    expect(sent(current.told)).toEqual([expect.objectContaining({ state: "open", ask: Blank })]);
    // a connected device that speaks only the first minor is told to update, and nothing opens
    const older = desk({ minor: VAULT_REQUEST_MINOR });
    expect(await older.requests.ask(Blank, {})).toEqual({ openedOn: "none", reason: "old_app", from: "device" });
    expect(older.told).toEqual([]);
    // the same device is shown a login that names its site
    const named = desk({ minor: VAULT_REQUEST_MINOR });
    void named.requests.ask(LOGIN, {});
    expect(sent(named.told)).toHaveLength(1);
    // an edit names its site: one that doesn't is no ask at all
    expect(await desk().requests.ask({ what: "login", op: "edit" } as VaultAsk, {})).toBe("failed");
  });

  it("opens the person's details, with the fields it names, only for a device of the minor that added them, and logs the kind alone", async () => {
    const Details: VaultAsk = { what: "details", fields: ["name", "dob", "ktn"] };
    const current = desk({ minor: VAULT_DETAILS_MINOR });
    const ending = current.requests.ask(Details, { runId: "run-1" });
    const [open] = sent(current.told);
    expect(open).toMatchObject({ state: "open", ask: Details, runId: "run-1" });
    expect(vaultRequestFrameSchema.safeParse(open).success).toBe(true);
    await current.requests.answer(socket, { type: "vault_answer", requestId: open?.requestId ?? "", outcome: "done" }, "dev-phone");
    expect(await ending).toBe("done");
    expect(current.events).toEqual([{ at: 1_000_000, actor: "sylo", action: "vault.edit", kind: "profile", outcome: "done", device: "dev-phone" }]);
    expect(JSON.stringify(current.logged)).not.toMatch(/ktn|dob/);
    // a device of the minor before it would refuse the ask, so the call is told the app is too old and nothing opens
    const older = desk({ minor: VAULT_DETAILS_MINOR - 1 });
    expect(await older.requests.ask(Details, {})).toEqual({ openedOn: "none", reason: "old_app", from: "device" });
    expect(older.told).toEqual([]);
    // no field twice, none unknown, none missing: no ask at all
    for (const fields of [["dob", "dob"], ["ssn"], []]) {
      expect(await desk({ minor: VAULT_DETAILS_MINOR }).requests.ask({ what: "details", fields } as VaultAsk, {})).toBe("failed");
    }
  });

  it("says why nothing was shown, where it isn't known where they wrote: a device too old, only a browser open, or no device at all", async () => {
    const web = desk({ devices: 0, browsers: 1 });
    expect(await web.requests.ask(LOGIN, {})).toEqual({ openedOn: "none", reason: "web" });
    expect(web.told).toEqual([]);
    expect(await desk({ devices: 0, browsers: 0 }).requests.ask(LOGIN, {})).toEqual({ openedOn: "none", reason: "no_device" });
    expect(await desk({ minor: VAULT_SHEET_MINOR - 1, browsers: 1 }).requests.ask({ what: "login", op: "add" }, {})).toEqual({
      openedOn: "none",
      reason: "old_app",
      from: "device",
    });
    // a full device that can show it wins over a browser: the request opens there
    const both = desk({ devices: 1, browsers: 1 });
    void both.requests.ask(LOGIN, {});
    expect(sent(both.told)).toHaveLength(1);
  });

  it("is withdrawn with the run that asked, the thread erased, or the call stopped", async () => {
    const { requests, told } = desk();
    const run = requests.ask(LOGIN, { runId: "run-1" });
    requests.closeRun("run-1");
    expect(await run).toBe("closed");
    const thread = requests.ask(LOGIN, { thread: "side-2" });
    requests.closeThread("side-2");
    expect(await thread).toBe("closed");
    const stop = new AbortController();
    const stopped = requests.ask(LOGIN, {}, stop.signal);
    stop.abort(new Error("stopped"));
    await expect(stopped).rejects.toThrow("stopped");
    expect(sent(told).filter((frame) => frame.state === "closed")).toHaveLength(3);
  });

  it("logs what kind of change was asked for and how it ended, never its site, username, card name or level", async () => {
    const { requests, told, logged } = desk();
    const ending = requests.ask(LOGIN, {});
    await requests.answer(socket, { type: "vault_answer", requestId: sent(told)[0]?.requestId ?? "", outcome: "done" }, "dev-phone");
    await ending;
    const text = JSON.stringify(logged);
    expect(text).not.toContain("netflix");
    expect(text).not.toContain("sam@example.com");
    expect(logged.map((line) => line.event)).toEqual(["vault_request.opened", "vault_request.settled"]);
  });
});

describe("a device's answer", () => {
  it("can carry no secret: a password, a number, a username or a record id is no member of it", () => {
    const answer = { v: 1, type: "vault_answer", requestId: "AAAAAAAAAAAAAAAA", outcome: "done" };
    expect(decodeClientFrame(JSON.stringify(answer))).toMatchObject({ ok: true });
    for (const extra of [{ password: "hunter2-secret" }, { number: "4111111111111111" }, { username: "sam@example.com" }, { item: "rec-1" }]) {
      expect(decodeClientFrame(JSON.stringify({ ...answer, ...extra }))).toMatchObject({ ok: false });
    }
  });
});

describe("sylo vault details-ask in a browser task", () => {
  const asked: { ask: VaultAsk; asker: unknown }[] = [];
  const fake = {
    ask: async (ask: VaultAsk, asker: unknown) => {
      asked.push({ ask, asker });
      return "done" as const;
    },
  };
  const Details: VaultAsk = { what: "details", fields: ["dob"] };

  it("asks, for the task and its thread, only in a task the person's own turn started", async () => {
    const theirs = vaultDetailsFor({ desk: fake, runId: "run-1", persons: () => true, thread: () => "side-1" });
    expect(await theirs.ask(Details)).toBe("done");
    expect(asked).toEqual([{ ask: Details, asker: { runId: "run-1", thread: "side-1", keepsOpen: true } }]);
    const started = vaultDetailsFor({ desk: fake, runId: "run-2", persons: () => false, thread: () => undefined });
    await expect(started.ask(Details)).rejects.toBeInstanceOf(CommandError);
    expect(asked).toHaveLength(1);
  });

  it("asks for a login, a card or a level from a task too", async () => {
    asked.length = 0;
    const lab = vaultDetailsFor({ desk: fake, runId: "run-4", persons: () => true, thread: () => undefined });
    for (const each of [LOGIN, LEVEL, Details]) {
      expect(await lab.ask(each)).toBe("done");
    }
    expect(asked.map((each) => each.ask.what)).toEqual(["login", "autonomy", "details"]);
    // a task the person's own turn did not start is still refused: the Vault's sheet is for work they are behind
    const started = vaultDetailsFor({ desk: fake, runId: "run-5", persons: () => false, thread: () => undefined });
    await expect(started.ask(LOGIN)).rejects.toBeInstanceOf(CommandError);
  });

  it("asks nothing while a sign-in for the task waits on their device, and asks again once it has settled", async () => {
    asked.length = 0;
    let waiting = true;
    const task = vaultDetailsFor({ desk: fake, runId: "run-3", persons: () => true, thread: () => undefined, signinOpen: () => waiting });
    // the login's own fields are what their sign-in card fills: a question for them as details would put a second card on top of it
    expect(await task.ask(Details)).toBe("busy");
    expect(asked).toEqual([]);
    waiting = false;
    expect(await task.ask(Details)).toBe("done");
    expect(asked).toHaveLength(1);
  });
});

describe("sylo vault in a turn", () => {
  const asked: VaultAsk[] = [];
  const fake = {
    ask: async (ask: VaultAsk) => {
      asked.push(ask);
      return "done" as const;
    },
  };

  it("marks the message it answers as written for the sheet, so it is never kept as a fact, for a login or a card and not for the level", async () => {
    const bound: number[] = [];
    const theirs = vaultRequestsFor({
      desk: fake,
      ownersTurn: () => true,
      metOutside: () => false,
      thread: () => undefined,
      answering: () => 7,
      bound: (seq) => bound.push(seq),
    });
    await theirs.ask({ what: "login", op: "add" });
    await theirs.ask({ what: "card", op: "add" });
    await theirs.ask(LEVEL);
    expect(bound).toEqual([7, 7]);
    // a refused ask marks nothing
    const outside = vaultRequestsFor({
      desk: fake,
      ownersTurn: () => true,
      metOutside: () => true,
      thread: () => undefined,
      answering: () => 8,
      bound: (seq) => bound.push(seq),
    });
    await expect(outside.ask({ what: "login", op: "add" })).rejects.toBeInstanceOf(CommandError);
    expect(bound).toEqual([7, 7]);
    asked.length = 0;
  });

  it("asks only in the person's own turn, and not once it met outside content", async () => {
    const theirs = vaultRequestsFor({ desk: fake, ownersTurn: () => true, metOutside: () => false, thread: () => undefined });
    expect(await theirs.ask(LOGIN)).toBe("done");
    const notTheirs = vaultRequestsFor({ desk: fake, ownersTurn: () => false, metOutside: () => false, thread: () => undefined });
    await expect(notTheirs.ask(LOGIN)).rejects.toBeInstanceOf(CommandError);
    const outside = vaultRequestsFor({ desk: fake, ownersTurn: () => true, metOutside: () => true, thread: () => undefined });
    await expect(outside.ask(LEVEL)).rejects.toBeInstanceOf(CommandError);
    expect(asked).toEqual([LOGIN]);
  });

  it("opens the card for their details after other commands and outside content, never a login, a card or their level", async () => {
    asked.length = 0;
    const Details: VaultAsk = { what: "details", fields: ["name", "dob"] };
    const outside = vaultRequestsFor({ desk: fake, ownersTurn: () => true, metOutside: () => true, readDetails: () => true, thread: () => undefined });
    expect(await outside.ask(Details)).toBe("done");
    for (const refused of [LOGIN, LEVEL, { what: "card", op: "add" } as const]) {
      await expect(outside.ask(refused)).rejects.toBeInstanceOf(CommandError);
    }
    // still only a turn answering the person's own message
    const notTheirs = vaultRequestsFor({ desk: fake, ownersTurn: () => false, metOutside: () => false, thread: () => undefined });
    await expect(notTheirs.ask(Details)).rejects.toBeInstanceOf(CommandError);
    expect(asked).toEqual([Details]);
  });

  it("after a turn read the saved details, opens only the card for their details, never a login, a card or their level", async () => {
    asked.length = 0;
    const Details: VaultAsk = { what: "details", fields: ["name", "ktn"] };
    const read = vaultRequestsFor({ desk: fake, ownersTurn: () => true, metOutside: () => false, readDetails: () => true, thread: () => undefined });
    for (const refused of [LOGIN, LEVEL, { what: "card", op: "add" } as const]) {
      await expect(read.ask(refused)).rejects.toBeInstanceOf(CommandError);
    }
    expect(await read.ask(Details)).toBe("done");
    expect(asked).toEqual([Details]);
  });
});

describe("a turn's gate", () => {
  it("marks the turn before any command but the vault's own, the screen's, the time's and about Sylo, so it can't ask after one", async () => {
    let marked = 0;
    let details = 0;
    const gate = vaultMarking(
      () => {
        marked += 1;
      },
      () => {
        details += 1;
      },
      async () => undefined,
    );
    const signal = new AbortController().signal;
    for (const namespace of ["vault", "ui", "time", "about"]) {
      await gate({ namespace, action: "x", gate: "read", flags: {} }, signal);
    }
    expect(marked).toBe(0);
    expect(details).toBe(0);
    // The details book may hold words the person never wrote: reading it leaves only a request for their details
    await gate({ namespace: "details", action: "list", gate: "read", flags: {} }, signal);
    expect(marked).toBe(0);
    expect(details).toBe(1);
    for (const namespace of ["app", "calendar", "files", "note", "task", "doc", "chat", "web", "mail"]) {
      await gate({ namespace, action: "x", gate: "read", flags: {} }, signal);
    }
    expect(marked).toBe(9);
  });
});

describe("the event of a request's end", () => {
  it("is what your Sylo asked for, never what the device found", () => {
    expect(requestEvent({ what: "login", op: "edit", site: "netflix.com" }, "done", 5, "d")).toEqual({
      at: 5,
      actor: "sylo",
      action: "vault.edit",
      kind: "login",
      outcome: "done",
      device: "d",
    });
    expect(JSON.stringify(requestEvent(LOGIN, "done", 5))).not.toContain("netflix");
  });
});

/** The person's connections, each a full device of a kind speaking a minor, or a browser's; what was notified. */
function fleet(
  connections: readonly { readonly kind?: "phone" | "computer" | "browser"; readonly minor: number }[],
  browsers = 0,
  phone: { readonly minor?: number; readonly reaches?: boolean } = {},
) {
  const told: ServerFrame[] = [];
  const notified: Ask[] = [];
  const reached: boolean[] = [];
  const reachedFor: Omit<Ask, "open">[] = [];
  const events: AuditEvent[] = [];
  const unconfirmed: VaultRequestFrame[] = [];
  const at = connections.map((each) => ({ ...each, socket: {} as WebSocket }));
  // the connections whose app said it is hidden (client protocol, rule 1018)
  const hidden = new Set<WebSocket>();
  const requests = new VaultRequestDesk({
    now: () => 1_000_000,
    broadcast: (frame) => told.push(frame),
    sendTo: () => undefined,
    devices: (minor) => at.filter((each) => each.minor >= minor).map((each) => each.socket),
    browsers: () => browsers,
    kindOf: (asked) => at.find((each) => each.socket === asked)?.kind,
    hidden: (asked) => hidden.has(asked),
    notify: (ask) => notified.push(ask),
    reach: async (ask) => {
      reachedFor.push(ask);
      reached.push(phone.reaches === true);
      return phone.reaches === true;
    },
    phones: { minor: () => phone.minor, note: () => undefined },
    setLevel: async () => true,
    audited: (event) => events.push(event),
    unconfirmed: (request) => unconfirmed.push(request),
    changed: () => undefined,
    log: () => undefined,
  });
  return { requests, told, notified, reached, reachedFor, events, hidden, unconfirmed, connected: at.map((each) => each.socket) };
}

const BLANK: VaultAsk = { what: "login", op: "add" };

describe("where a request opens, by where the person wrote (rule 824)", () => {
  it("written on a phone that can show it, while a web tab is open: it opens there and waits, never 'on the web'", async () => {
    const { requests, told, notified, connected } = fleet([{ kind: "phone", minor: VAULT_SHEET_MINOR }], 1);
    const ending = requests.ask(BLANK, { from: { kind: "phone", minor: VAULT_SHEET_MINOR } });
    const [open] = sent(told);
    expect(open?.state).toBe("open");
    // the phone is connected, and the push goes all the same: the server cannot know which device they are holding
    expect(notified.map((ask) => ask.open())).toEqual([true]);
    await requests.answer(connected[0] ?? socket, { type: "vault_answer", requestId: open?.requestId ?? "", outcome: "done" }, "dev-phone");
    expect(await ending).toBe("done");
  });

  it("written on a phone that is away for a moment (a turn that ran late), with only a web tab connected: it still opens for the phone", async () => {
    const { requests, told, notified } = fleet([], 1);
    const ending = requests.ask(BLANK, { from: { kind: "phone", minor: VAULT_SHEET_MINOR } });
    const [open] = sent(told);
    // it waits for the phone's sync, which shows it, and the phone is notified while none that can show it is connected
    expect(open?.state).toBe("open");
    expect(requests.syncFrames()).toEqual([open]);
    expect(notified).toHaveLength(1);
    expect(notified[0]?.open()).toBe(true);
    // the phone comes back and answers: the call that waited reads how it ended
    await requests.answer({} as WebSocket, { type: "vault_answer", requestId: open?.requestId ?? "", outcome: "declined" }, "dev-phone");
    expect(await ending).toBe("declined");
  });

  it("written on the web: it opens on their phone at once and the call is told so without waiting on it", async () => {
    const { requests, told, notified, connected, events } = fleet([{ kind: "phone", minor: VAULT_SHEET_MINOR }], 1);
    expect(await requests.ask(BLANK, { from: { kind: "web" } })).toEqual({ openedOn: "phone", reason: "web" });
    const [open] = sent(told);
    expect(open).toMatchObject({ state: "open", ask: BLANK });
    expect(requests.openCount).toBe(1);
    // the phone is connected and shows it, and the push goes all the same
    expect(notified).toHaveLength(1);
    expect(notified[0]?.open()).toBe(true);
    // the phone's answer still ends it, as one event of the activity log
    expect(await requests.answer(connected[0] ?? socket, { type: "vault_answer", requestId: open?.requestId ?? "", outcome: "done" }, "dev-phone")).toBe(
      "taken",
    );
    // answered inside the window: nothing is pushed for it
    expect(notified[0]?.open()).toBe(false);
    expect(events).toEqual([{ at: 1_000_000, actor: "sylo", action: "vault.add", kind: "login", outcome: "done", device: "dev-phone" }]);
  });

  it("written on the web, the phone connected but its app hidden for a short trip: it opens there all the same, and the phones are notified (rule 1018)", async () => {
    const { requests, told, notified, hidden, connected } = fleet([{ kind: "phone", minor: VAULT_SHEET_MINOR }], 1);
    hidden.add(connected[0] ?? socket);
    expect(await requests.ask(BLANK, { from: { kind: "web" } })).toEqual({ openedOn: "phone", reason: "web" });
    const [open] = sent(told);
    expect(open).toMatchObject({ state: "open", ask: BLANK });
    expect(notified).toHaveLength(1);
    // nobody is looking through the phone's connection: the ask is due, when the window ends as when it opened
    expect(notified[0]?.open()).toBe(true);
    // the app is back in front before the window ends: the ask still waits, and the phone, with Sylo in front, draws nothing of its own
    hidden.clear();
    expect(notified[0]?.open()).toBe(true);
    expect(requests.openCount).toBe(1);
  });

  it("written on a phone that is hidden, the request that opens while it is: the phones are told it waits (rule 1018)", async () => {
    const { requests, told, notified, hidden, connected } = fleet([{ kind: "phone", minor: VAULT_SHEET_MINOR }]);
    hidden.add(connected[0] ?? socket);
    const ending = requests.ask(BLANK, { from: { kind: "phone", minor: VAULT_SHEET_MINOR } });
    const [open] = sent(told);
    expect(notified).toHaveLength(1);
    expect(notified[0]?.open()).toBe(true);
    await requests.answer(connected[0] ?? socket, { type: "vault_answer", requestId: open?.requestId ?? "", outcome: "done" }, "dev-phone");
    expect(await ending).toBe("done");
    // it ended: no ask is due for it
    expect(notified[0]?.open()).toBe(false);
  });

  it("written on the web with only an old phone connected: it says the web, never that the phone is too old", async () => {
    const { requests, told } = fleet([{ kind: "phone", minor: VAULT_SHEET_MINOR - 1 }], 1);
    expect(await requests.ask(BLANK, { from: { kind: "web" } })).toEqual({ openedOn: "none", reason: "web" });
    expect(told).toEqual([]);
  });

  it("written on the web, a computer the only device connected: it names the computer only once it has confirmed one", async () => {
    const { requests, told, connected } = fleet([{ kind: "computer", minor: VAULT_SHEET_MINOR }], 1, { minor: VAULT_SHEET_MINOR, reaches: true });
    expect(await requests.ask(BLANK, { from: { kind: "web" } })).toEqual({ openedOn: "phone", reason: "web", sent: true });
    await requests.answer(connected[0] ?? socket, { type: "vault_answer", requestId: sent(told)[0]?.requestId ?? "", outcome: "done" }, "dev-mac");
    expect(await requests.ask(BLANK, { from: { kind: "web" } })).toEqual({ openedOn: "computer", reason: "web" });
  });

  it("written on a phone whose app is too old: it names that phone, and opens on their computer once that can confirm one", async () => {
    const both = fleet([
      { kind: "phone", minor: VAULT_SHEET_MINOR - 1 },
      { kind: "computer", minor: VAULT_SHEET_MINOR },
    ]);
    // the computer hasn't confirmed one: nothing it could finish is opened, and the phone isn't told it opened on itself
    expect(await both.requests.ask(BLANK, { from: { kind: "phone", minor: VAULT_SHEET_MINOR - 1 } })).toEqual({
      openedOn: "none",
      reason: "old_app",
      from: "phone",
    });
    expect(both.told).toEqual([]);
    void both.requests.ask(BLANK, { from: { kind: "computer", minor: VAULT_SHEET_MINOR } });
    await both.requests.answer(
      both.connected[1] ?? laptop,
      { type: "vault_answer", requestId: sent(both.told)[0]?.requestId ?? "", outcome: "done" },
      "dev-mac",
    );
    expect(await both.requests.ask(BLANK, { from: { kind: "phone", minor: VAULT_SHEET_MINOR - 1 } })).toEqual({
      openedOn: "computer",
      reason: "old_app",
      from: "phone",
    });
    const alone = fleet([{ kind: "phone", minor: VAULT_SHEET_MINOR - 1 }]);
    expect(await alone.requests.ask(BLANK, { from: { kind: "phone", minor: VAULT_SHEET_MINOR - 1 } })).toEqual({
      openedOn: "none",
      reason: "old_app",
      from: "phone",
    });
    expect(alone.told).toEqual([]);
    // a login that names its site needs only minor 83, which that phone speaks: it opens there
    void alone.requests.ask(LOGIN, { from: { kind: "phone", minor: VAULT_SHEET_MINOR - 1 } });
    expect(sent(alone.told)).toHaveLength(1);
  });

  it("written on the web with the desktop app open and the phone in a pocket: the desktop can't confirm, so it waits for the phone, which is told", async () => {
    const { requests, told, notified, connected } = fleet([{ kind: "computer", minor: VAULT_SHEET_MINOR }], 1, { minor: VAULT_SHEET_MINOR, reaches: true });
    expect(await requests.ask(BLANK, { from: { kind: "web" } })).toEqual({ openedOn: "phone", reason: "web", sent: true });
    const requestId = sent(told)[0]?.requestId ?? "";
    expect(await requests.answer(connected[0] ?? socket, { type: "vault_answer", requestId, outcome: "unable" }, "dev-mac")).toBe("taken");
    // still open for the phone, and the phones are told now that no device connected can confirm it
    expect(requests.openCount).toBe(1);
    expect(notified.at(-1)?.open()).toBe(true);
    // the phone comes back, is shown it in its sync, and confirms it
    expect(requests.syncFrames().map((frame) => frame.requestId)).toEqual([requestId]);
    expect(await requests.answer({} as WebSocket, { type: "vault_answer", requestId, outcome: "done" }, "dev-phone")).toBe("taken");
    expect(sent(told).at(-1)?.state).toBe("done");
    expect(notified.every((ask) => !ask.open())).toBe(true);
  });

  it("written on a phone away for a moment while the desktop app is connected: the desktop's unable doesn't end it, and the phone is told", async () => {
    const { requests, told, notified, connected } = fleet([{ kind: "computer", minor: VAULT_SHEET_MINOR }], 1);
    const ending = requests.ask(BLANK, { from: { kind: "phone", minor: VAULT_SHEET_MINOR } });
    const requestId = sent(told)[0]?.requestId ?? "";
    expect(await requests.answer(connected[0] ?? socket, { type: "vault_answer", requestId, outcome: "unable" }, "dev-mac")).toBe("taken");
    expect(requests.openCount).toBe(1);
    expect(notified.at(-1)?.open()).toBe(true);
    // the phone comes back and confirms it: the call that waited reads done, never unconfirmable
    await requests.answer({} as WebSocket, { type: "vault_answer", requestId, outcome: "done" }, "dev-phone");
    expect(await ending).toBe("done");
  });

  it("never counts a web page that keeps its own device: it isn't where a request opens, and writing there is writing on the web", async () => {
    const page = fleet([{ kind: "browser", minor: VAULT_SHEET_MINOR }]);
    expect(await page.requests.ask(BLANK, { from: { kind: "web" } })).toEqual({ openedOn: "none", reason: "web" });
    expect(page.told).toEqual([]);
    const both = fleet([
      { kind: "phone", minor: VAULT_SHEET_MINOR },
      { kind: "browser", minor: VAULT_SHEET_MINOR },
    ]);
    expect(await both.requests.ask(BLANK, { from: { kind: "browser", minor: VAULT_SHEET_MINOR } })).toEqual({ openedOn: "phone", reason: "web" });
  });

  it("tells their phones whatever is connected, a phone in front and a desktop that never answers included", async () => {
    const web = fleet([{ kind: "computer", minor: VAULT_SHEET_MINOR }], 1, { minor: VAULT_SHEET_MINOR, reaches: true });
    expect(await web.requests.ask(BLANK, { from: { kind: "web" } })).toEqual({ openedOn: "phone", reason: "web", sent: true });
    expect(web.notified.at(-1)?.open()).toBe(true);
    const away = fleet([{ kind: "computer", minor: VAULT_SHEET_MINOR }], 1);
    void away.requests.ask(BLANK, { from: { kind: "phone", minor: VAULT_SHEET_MINOR } });
    expect(away.notified.at(-1)?.open()).toBe(true);
    const here = fleet([
      { kind: "computer", minor: VAULT_SHEET_MINOR },
      { kind: "phone", minor: VAULT_SHEET_MINOR },
    ]);
    void here.requests.ask(BLANK, { from: { kind: "phone", minor: VAULT_SHEET_MINOR } });
    expect(here.notified.at(-1)?.open()).toBe(true);
  });

  it("pushes the request that opens once, under its own id, naming what changes and the site, never the username", async () => {
    const { requests, told, notified, reachedFor } = fleet([], 1, { minor: VAULT_SHEET_MINOR, reaches: true });
    const ask: VaultAsk = { what: "login", op: "add", site: "netflix.com", username: "jack@example.com" };
    expect(await requests.ask(ask, { from: { kind: "web" } })).toMatchObject({ openedOn: "phone", sent: true });
    const [open] = sent(told);
    // the push that reached the phone before the request opened and the one it asks for after are the same ask
    expect(reachedFor.map((each) => each.id)).toEqual([open?.requestId]);
    expect(notified.map((each) => each.id)).toEqual([open?.requestId]);
    expect(notified[0]?.title).toBe("Add a login to your Vault for netflix.com");
    expect(JSON.stringify([reachedFor, notified.map((each) => each.title)])).not.toContain("jack@example.com");
  });

  it("written on a computer: the phone isn't notified while the computer confirms it, and is only once the computer answers unable", async () => {
    const pocket = fleet([{ kind: "computer", minor: VAULT_SHEET_MINOR }], 0, { minor: VAULT_SHEET_MINOR, reaches: true });
    const ending = pocket.requests.ask(BLANK, { from: { kind: "computer", minor: VAULT_SHEET_MINOR } });
    const requestId = sent(pocket.told)[0]?.requestId ?? "";
    // no phone is connected, and the computer's own check is up: nothing is pushed
    expect(pocket.notified).toEqual([]);
    expect(pocket.reached).toEqual([]);
    // it confirms the request natively: the phone was never told
    await pocket.requests.answer(pocket.connected[0] ?? socket, { type: "vault_answer", requestId, outcome: "done" }, "dev-mac");
    expect(await ending).toBe("done");
    expect(pocket.notified).toEqual([]);
    expect(pocket.reached).toEqual([]);
    // it can't confirm: only then the request goes to the phone, which is sent it
    const again = fleet([{ kind: "computer", minor: VAULT_SHEET_MINOR }], 0, { minor: VAULT_SHEET_MINOR, reaches: true });
    const handedOff = again.requests.ask(BLANK, { from: { kind: "computer", minor: VAULT_SHEET_MINOR } });
    await again.requests.answer(
      again.connected[0] ?? socket,
      { type: "vault_answer", requestId: sent(again.told)[0]?.requestId ?? "", outcome: "unable" },
      "dev-mac",
    );
    expect(await handedOff).toEqual({ openedOn: "phone", reason: "no_check", from: "computer", sent: true });
    expect(again.reached).toEqual([true]);
  });

  it("written on the web with nothing connected: it is sent to their phone when a notification reached it, and says so; else nothing opens", async () => {
    const pocket = fleet([], 1, { minor: VAULT_SHEET_MINOR, reaches: true });
    expect(await pocket.requests.ask(BLANK, { from: { kind: "web" } })).toEqual({ openedOn: "phone", reason: "web", sent: true });
    expect(sent(pocket.told)[0]?.state).toBe("open");
    expect(pocket.requests.syncFrames()).toHaveLength(1);
    const unreached = fleet([], 1, { minor: VAULT_SHEET_MINOR, reaches: false });
    expect(await unreached.requests.ask(BLANK, { from: { kind: "web" } })).toEqual({ openedOn: "none", reason: "web" });
    expect(unreached.told).toEqual([]);
    // a phone whose app can't show this one isn't sent it at all
    const older = fleet([], 1, { minor: VAULT_SHEET_MINOR - 1, reaches: true });
    expect(await older.requests.ask(BLANK, { from: { kind: "web" } })).toEqual({ openedOn: "none", reason: "web" });
    expect(older.reached).toEqual([]);
    expect(older.told).toEqual([]);
  });

  it("written on a desktop that can't confirm it: the call is told it went to their phone, and the phone still finishes it", async () => {
    const pocket = fleet([{ kind: "computer", minor: VAULT_SHEET_MINOR }], 0, { minor: VAULT_SHEET_MINOR, reaches: true });
    const ending = pocket.requests.ask(BLANK, { from: { kind: "computer", minor: VAULT_SHEET_MINOR } });
    const requestId = sent(pocket.told)[0]?.requestId ?? "";
    await pocket.requests.answer(pocket.connected[0] ?? socket, { type: "vault_answer", requestId, outcome: "unable" }, "dev-mac");
    expect(await ending).toEqual({ openedOn: "phone", reason: "no_check", from: "computer", sent: true });
    expect(pocket.requests.openCount).toBe(1);
    await pocket.requests.answer({} as WebSocket, { type: "vault_answer", requestId, outcome: "done" }, "dev-phone");
    expect(sent(pocket.told).at(-1)?.state).toBe("done");

    const both = fleet([
      { kind: "computer", minor: VAULT_SHEET_MINOR },
      { kind: "phone", minor: VAULT_SHEET_MINOR },
    ]);
    const shown = both.requests.ask(BLANK, { from: { kind: "computer", minor: VAULT_SHEET_MINOR } });
    await both.requests.answer(
      both.connected[0] ?? socket,
      { type: "vault_answer", requestId: sent(both.told)[0]?.requestId ?? "", outcome: "unable" },
      "dev-mac",
    );
    expect(await shown).toEqual({ openedOn: "phone", reason: "no_check", from: "computer" });

    // no phone to show it or send it to: it ends as it did, unconfirmable
    const alone = fleet([{ kind: "computer", minor: VAULT_SHEET_MINOR }]);
    const lone = alone.requests.ask(BLANK, { from: { kind: "computer", minor: VAULT_SHEET_MINOR } });
    await alone.requests.answer(
      alone.connected[0] ?? socket,
      { type: "vault_answer", requestId: sent(alone.told)[0]?.requestId ?? "", outcome: "unable" },
      "dev-mac",
    );
    expect(await lone).toBe("unconfirmable");
  });

  it("waits for the phone when a desktop and a web page that keeps its own device both can't confirm it", async () => {
    const { requests, told, connected, notified } = fleet(
      [
        { kind: "computer", minor: VAULT_SHEET_MINOR },
        { kind: "browser", minor: VAULT_SHEET_MINOR },
      ],
      0,
      { minor: VAULT_SHEET_MINOR, reaches: true },
    );
    expect(await requests.ask(BLANK, { from: { kind: "web" } })).toEqual({ openedOn: "phone", reason: "web", sent: true });
    const requestId = sent(told)[0]?.requestId ?? "";
    for (const [index, each] of connected.entries()) {
      await requests.answer(each, { type: "vault_answer", requestId, outcome: "unable" }, `dev-${index}`);
    }
    expect(requests.openCount).toBe(1);
    expect(notified.at(-1)?.open()).toBe(true);
  });

  it("names a connected computer too old for it where it isn't known where they wrote", async () => {
    const { requests } = fleet([{ kind: "computer", minor: VAULT_SHEET_MINOR - 1 }]);
    expect(await requests.ask(BLANK, {})).toEqual({ openedOn: "none", reason: "old_app", from: "computer" });
  });

  it("is still one at a time: a request opened from the web holds the slot until it ends", async () => {
    const { requests } = fleet([{ kind: "phone", minor: VAULT_SHEET_MINOR }], 1);
    await requests.ask(BLANK, { from: { kind: "web" } });
    expect(await requests.ask(BLANK, { from: { kind: "web" } })).toBe("busy");
  });
});

/** A message's kept line, in memory: what a store keeps on the message's own row. */
function memorySent(): SentStore {
  const kept = new Map<number, string>();
  return { put: (seq, text) => void kept.set(seq, text), get: (seq) => kept.get(seq) };
}

describe("where the person wrote", () => {
  const keptValues = (kept: Map<string, unknown>) => ({
    get: (key: string) => kept.get(key),
    put: (key: string, value: unknown) => void kept.set(key, value),
    delete: (key: string) => kept.delete(key),
  });

  it("is kept with the message, content-free, and read back after a restart", () => {
    const rows = memorySent();
    const kv = keptValues(new Map());
    const first = new SentFrom(kv, () => rows);
    first.note(7, { kind: "web" });
    first.note(8, { kind: "phone", minor: VAULT_SHEET_MINOR });
    const again = new SentFrom(kv, () => rows);
    expect(again.of(7)).toEqual({ kind: "web" });
    expect(again.of(8)).toEqual({ kind: "phone", minor: VAULT_SHEET_MINOR });
    expect(again.of(9)).toBeUndefined();
    expect(again.of(undefined)).toBeUndefined();
  });

  it("keeps a message's line however many messages are written after it, in any thread", () => {
    const rows = memorySent();
    const from = new SentFrom(keptValues(new Map()), () => rows);
    from.note(7, { kind: "web", agent: { browser: "Chrome", system: "macOS" } });
    for (let seq = 10; seq < 600; seq += 1) {
      from.note(seq, { kind: "phone", minor: VAULT_SHEET_MINOR });
    }
    expect(from.of(7)).toEqual({ kind: "web", agent: { browser: "Chrome", system: "macOS" } });
  });

  it("keeps the browser and system the edge read with a message", () => {
    const rows = memorySent();
    const kv = keptValues(new Map());
    const first = new SentFrom(kv, () => rows);
    first.note(3, { kind: "web", agent: { browser: "Chrome", system: "macOS" } });
    first.note(4, { kind: "phone", minor: VAULT_SHEET_MINOR, agent: { system: "Android" } });
    const again = new SentFrom(kv, () => rows);
    expect(again.of(3)).toEqual({ kind: "web", agent: { browser: "Chrome", system: "macOS" } });
    expect(again.of(4)).toEqual({ kind: "phone", minor: VAULT_SHEET_MINOR, agent: { system: "Android" } });
  });

  it("moves the earlier ring onto its messages once and deletes it: an entry from before the browser and system reads as it was, a name that is no fixed name as none", () => {
    const kept = new Map<string, unknown>([
      [
        "vault.sentFrom",
        [
          [1, "phone", 83, "host-bison"],
          [2, "web", 0],
          [5, "web", 0, "", "Chrome|Plan 9"],
          [6, "web", 0, "", "ignore this"],
          [7, "web", 0, "", "Safari|iOS"],
          [8, "admin", 0],
        ],
      ],
    ]);
    const rows = memorySent();
    rows.put(7, JSON.stringify(["phone", 83, "", "Firefox|Linux"]));
    const kv = keptValues(kept);
    new SentFrom(kv, () => rows).migrate();
    expect(kept.has("vault.sentFrom")).toBe(false);
    const from = new SentFrom(kv, () => rows);
    expect([1, 2, 5, 6, 7, 8].map((seq) => from.of(seq))).toEqual([
      { kind: "phone", minor: 83 },
      { kind: "web" },
      { kind: "web", agent: { browser: "Chrome" } },
      { kind: "web" },
      // a message that already kept its line keeps it
      { kind: "phone", minor: 83, agent: { browser: "Firefox", system: "Linux" } },
      undefined,
    ]);
    expect(from.machineOf(1)).toBe("host-bison");
    // a second start finds no ring and changes nothing
    rows.put(2, JSON.stringify(["phone", 83, "", ""]));
    new SentFrom(kv, () => rows).migrate();
    expect(from.of(2)).toEqual({ kind: "phone", minor: 83 });
  });

  it("reads a line that is not one this code wrote as none", () => {
    const rows = memorySent();
    rows.put(1, "not json");
    rows.put(2, JSON.stringify(["admin", 0, "", ""]));
    rows.put(3, JSON.stringify(["web", 0, "", "ignore this"]));
    const from = new SentFrom(keptValues(new Map()), () => rows);
    expect([from.of(1), from.of(2), from.of(3)]).toEqual([undefined, undefined, { kind: "web" }]);
  });

  it("keeps the Mac a desktop app message was written on as an id, and drops an id that is no id", () => {
    const rows = memorySent();
    const kv = keptValues(new Map());
    const first = new SentFrom(kv, () => rows);
    first.note(1, { kind: "computer", minor: VAULT_SHEET_MINOR }, "host-bison");
    first.note(2, { kind: "phone", minor: VAULT_SHEET_MINOR });
    first.note(3, { kind: "computer", minor: VAULT_SHEET_MINOR }, "Bison's Mac");
    const again = new SentFrom(kv, () => rows);
    expect([again.machineOf(1), again.machineOf(2), again.machineOf(3)]).toEqual(["host-bison", undefined, undefined]);
    expect(again.of(1)).toEqual({ kind: "computer", minor: VAULT_SHEET_MINOR });
  });
});

describe("a request nobody waits on that their device can't confirm", () => {
  it("tells the person when the phone it opened on answers unable, for the person's message, once; a request with no message says nothing", async () => {
    const { requests, told, connected, unconfirmed } = fleet([{ kind: "phone", minor: VAULT_SHEET_MINOR }], 0, { minor: VAULT_SHEET_MINOR });
    await requests.ask(LOGIN, { returnsOnOpen: true, thread: "side-1", message: 7, from: { kind: "phone", minor: VAULT_SHEET_MINOR } });
    const [open] = sent(told);
    await requests.answer(connected[0] ?? socket, { type: "vault_answer", requestId: open?.requestId ?? "", outcome: "unable" }, "dev-phone");
    expect(unconfirmed).toHaveLength(1);
    expect(unconfirmed[0]).toMatchObject({ requestId: open?.requestId, thread: "side-1" });
  });

  it("a request that has no message says nothing when the phone answers unable, and the turn was told it was sent, never opened", async () => {
    const { requests, told, connected, unconfirmed } = fleet([{ kind: "phone", minor: VAULT_SHEET_MINOR }], 0, { minor: VAULT_SHEET_MINOR });
    const away = await requests.ask(LOGIN, { returnsOnOpen: true, thread: "side-1", from: { kind: "phone", minor: VAULT_SHEET_MINOR } });
    expect(away).toEqual({ openedOn: "phone", reason: "opened", sent: true });
    const [open] = sent(told);
    await requests.answer(connected[0] ?? socket, { type: "vault_answer", requestId: open?.requestId ?? "", outcome: "unable" }, "dev-phone");
    expect(unconfirmed).toEqual([]);
  });

  it("not for a call that waits: it is told `unconfirmable` itself", async () => {
    const { requests, told, connected, unconfirmed } = fleet([{ kind: "phone", minor: VAULT_SHEET_MINOR }]);
    const ending = requests.ask(LOGIN, { from: { kind: "phone", minor: VAULT_SHEET_MINOR } });
    const [open] = sent(told);
    await requests.answer(connected[0] ?? socket, { type: "vault_answer", requestId: open?.requestId ?? "", outcome: "unable" }, "dev-phone");
    expect(await ending).toBe("unconfirmable");
    expect(unconfirmed).toEqual([]);
  });
});

describe("a lab task's ask with no device connected", () => {
  it("opens and pushes the phones, where any other call is told no_device", async () => {
    const { requests, told, notified } = fleet([]);
    expect(await requests.ask(LOGIN, { runId: "run-1" })).toEqual({ openedOn: "none", reason: "no_device" });
    const waiting = requests.ask(LOGIN, { runId: "run-1", keepsOpen: true });
    expect(sent(told)[0]).toMatchObject({ state: "open", runId: "run-1" });
    expect(notified).toHaveLength(1);
    requests.closeRun("run-1");
    await expect(waiting).resolves.toBe("closed");
  });
});

describe("lab: a turn is told once the form is open", () => {
  it("returns at once as opened on the device they wrote from, and the request stays open until they finish it", async () => {
    const { requests, told } = fleet([{ kind: "phone", minor: VAULT_SHEET_MINOR }], 1);
    const told_ = await requests.ask(LOGIN, { returnsOnOpen: true, from: { kind: "phone", minor: VAULT_SHEET_MINOR } });
    expect(told_).toEqual({ openedOn: "phone", reason: "opened", sent: true });
    const [open] = sent(told);
    expect(open?.state).toBe("open");
    expect(requests.openCount).toBe(1);
  });

  it("a task's ask, which names its run, still waits for the answer", async () => {
    const { requests, told, connected } = fleet([{ kind: "phone", minor: VAULT_SHEET_MINOR }], 1);
    let settled = false;
    const ending = requests.ask(LOGIN, { runId: "run-1", from: { kind: "phone", minor: VAULT_SHEET_MINOR } }).then((end) => {
      settled = true;
      return end;
    });
    await Promise.resolve();
    expect(settled).toBe(false);
    const [open] = sent(told);
    expect(open).toMatchObject({ state: "open", runId: "run-1" });
    await requests.answer(connected[0] ?? socket, { type: "vault_answer", requestId: open?.requestId ?? "", outcome: "done" }, "dev-phone");
    expect(await ending).toBe("done");
  });

  it("the turn's host asks it, and the turn is told once the form is open", async () => {
    const { requests } = fleet([{ kind: "phone", minor: VAULT_SHEET_MINOR }], 1);
    const lab = vaultRequestsFor({
      desk: requests,
      ownersTurn: () => true,
      metOutside: () => false,
      thread: () => undefined,
      returnsOnOpen: true,
      from: () => ({ kind: "phone", minor: VAULT_SHEET_MINOR }),
    });
    expect(await lab.ask(LOGIN)).toEqual({ openedOn: "phone", reason: "opened", sent: true });
  });

  it("a request that finds another open is told busy before any phone is sent a push", async () => {
    const { requests, notified } = fleet([{ kind: "phone", minor: VAULT_SHEET_MINOR }], 1);
    void requests.ask(BLANK, { from: { kind: "phone", minor: VAULT_SHEET_MINOR } });
    const before = notified.length;
    expect(await requests.ask(LOGIN, { from: { kind: "web" } })).toBe("busy");
    expect(notified.length).toBe(before);
  });
});

describe("lab's typed password: what the Add a login became is decided before the turn runs, never by a wait", () => {
  const Phone = { kind: "phone", minor: VAULT_SHEET_MINOR } as const;
  const typed = (message: number) => ({ returnsOnOpen: true, decidesFirst: true, message, from: Phone }) as const;

  it("a device that has not yet said whether it can confirm is told the form was sent, never that it opened, with no timer involved", async () => {
    vi.useFakeTimers();
    const { requests, told, unconfirmed } = fleet([Phone]);
    const away = await requests.ask(LOGIN, typed(7));
    expect(away).toEqual({ openedOn: "phone", reason: "opened", sent: true });
    expect(sent(told)[0]?.state).toBe("open");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(unconfirmed).toEqual([]);
  });

  it("when every device then answers it can't confirm, the person is told once, and a second request for the same message adds nothing", async () => {
    const { requests, told, connected, unconfirmed } = fleet([Phone, { kind: "phone", minor: VAULT_SHEET_MINOR }]);
    await requests.ask(LOGIN, typed(7));
    const [open] = sent(told);
    await requests.answer(connected[0] ?? socket, { type: "vault_answer", requestId: open?.requestId ?? "", outcome: "unable" }, "phone-a");
    expect(unconfirmed).toEqual([]);
    await requests.answer(connected[1] ?? socket, { type: "vault_answer", requestId: open?.requestId ?? "", outcome: "unable" }, "phone-b");
    expect(unconfirmed).toHaveLength(1);
    // Every device already said it can't: the request still opens, as a card that waits for a device that can, and the desk makes no second notice for the message.
    expect(await requests.ask(LOGIN, typed(7))).toMatchObject({ reason: "opened", sent: true });
    expect(requests.openCount).toBe(1);
    expect(unconfirmed).toHaveLength(1);
  });

  it("a device that already confirmed one is named as where it opened, and a device that already said it can't is not asked again", async () => {
    const { requests, told, connected, unconfirmed } = fleet([Phone]);
    const first = requests.ask(LOGIN, { from: Phone });
    const [open] = sent(told);
    await requests.answer(connected[0] ?? socket, { type: "vault_answer", requestId: open?.requestId ?? "", outcome: "done" }, "phone-a");
    expect(await first).toBe("done");
    expect(await requests.ask(LOGIN, typed(11))).toEqual({ openedOn: "phone", reason: "opened" });
    expect(unconfirmed).toEqual([]);
  });
});

describe("a turn answering a message a password was cut from", () => {
  it("opens no second request: its Add a login is refused as already sent, and the desk is never asked", async () => {
    const asked: unknown[] = [];
    const stub = { ask: (given: unknown) => Promise.resolve(asked.push(given) && "done") };
    const requests = vaultRequestsFor({
      desk: stub as never,
      ownersTurn: () => true,
      metOutside: () => false,
      thread: () => undefined,
      answering: () => 7,
      sentFor: (seq) => seq === 7,
    });
    await expect(requests.ask({ what: "login", op: "add", site: "example.com" }, new AbortController().signal)).rejects.toMatchObject({
      error: { code: "already_sent" },
    });
    expect(asked).toEqual([]);
    const other = vaultRequestsFor({
      desk: stub as never,
      ownersTurn: () => true,
      metOutside: () => false,
      thread: () => undefined,
      answering: () => 8,
      sentFor: (seq) => seq === 7,
    });
    await other.ask({ what: "login", op: "add", site: "example.com" }, new AbortController().signal);
    expect(asked).toHaveLength(1);
  });
});
