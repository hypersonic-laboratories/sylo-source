// When your Sylo asks for a notification (backend API spec, rule 111), alone and inside an account's Sylo in workerd: its messages and tasks done
// only while none of the person's apps is connected, and a burst collapsed into one; whatever waits on the person (a card, a confirmation, a
// sign-in or payment request, a Vault request, a hand-over, a coding session) once per ask, whoever is connected and in front. What it says of
// each goes in a sealed notice.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { type ScriptedModel, scriptedModel } from "@sylo/loop/testing";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { type ServerFrame, VISIBILITY_MINOR } from "@sylo/protocol/client/frames";
import {
  NOTICE_PAD_BYTES,
  NOTICE_PLAINTEXT_BYTES,
  type Notice,
  type NoticeScope,
  noticeContext,
  noticePlaintext,
  noticeSchema,
} from "@sylo/protocol/client/notice";
import type { VaultAsk } from "@sylo/protocol/client/vault-requests";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CLIENT_TAG } from "./hosts.ts";
import { AppDayCounts } from "./hub-apps/day-counts.ts";
import {
  APP_NOTICE_EVERY_MS,
  APP_NOTICES_A_DAY,
  APP_NOTICES_A_DAY_ACROSS,
  type AppNote,
  askTitle,
  NOTIFY_EVERY_MS,
  NOTIFY_TASKS_HOLD_MS,
  NOTIFY_TURN_HOLD_MS,
  NOTIFY_UNREAD_PER_HOUR,
  NOTIFY_WINDOW_MS,
  Notifier,
  type NotifierHost,
  type NotifyKind,
  notifyKindOf,
  PUSHED_MAX,
  quietSeconds,
  type SealedNotice,
} from "./notifier.ts";
import { isHidden } from "./sockets.ts";
import { syloStub } from "./sylo.ts";
import { type KeptRecord, TEST_BACKEND_URL, TestBackend, TestPerson } from "./test-backend.ts";
import { connect, type Device } from "./test-device.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const SYLO_MESSAGE: ServerFrame = { type: "message", seq: 2, at: 1, from: "sylo", text: "Booked for 8.", messageId: "m-1" };
const RUN_DONE = { type: "run_end", runId: "run-1", outcome: "done", at: 2 } as const;
const RUN_DONE_OF = (runId: string): ServerFrame => ({ type: "run_end", runId, outcome: "done", at: 2 });
const PERSON_MESSAGE: ServerFrame = { type: "message", seq: 1, at: 1, from: "person", text: "Book it", clientMessageId: "c-1" };

// The id an ask frame has: its card's, or its request's.
function idOf(frame: ServerFrame): string {
  if ("cardId" in frame) {
    return frame.cardId;
  }
  return "requestId" in frame ? frame.requestId : "";
}

// Every frame that opens something waiting on the person.
const APPROVAL: Extract<ServerFrame, { type: "card"; kind: "approval" }> = {
  type: "card",
  cardId: "c-approval",
  kind: "approval",
  state: "open",
  action: "AAAA",
  expires: 9,
  runId: "run-9",
};
const CHOICE: Extract<ServerFrame, { type: "card"; kind: "choice" }> = {
  type: "card",
  cardId: "c-choice",
  kind: "choice",
  state: "open",
  title: "Which **time** suits you?",
  options: [{ id: "a", label: "8" }],
  multiple: false,
  thread: "side-1",
};
const ROUTINE_CARD: Extract<ServerFrame, { type: "card"; kind: "routine" }> = {
  type: "card",
  cardId: "c-routine",
  kind: "routine",
  state: "open",
  schedule: { at: [450], tz: "UTC" },
  scopes: ["core"],
  expires: 9,
};
const CONFIRM: Extract<ServerFrame, { type: "confirm_card" }> = {
  type: "confirm_card",
  cardId: "c-confirm",
  state: "open",
  what: "command",
  command: "email send",
  flags: {},
  expires: 9,
};
const SIGNIN: Extract<ServerFrame, { type: "signin" }> = {
  type: "signin",
  state: "open",
  requestId: "AAAAAAAAAAAAAAAAAAAAAA",
  runId: "run-1",
  fill: "AAAAAAAAAAAAAAAAAAAAAA",
  key: "AAAA",
  origin: "https://login.example.com",
  top: "https://www.example.com/account/billing?token=secret",
  field: "password",
  username: true,
  expires: 9,
};
const PAY: Extract<ServerFrame, { type: "pay" }> = {
  type: "pay",
  state: "open",
  requestId: "BBBBBBBBBBBBBBBBBBBBBB",
  runId: "run-1",
  top: "https://shop.example.com",
  merchant: "example.com",
  amount: 2499,
  currency: "USD",
  recogniser: "stripe",
  host: "api.stripe.com",
  expires: 9,
};
const HANDOVER: Extract<ServerFrame, { type: "run_update" }> = { type: "run_update", runId: "run-9", state: "waiting", handover: true, site: "example.com" };
const RUN_STARTED: ServerFrame = { type: "run_start", runId: "run-9", title: "Check my flights", at: 1, thread: "side-3" };

/**
 * A notifier over a plain map, with `clients` connections open, keeping each kind it asks for. A window lasts until `elapse` says it did, and
 * `elapse` then waits for the ask it let go.
 */
function notifier(
  clients = 0,
  options: {
    agent?: string | undefined;
    sealable?: boolean;
    /** The scope each seal reports, in turn (none: unreported). */
    scopes?: NoticeScope[];
    titles?: (ref: { card: string } | { routine: string }) => string | undefined;
    /** What an open approval card says it is for, when keys can open it. */
    words?: (cardId: string) => string | undefined;
    /** The runs' own record of a run's side chat. */
    runThread?: (runId: string) => string | undefined;
    /** Whether a turn is running now, which holds a window a turn's message opened. */
    turning?: () => boolean;
    /** Whether every device of the person says it reads a coding session's key in a notice. */
    sessionNotices?: () => boolean;
    /** A host's registrable domain, as the core reads it. */
    siteOf?: (host: string) => string | undefined;
    /** Whether the host looks again when a connection counted as watching would turn silent. */
    watching?: () => boolean;
    /** When a connection in front was last heard, as the host reads it. */
    heard?: () => number;
  } = {},
) {
  const kept = new Map<string, unknown>();
  const asked: NotifyKind[] = [];
  const notices: (Notice | undefined)[] = [];
  const sealedNotices: Notice[] = [];
  const windows: (() => void)[] = [];
  const clock = { now: 1_790_000_000_000, clients };
  const waits: number[] = [];
  const lasting: Promise<void>[] = [];
  const answers: { answer: Awaited<ReturnType<NotifierHost["ask"]>> | "throws" } = { answer: { ok: true, sent: 1 } };
  const host: NotifierHost = {
    kv: {
      get: <T>(key: string) => kept.get(key) as T | undefined,
      put: (key: string, value: unknown) => void kept.set(key, value),
      delete: (key: string) => kept.delete(key),
    },
    clients: () => clock.clients,
    agent: () => options.agent,
    ...(options.titles === undefined ? {} : { routineTitle: options.titles }),
    ...(options.words === undefined ? {} : { approvalWords: options.words }),
    ...(options.runThread === undefined ? {} : { runThread: options.runThread }),
    ...(options.turning === undefined ? {} : { turning: options.turning }),
    ...(options.sessionNotices === undefined ? {} : { sessionNotices: options.sessionNotices }),
    ...(options.siteOf === undefined ? {} : { siteOf: options.siteOf }),
    ...(options.watching === undefined ? {} : { watching: options.watching }),
    ...(options.heard === undefined ? {} : { heard: options.heard }),
    // The envelope here is the notice's own JSON, so a test reads what would have been sealed.
    seal: (notice) => {
      if (options.sealable === false) {
        return undefined;
      }
      sealedNotices.push(notice);
      const scope = options.scopes?.shift();
      return {
        id: "AAAAAAAAAAAAAAAAAAAAAA",
        envelope: encodeBase64url(new TextEncoder().encode(JSON.stringify(notice))),
        ...(scope === undefined ? {} : { scope }),
      };
    },
    ask: (kind, notice?: SealedNotice) => {
      asked.push(kind);
      notices.push(notice === undefined ? undefined : noticeSchema.parse(JSON.parse(new TextDecoder().decode(decodeBase64url(notice.envelope)))));
      const { answer } = answers;
      return answer === "throws" ? Promise.reject(new Error("unreachable")) : Promise.resolve(answer);
    },
    keepAlive: (work) => void lasting.push(work),
    now: () => clock.now,
    wait: (ms) => {
      waits.push(ms);
      return new Promise<void>((resolve) => windows.push(resolve));
    },
  };
  const elapse = async (): Promise<void> => {
    windows.splice(0).forEach((resolve) => {
      resolve();
    });
    await Promise.all(lasting.splice(0));
  };
  // Lets the window now waited for end, without waiting for what comes of it: a window a turn holds is waited for past its end.
  const endWindow = async (): Promise<void> => {
    windows.splice(0).forEach((resolve) => {
      resolve();
    });
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  };
  // The same storage under a fresh object, as after a hibernation or a restart: nothing in memory carries over.
  const restarted = (): Notifier => new Notifier(host);
  return { notifier: new Notifier(host), asked, notices, sealedNotices, clock, kept, elapse, endWindow, lasting, waits, answers, restarted };
}

describe("notifyKindOf", () => {
  it("calls for a quiet notification for your Sylo's message and a run that ended done, and nothing else: what waits on the person is an ask, not one", () => {
    expect(notifyKindOf(SYLO_MESSAGE)).toBe("message");
    expect(notifyKindOf(PERSON_MESSAGE)).toBeUndefined();
    expect(notifyKindOf({ type: "presence", state: "needs-you", since: 1 })).toBeUndefined();
    expect(notifyKindOf({ type: "delta", messageId: "m-1", text: "Book" })).toBeUndefined();
    for (const frame of [APPROVAL, CHOICE, ROUTINE_CARD, CONFIRM, SIGNIN, PAY, HANDOVER]) {
      expect(notifyKindOf(frame), frame.type).toBeUndefined();
    }
    // A task's progress line is the step chip in the chat, never a push; its report to the conversation is an ordinary message.
    expect(notifyKindOf({ ...SYLO_MESSAGE, messageId: "progress-id7", runId: "run-1" } as ServerFrame)).toBeUndefined();
    expect(notifyKindOf({ ...SYLO_MESSAGE, messageId: "id8", runId: "run-1" } as ServerFrame)).toBe("message");
    // A quiet message (a lab Heads-up that can wait) lands in the chat and pushes no one.
    expect(notifyKindOf({ ...SYLO_MESSAGE, messageId: "quiet-id9" } as ServerFrame)).toBeUndefined();
    // A run that ended done is a task; one that failed or was stopped says so in its own message, which asks as a message.
    expect(notifyKindOf(RUN_DONE)).toBe("task");
    expect(notifyKindOf({ ...RUN_DONE, outcome: "failed" })).toBeUndefined();
    expect(notifyKindOf({ ...RUN_DONE, outcome: "stopped" })).toBeUndefined();
  });
});

describe("a reply written by a turn is one push", () => {
  const Opener: ServerFrame = { type: "message", seq: 2, at: 1, from: "sylo", text: "On it, checking prices.", messageId: "m-1", turn: "t-1" };
  const Answer: ServerFrame = { type: "message", seq: 3, at: 2, from: "sylo", text: "The cheapest is Lisbon.", messageId: "m-2", turn: "t-1" };
  const words = (notice: Notice | undefined): string[] => (notice?.kind === "message" ? notice.items.map((item) => item.text) : []);

  it("holds the window while the turn runs: an opener, then the answer 30 s later, are one ask with both pieces in order", async () => {
    let running = true;
    const { notifier: notify, asked, notices, clock, endWindow, lasting } = notifier(0, { turning: () => running });
    notify.noticed(Opener);
    await endWindow();
    expect(asked).toEqual([]);
    clock.now += 30_000;
    notify.noticed(Answer);
    expect(asked).toEqual([]);
    running = false;
    notify.turnEnded();
    await Promise.all(lasting.splice(0));
    expect(asked).toEqual(["message"]);
    expect(words(notices[0])).toEqual(["On it, checking prices.", "The cheapest is Lisbon."]);
  });

  it("holds it no longer than NOTIFY_TURN_HOLD_MS: a turn stuck that long asks with what it has", async () => {
    const { notifier: notify, asked, notices, endWindow, lasting, waits } = notifier(0, { turning: () => true });
    notify.noticed(Opener);
    await endWindow();
    expect(asked).toEqual([]);
    expect(waits).toEqual([NOTIFY_WINDOW_MS, NOTIFY_TURN_HOLD_MS]);
    await endWindow();
    await Promise.all(lasting.splice(0));
    expect(asked).toEqual(["message"]);
    expect(words(notices[0])).toEqual(["On it, checking prices."]);
  });

  it("asks at the end of the window as it did when no turn is running, and for a message no turn wrote", async () => {
    const idle = notifier(0, { turning: () => false });
    idle.notifier.noticed(Opener);
    await idle.elapse();
    expect(idle.asked).toEqual(["message"]);
    const plain = notifier(0, { turning: () => true });
    plain.notifier.noticed(SYLO_MESSAGE);
    await plain.elapse();
    expect(plain.asked).toEqual(["message"]);
    const unhosted = notifier(0);
    unhosted.notifier.noticed(Opener);
    await unhosted.elapse();
    expect(unhosted.asked).toEqual(["message"]);
  });

  it("does not hold a window a task opened, though a turn's message joins it later", async () => {
    const { notifier: notify, asked, elapse } = notifier(0, { turning: () => true });
    notify.noticed(RUN_DONE);
    notify.noticed(Opener);
    await elapse();
    expect(asked).toEqual(["task"]);
  });

  it("never holds what waits on the person: an ask that joins a held window is pushed at once, and the message with it is not told", async () => {
    const { notifier: notify, asked, endWindow, lasting } = notifier(0, { turning: () => true });
    notify.noticed(Opener);
    await endWindow();
    expect(asked).toEqual([]);
    notify.noticed(APPROVAL);
    await Promise.all(lasting.splice(0));
    expect(asked).toEqual(["card"]);
  });

  it("is not held for an app that opened meanwhile: the person sees the reply, nothing is asked", async () => {
    let running = true;
    const { notifier: notify, asked, clock, endWindow, lasting } = notifier(0, { turning: () => running });
    notify.noticed(Opener);
    await endWindow();
    clock.clients = 1;
    running = false;
    notify.turnEnded();
    await Promise.all(lasting.splice(0));
    expect(asked).toEqual([]);
  });
});

describe("a delegated reply is one push", () => {
  const opener: ServerFrame = { type: "message", seq: 2, at: 1, from: "sylo", text: "On it, I'll check the prices.", messageId: "m-1", turn: "t-1" };
  const started = (runId: string): ServerFrame => ({ type: "run_start", runId, title: `Task ${runId}`, at: 2, turn: "t-1" });
  const reply = (runId: string, seq: number, text: string): ServerFrame => ({
    type: "message",
    seq,
    at: 3,
    from: "sylo",
    text,
    messageId: `reply-${runId}`,
    runId,
    turn: "t-1",
  });
  const ended = (runId: string): ServerFrame => ({ type: "run_end", runId, outcome: "done", at: 4 });
  const words = (notice: Notice | undefined): string[] => (notice?.kind === "message" ? notice.items.map((item) => item.text) : []);

  it("asks once, with the reply's words: the opener is no push, the end of the task is none, whether or not the opener's window was still open", async () => {
    for (const inWindow of [true, false]) {
      let running = true;
      const { notifier: notify, asked, notices, clock, endWindow, elapse, lasting } = notifier(0, { turning: () => running });
      notify.noticed(opener);
      await endWindow();
      notify.noticed(started("run-1"));
      running = false;
      notify.turnEnded();
      if (!inWindow) {
        await Promise.all(lasting.splice(0));
      }
      expect(asked, "the opener alone").toEqual([]);
      clock.now += 90_000;
      notify.noticed(reply("run-1", 3, "A heat pump costs less over ten years."));
      notify.noticed(ended("run-1"));
      await elapse();
      expect(asked, String(inWindow)).toEqual(["message"]);
      expect(words(notices[0])).toEqual(["A heat pump costs less over ten years."]);
    }
  });

  it("does not push the turn's own words while its task works, and a task without a turn is still a task done", async () => {
    const { notifier: notify, asked, elapse } = notifier(0);
    notify.noticed(started("run-1"));
    notify.noticed({ ...opener, seq: 5, text: "Still on it." });
    await elapse();
    expect(asked).toEqual([]);
    notify.noticed({ type: "run_start", runId: "run-7", title: "Routine", at: 2 });
    notify.noticed(ended("run-7"));
    await elapse();
    expect(asked).toEqual(["task"]);
  });

  it("holds the first reply of two tasks of one turn for the second: one ask with both", async () => {
    const { notifier: notify, asked, notices, elapse } = notifier(0);
    notify.noticed(started("run-1"));
    notify.noticed(started("run-2"));
    notify.noticed(reply("run-1", 3, "The furnace is cheaper to install."));
    notify.noticed(ended("run-1"));
    await elapse();
    expect(asked, "the second task still works").toEqual([]);
    notify.noticed(reply("run-2", 4, "The heat pump is cheaper to run."));
    notify.noticed(ended("run-2"));
    await elapse();
    expect(asked).toEqual(["message"]);
    expect(words(notices[0])).toEqual(["The furnace is cheaper to install.", "The heat pump is cheaper to run."]);
  });

  it("releases a held reply when the other task ends with no reply, and at NOTIFY_TASKS_HOLD_MS when it never does", async () => {
    const stopped = notifier(0);
    stopped.notifier.noticed(started("run-1"));
    stopped.notifier.noticed(started("run-2"));
    stopped.notifier.noticed(reply("run-1", 3, "The furnace is cheaper to install."));
    stopped.notifier.noticed({ type: "run_end", runId: "run-2", outcome: "stopped", at: 4 });
    await stopped.elapse();
    expect(stopped.asked).toEqual([]);
    stopped.notifier.noticed(ended("run-1"));
    await stopped.elapse();
    expect(stopped.asked).toEqual(["message"]);
    const stuck = notifier(0);
    stuck.notifier.noticed(started("run-1"));
    stuck.notifier.noticed(started("run-2"));
    stuck.notifier.noticed(reply("run-1", 3, "The furnace is cheaper to install."));
    expect(stuck.waits).toEqual([NOTIFY_TASKS_HOLD_MS]);
    await stuck.endWindow();
    await stuck.elapse();
    expect(stuck.asked).toEqual(["message"]);
    expect(words(stuck.notices[0])).toEqual(["The furnace is cheaper to install."]);
  });

  it("never holds what waits on the person: an ask beside a held reply is pushed at once", async () => {
    const { notifier: notify, asked, elapse } = notifier(0);
    notify.noticed(started("run-1"));
    notify.noticed(started("run-2"));
    notify.noticed(reply("run-1", 3, "The furnace is cheaper to install."));
    notify.noticed(APPROVAL);
    await elapse();
    expect(asked).toEqual(["card"]);
  });
  it("never holds a task's question: a question of one task of a turn is pushed at once while another task of the turn works", async () => {
    const { notifier: notify, asked, notices, elapse } = notifier(0);
    notify.noticed(started("run-1"));
    notify.noticed(started("run-2"));
    // A task's direct question (runs.ts #ask, the default mode): a message of the run, which now names the turn that started it.
    notify.noticed({ type: "message", seq: 3, at: 3, from: "sylo", text: "Which day do you want to fly?", messageId: "q-1", runId: "run-1", turn: "t-1" });
    notify.noticed({ type: "run_update", runId: "run-1", state: "waiting" });
    await elapse();
    expect(asked).toEqual(["message"]);
    expect(words(notices[0])).toEqual(["Which day do you want to fly?"]);
  });
});

describe("Notifier", () => {
  it("asks only while no client connection is open, when the window opens and when it ends", async () => {
    const { notifier: notify, asked, clock, elapse } = notifier(1);
    notify.noticed(SYLO_MESSAGE);
    await elapse();
    expect(asked).toEqual([]);
    clock.clients = 0;
    notify.noticed(SYLO_MESSAGE);
    // An app that opened inside the window sees the message itself: nothing is asked.
    clock.clients = 1;
    await elapse();
    expect(asked).toEqual([]);
    clock.clients = 0;
    notify.noticed(SYLO_MESSAGE);
    await elapse();
    expect(asked).toEqual(["message"]);
  });

  it("waits out a window for the burst and asks once, of the strongest quiet kind: a task, then a message", async () => {
    const { notifier: notify, asked, elapse, waits } = notifier();
    notify.noticed(SYLO_MESSAGE);
    notify.noticed(RUN_DONE);
    notify.noticed(SYLO_MESSAGE);
    expect(asked).toEqual([]);
    await elapse();
    expect(asked).toEqual(["task"]);
    expect(waits).toEqual([NOTIFY_WINDOW_MS]);
  });

  it("pushes an ask that opens in a window with a task done and a message alone: the person who is needed is not also told of the rest", async () => {
    const { notifier: notify, asked, notices, elapse } = notifier();
    notify.noticed(RUN_DONE);
    notify.noticed(SYLO_MESSAGE);
    notify.noticed(APPROVAL);
    notify.noticed(RUN_DONE);
    await elapse();
    expect(asked).toEqual(["card"]);
    expect(notices.map((notice) => notice?.kind)).toEqual(["card"]);
  });

  it("lets a task your Sylo completed from what it saw ask as a task does, and a message alone ask as a message", async () => {
    const { notifier: notify, asked, elapse } = notifier();
    notify.wants("task");
    await elapse();
    expect(asked).toEqual(["task"]);
  });

  it("asks nothing for a run that failed or was stopped, a person's message or a presence", async () => {
    const { notifier: notify, asked, waits, elapse } = notifier();
    notify.noticed({ ...RUN_DONE, outcome: "failed" });
    notify.noticed({ ...RUN_DONE, outcome: "stopped" });
    notify.noticed(PERSON_MESSAGE);
    await elapse();
    expect(asked).toEqual([]);
    expect(waits).toEqual([]);
  });

  it("asks once for a burst, again after the gap, and at most 20 times an hour while unread", async () => {
    const { notifier: notify, asked, clock, elapse } = notifier();
    const noticed = async (frame: ServerFrame): Promise<void> => {
      notify.noticed(frame);
      await elapse();
    };
    await noticed(SYLO_MESSAGE);
    await noticed(RUN_DONE);
    expect(asked).toEqual(["message"]);
    clock.now += NOTIFY_EVERY_MS - 1;
    await noticed(SYLO_MESSAGE);
    expect(asked).toEqual(["message"]);
    clock.now += 1;
    await noticed(SYLO_MESSAGE);
    expect(asked).toEqual(["message", "message"]);
    // Unread, the 20th ask of the hour goes and the 21st waits for the hour to pass on the first.
    for (let ask = 2; ask < NOTIFY_UNREAD_PER_HOUR; ask++) {
      clock.now += NOTIFY_EVERY_MS;
      await noticed(SYLO_MESSAGE);
    }
    expect(asked).toHaveLength(NOTIFY_UNREAD_PER_HOUR);
    clock.now += NOTIFY_EVERY_MS;
    await noticed(SYLO_MESSAGE);
    expect(asked).toHaveLength(NOTIFY_UNREAD_PER_HOUR);
    // An app opening reads them: the count starts over, and the gap since the last ask still holds.
    notify.opened();
    await noticed(SYLO_MESSAGE);
    expect(asked).toHaveLength(NOTIFY_UNREAD_PER_HOUR + 1);
    clock.now += NOTIFY_EVERY_MS - 1;
    await noticed(SYLO_MESSAGE);
    expect(asked).toHaveLength(NOTIFY_UNREAD_PER_HOUR + 1);
    clock.now += 1;
    await noticed(RUN_DONE);
    expect(asked).toHaveLength(NOTIFY_UNREAD_PER_HOUR + 2);
    expect(asked.at(-1)).toBe("task");
  });

  it("lets an ask held back for the hour's limit go again once an hour has passed on the earliest", async () => {
    const { notifier: notify, asked, clock, elapse } = notifier();
    for (let ask = 0; ask < NOTIFY_UNREAD_PER_HOUR; ask++) {
      notify.noticed(SYLO_MESSAGE);
      await elapse();
      clock.now += NOTIFY_EVERY_MS;
    }
    notify.noticed(SYLO_MESSAGE);
    await elapse();
    expect(asked).toHaveLength(NOTIFY_UNREAD_PER_HOUR);
    clock.now += 60 * 60_000;
    notify.noticed(SYLO_MESSAGE);
    await elapse();
    expect(asked).toHaveLength(NOTIFY_UNREAD_PER_HOUR + 1);
  });

  it("doesn't hold the next ask back for an hour after one the backend didn't take, refused or thrown, and still waits the minute", async () => {
    const { notifier: notify, asked, clock, elapse, answers } = notifier();
    for (const answer of [{ ok: false, code: "unreachable" } as const, "throws" as const]) {
      answers.answer = answer;
      notify.noticed(SYLO_MESSAGE);
      await elapse();
      answers.answer = { ok: true, sent: 1 };
      clock.now += NOTIFY_EVERY_MS - 1;
      notify.wants("task");
      await elapse();
      expect(asked.at(-1)).toBe("message");
      // Nobody was notified, so nothing is unread: five minutes on, the card that opens is asked for.
      clock.now += 5 * 60_000;
      notify.wants("task");
      await elapse();
      expect(asked.at(-1)).toBe("task");
      notify.opened();
      clock.now += NOTIFY_EVERY_MS;
    }
    expect(asked).toEqual(["message", "task", "message", "task"]);
  });

  it("keeps an earlier ask's unread flag when the next is refused, so the hour still holds", async () => {
    const { notifier: notify, asked, clock, elapse, answers } = notifier();
    for (let ask = 1; ask < NOTIFY_UNREAD_PER_HOUR; ask++) {
      notify.noticed(SYLO_MESSAGE);
      await elapse();
      clock.now += NOTIFY_EVERY_MS;
    }
    answers.answer = { ok: false, code: "unreachable" };
    notify.wants("task");
    await elapse();
    answers.answer = { ok: true, sent: 1 };
    clock.now += NOTIFY_EVERY_MS;
    notify.wants("task");
    await elapse();
    // 19 taken, one refused (it doesn't count), the 20th taken: and now the unread flag is still up, so the hour's limit holds
    expect(asked).toHaveLength(NOTIFY_UNREAD_PER_HOUR + 1);
    clock.now += NOTIFY_EVERY_MS;
    notify.wants("task");
    await elapse();
    expect(asked).toHaveLength(NOTIFY_UNREAD_PER_HOUR + 1);
  });

  it("counts only the asks the backend took against the hour's limit, not the refused ones", async () => {
    const { notifier: notify, asked, clock, elapse, answers } = notifier();
    answers.answer = { ok: false, code: "unreachable" };
    for (let ask = 1; ask < NOTIFY_UNREAD_PER_HOUR; ask++) {
      notify.noticed(SYLO_MESSAGE);
      await elapse();
      clock.now += NOTIFY_EVERY_MS;
    }
    answers.answer = { ok: true, sent: 1 };
    notify.noticed(SYLO_MESSAGE);
    await elapse();
    clock.now += NOTIFY_EVERY_MS;
    notify.noticed(SYLO_MESSAGE);
    await elapse();
    // 19 asks nobody took, then 2 that were: all 21 went, as the limit is 20 notifications left unread
    expect(asked).toHaveLength(NOTIFY_UNREAD_PER_HOUR + 1);
  });

  it("doesn't count refused asks against the hour either while an earlier notification is still unread", async () => {
    const { notifier: notify, asked, clock, elapse, answers } = notifier();
    notify.noticed(SYLO_MESSAGE);
    await elapse();
    answers.answer = { ok: false, code: "unreachable" };
    for (let ask = 1; ask < NOTIFY_UNREAD_PER_HOUR; ask++) {
      clock.now += NOTIFY_EVERY_MS;
      notify.noticed(SYLO_MESSAGE);
      await elapse();
    }
    answers.answer = { ok: true, sent: 1 };
    clock.now += NOTIFY_EVERY_MS;
    notify.noticed(SYLO_MESSAGE);
    await elapse();
    // 1 notification taken and left unread, 19 asks nobody took, then one more: it goes, as only 1 of the hour's 20 was taken
    expect(asked).toHaveLength(NOTIFY_UNREAD_PER_HOUR + 1);
  });

  it("keeps only times and a flag, never what the frame said", async () => {
    const { notifier: notify, kept, elapse } = notifier();
    notify.noticed(SYLO_MESSAGE);
    await elapse();
    expect(
      [...kept.values()].every((value) => typeof value === "number" || value === true || (Array.isArray(value) && value.every((at) => typeof at === "number"))),
    ).toBe(true);
    expect(JSON.stringify([...kept])).not.toContain("Booked");
  });
});

const AGENT = "Pip";
const message = (seq: number, text: string, thread?: string, runId?: string): ServerFrame => ({
  type: "message",
  seq,
  at: seq,
  from: "sylo",
  text,
  messageId: `m-${seq}`,
  ...(thread === undefined ? {} : { thread }),
  ...(runId === undefined ? {} : { runId }),
});

describe("an ask that waits on the person", () => {
  // Guard 1: the gate is gone. A full device (the Mac) is connected and in front, and a companion besides: each ask still pushes once, and its notice names it.
  it("pushes exactly once for each kind of ask while apps are connected and in front, and the sealed notice names the ask", async () => {
    const {
      notifier: notify,
      asked,
      notices,
      elapse,
    } = notifier(3, {
      agent: AGENT,
      words: () => "sending an email to ann@example.com",
      titles: () => "Morning brief",
    });
    notify.noticed(RUN_STARTED);
    const cases: [ServerFrame, string, string, string | undefined][] = [
      [APPROVAL, "c-approval", "Needs your OK: sending an email to ann@example.com", undefined],
      [CHOICE, "c-choice", "Which time suits you?", "side-1"],
      [ROUTINE_CARD, "c-routine", "Needs your OK: Morning brief", undefined],
      [CONFIRM, "c-confirm", "Needs your OK: email send", undefined],
      [SIGNIN, "AAAAAAAAAAAAAAAAAAAAAA", "Sign in to www.example.com", undefined],
      [PAY, "BBBBBBBBBBBBBBBBBBBBBB", "Payment to approve", undefined],
      [HANDOVER, "run-9", "Take control: Check my flights", "side-3"],
    ];
    for (const [frame, ask, text, thread] of cases) {
      notify.noticed(frame);
      await elapse();
      expect(
        asked.filter((kind) => kind === "card"),
        frame.type,
      ).toHaveLength(notices.length);
      expect(notices.at(-1), ask).toEqual({ v: 1, kind: "card", agent: AGENT, at: expect.any(Number), ask, text, ...(thread === undefined ? {} : { thread }) });
    }
    expect(asked).toEqual(cases.map(() => "card"));
    // The same asks again (a re-broadcast to a connection that came, a retry) push nothing more.
    for (const [frame] of cases) {
      notify.noticed(frame);
    }
    await elapse();
    expect(asked).toHaveLength(cases.length);
  });

  // Guard 2: no drops, no doubles.
  it("pushes an ask 5 seconds after a message push, and past the hour's limit", async () => {
    const { notifier: notify, asked, clock, elapse } = notifier();
    notify.noticed(SYLO_MESSAGE);
    await elapse();
    expect(asked).toEqual(["message"]);
    clock.now += 5000;
    notify.noticed(APPROVAL);
    await elapse();
    expect(asked).toEqual(["message", "card"]);
    // twenty unread notifications later, an ask still goes
    for (let each = 0; each < NOTIFY_UNREAD_PER_HOUR; each++) {
      clock.now += NOTIFY_EVERY_MS;
      notify.noticed(SYLO_MESSAGE);
      await elapse();
    }
    clock.now += NOTIFY_EVERY_MS;
    notify.noticed(CHOICE);
    await elapse();
    expect(asked.at(-1)).toBe("card");
  });

  it("pushes two asks of one window both, each with its own words", async () => {
    const { notifier: notify, asked, notices, elapse } = notifier(0, { agent: AGENT });
    notify.noticed(APPROVAL);
    notify.noticed(CHOICE);
    notify.noticed(PAY);
    await elapse();
    expect(asked).toEqual(["card", "card", "card"]);
    expect(notices.map((notice) => (notice?.kind === "card" ? notice.ask : undefined))).toEqual(["c-approval", "c-choice", "BBBBBBBBBBBBBBBBBBBBBB"]);
  });

  it("pushes an ask once however often it is told, and not again after a restart", async () => {
    const first = notifier();
    first.notifier.noticed(APPROVAL);
    first.notifier.noticed(APPROVAL);
    await first.elapse();
    first.notifier.noticed(APPROVAL);
    await first.elapse();
    expect(first.asked).toEqual(["card"]);
    // a new object over the same storage: it remembers the ask was pushed
    const restarted = notifier();
    for (const [key, value] of first.kept) {
      restarted.kept.set(key, value);
    }
    restarted.notifier.noticed(APPROVAL);
    await restarted.elapse();
    expect(restarted.asked).toEqual([]);
  });

  it("pushes nothing for an ask answered inside the window, or whose request is no longer open", async () => {
    const { notifier: notify, asked, elapse } = notifier();
    notify.noticed(APPROVAL);
    notify.noticed({ ...APPROVAL, state: "approved" });
    notify.noticed(CHOICE);
    notify.noticed({ ...CHOICE, state: "answered", chosen: ["a"] });
    let open = true;
    notify.noticed(PAY, () => open);
    open = false;
    await elapse();
    expect(asked).toEqual([]);
  });

  it("withdraws a hand-over's push when the ask is withdrawn: a run that goes on inside the window pushes nothing, and a hand-over already told is told again only if the run waits again", async () => {
    const { notifier: notify, asked, elapse } = notifier(1);
    notify.noticed(HANDOVER);
    // the run took mail and went on before the window ended: nothing waits on the person any more
    notify.noticed({ type: "run_update", runId: "run-9", state: "running" });
    await elapse();
    expect(asked).toEqual([]);
    // a hand-over the same frame ended in another way (the person took the browser, the run ended) withdraws it as well
    notify.noticed(HANDOVER);
    notify.noticed({ type: "run_update", runId: "run-9", state: "waiting", control: "person" });
    await elapse();
    expect(asked).toEqual([]);
    notify.noticed(HANDOVER);
    notify.noticed({ type: "run_end", runId: "run-9", outcome: "done", at: 4 });
    await elapse();
    expect(asked).toEqual([]);
    // the one that really waits is still told
    notify.noticed(HANDOVER);
    await elapse();
    expect(asked).toEqual(["card"]);
  });

  it("pushes a hand-over again when the same run waits for the person a second time, and not for each repeat of the same wait", async () => {
    const { notifier: notify, asked, elapse } = notifier(1);
    notify.noticed(HANDOVER);
    notify.noticed(HANDOVER);
    await elapse();
    notify.noticed({ type: "run_update", runId: "run-9", state: "running" });
    notify.noticed(HANDOVER);
    await elapse();
    expect(asked).toEqual(["card", "card"]);
    // a hand-over that waits on a Vault request is that request's ask
    notify.noticed({ ...HANDOVER, runId: "run-10", vault: true });
    await elapse();
    expect(asked).toHaveLength(2);
  });

  it("pushes again when the backend did not take the ask, so a card told again is not lost", async () => {
    const { notifier: notify, asked, elapse, answers } = notifier();
    answers.answer = { ok: false, code: "unreachable" };
    notify.noticed(APPROVAL);
    await elapse();
    answers.answer = { ok: true, sent: 1 };
    notify.noticed(APPROVAL);
    await elapse();
    expect(asked).toEqual(["card", "card"]);
  });

  it("keeps the ids it pushed in storage, at most 256 and none older than a day", async () => {
    const { notifier: notify, kept, clock, elapse } = notifier();
    for (let each = 0; each < PUSHED_MAX + 5; each++) {
      notify.ask({ id: `ask-${each}`, title: "Needs your OK", open: () => true });
    }
    await elapse();
    const pushed = kept.get("notify.pushed") as [string, number][];
    expect(pushed).toHaveLength(PUSHED_MAX);
    expect(pushed.at(0)?.[0]).toBe("ask-5");
    clock.now += 25 * 60 * 60_000;
    notify.ask({ id: "later", title: "Needs your OK", open: () => true });
    await elapse();
    expect((kept.get("notify.pushed") as [string, number][]).map(([id]) => id)).toEqual(["later"]);
    expect(JSON.stringify(kept.get("notify.pushed"))).not.toContain("Needs your OK");
  });

  it("reaches their phones at once with the ask's own words, once, and says whether it reached a device", async () => {
    const { notifier: notify, asked, notices, answers } = notifier(0, { agent: AGENT });
    const ask = { id: "req-1", title: askTitle({ kind: "vault", ask: { what: "card", op: "add" } }) };
    expect(await notify.reach(ask)).toBe(true);
    expect(asked).toEqual(["card"]);
    expect(notices).toEqual([{ v: 1, kind: "card", agent: AGENT, at: expect.any(Number), ask: "req-1", text: "Add a card to your Vault" }]);
    // the same ask again (the request that opens after it reached them) pushes nothing more and says what the first reached
    expect(await notify.reach(ask)).toBe(true);
    notify.ask({ ...ask, open: () => true });
    expect(asked).toHaveLength(1);
    answers.answer = { ok: true, sent: 0 };
    expect(await notify.reach({ id: "req-2", title: ask.title })).toBe(false);
    answers.answer = "throws";
    expect(await notify.reach({ id: "req-3", title: ask.title })).toBe(false);
    expect(asked).toHaveLength(3);
  });
});

// Guard 3: the line a push says an ask in is made only of words the card shows.
describe("where an ask of a task is told", () => {
  it("names the side chat of the task for a sign-in and a payment, from the runs' own record when this object never saw the run start", async () => {
    const seen = notifier(1);
    seen.notifier.noticed({ type: "run_start", runId: "run-1", title: "Book a flight", at: 1, thread: "side-7" });
    seen.notifier.noticed(SIGNIN);
    seen.notifier.noticed(PAY);
    await seen.elapse();
    expect(seen.notices.map((notice) => (notice?.kind === "card" ? [notice.ask, notice.thread] : undefined))).toEqual([
      [SIGNIN.requestId, "side-7"],
      [PAY.requestId, "side-7"],
    ]);
    const restarted = notifier(1, { runThread: (runId) => (runId === "run-1" ? "side-9" : undefined) });
    restarted.notifier.noticed(SIGNIN);
    await restarted.elapse();
    expect(restarted.notices.map((notice) => (notice?.kind === "card" ? notice.thread : undefined))).toEqual(["side-9"]);
  });

  it("pushes a run's sign-in once, whatever requests replace each other under it: the card is the run's, named by its first request", async () => {
    const seen = notifier(1);
    seen.notifier.noticed({ type: "run_start", runId: "run-1", title: "Book a flight", at: 1, thread: "side-7" });
    const next = { ...SIGNIN, requestId: "BBBBBBBBBBBBBBBBBBBBBB" };
    const third = { ...SIGNIN, requestId: "CCCCCCCCCCCCCCCCCCCCCC" };
    seen.notifier.noticed(SIGNIN);
    await seen.elapse();
    // the page moved: the edge ends the request and opens the run's next in the same breath, twice
    seen.notifier.noticed({ ...SIGNIN, state: "ended" });
    seen.notifier.noticed(next);
    seen.notifier.noticed({ ...next, state: "ended" });
    seen.notifier.noticed(third);
    await seen.elapse();
    expect(seen.notices.map((notice) => (notice?.kind === "card" ? [notice.ask, notice.thread] : undefined))).toEqual([[SIGNIN.requestId, "side-7"]]);
    // the person answers it: that is the card's end, and a sign-in the run needs later is a new push
    seen.notifier.noticed({ ...third, state: "filled" });
    seen.notifier.noticed({ ...next, requestId: "DDDDDDDDDDDDDDDDDDDDDD" });
    await seen.elapse();
    expect(seen.notices.map((notice) => (notice?.kind === "card" ? notice.ask : undefined))).toEqual([SIGNIN.requestId, "DDDDDDDDDDDDDDDDDDDDDD"]);
  });

  it("pushes again for a sign-in that opens after the card stood ended with nothing replacing it, and after the run's end", async () => {
    const seen = notifier(1);
    seen.notifier.noticed(SIGNIN);
    await seen.elapse();
    seen.notifier.noticed({ ...SIGNIN, state: "ended" });
    seen.clock.now += 5 * 60_000;
    seen.notifier.noticed({ ...SIGNIN, requestId: "BBBBBBBBBBBBBBBBBBBBBB" });
    await seen.elapse();
    seen.notifier.noticed(RUN_DONE);
    seen.notifier.noticed({ ...SIGNIN, requestId: "CCCCCCCCCCCCCCCCCCCCCC" });
    await seen.elapse();
    expect(seen.notices.map((notice) => (notice?.kind === "card" ? notice.ask : undefined))).toEqual([
      SIGNIN.requestId,
      "BBBBBBBBBBBBBBBBBBBBBB",
      "CCCCCCCCCCCCCCCCCCCCCC",
    ]);
  });

  it("pushes again when the run's next request is for another site: one push stands for one site", async () => {
    const seen = notifier(1);
    seen.notifier.noticed(SIGNIN);
    await seen.elapse();
    seen.notifier.noticed({ ...SIGNIN, state: "ended" });
    seen.notifier.noticed({ ...SIGNIN, requestId: "BBBBBBBBBBBBBBBBBBBBBB", top: "https://accounts.other.test/login" });
    await seen.elapse();
    expect(seen.notices.map((notice) => (notice?.kind === "card" ? notice.ask : undefined))).toEqual([SIGNIN.requestId, "BBBBBBBBBBBBBBBBBBBBBB"]);
  });

  it("pushes once for a run's card that moves to a sibling host of its site, and again for another site: the card keys sites by registrable domain", async () => {
    // the core's rule for a two-label suffix such as co.uk: the stand-in reads the last two labels, or three after a known second-level suffix
    const domain = (host: string): string => {
      const labels = host.split(".");
      return labels.slice(-(labels.at(-2) === "co" ? 3 : 2)).join(".");
    };
    const seen = notifier(1, { siteOf: domain });
    const asks = () => seen.notices.map((notice) => (notice?.kind === "card" ? notice.ask : undefined));
    seen.notifier.noticed({ ...SIGNIN, top: "https://www.evernote.com/Login.action" });
    await seen.elapse();
    seen.notifier.noticed({ ...SIGNIN, state: "ended", top: "https://www.evernote.com/Login.action" });
    seen.notifier.noticed({ ...SIGNIN, requestId: "BBBBBBBBBBBBBBBBBBBBBB", top: "https://accounts.evernote.com/login" });
    await seen.elapse();
    expect(asks()).toEqual([SIGNIN.requestId]);
    seen.notifier.noticed({ ...SIGNIN, state: "ended", requestId: "BBBBBBBBBBBBBBBBBBBBBB", top: "https://accounts.evernote.com/login" });
    seen.notifier.noticed({ ...SIGNIN, requestId: "CCCCCCCCCCCCCCCCCCCCCC", top: "https://accounts.example.co.uk/login" });
    await seen.elapse();
    expect(asks()).toEqual([SIGNIN.requestId, "CCCCCCCCCCCCCCCCCCCCCC"]);
  });

  it("keys a card by the page's host when no registrable domain can be read", async () => {
    const seen = notifier(1, { siteOf: () => undefined });
    seen.notifier.noticed({ ...SIGNIN, top: "https://www.evernote.com/" });
    await seen.elapse();
    seen.notifier.noticed({ ...SIGNIN, state: "ended", top: "https://www.evernote.com/" });
    seen.notifier.noticed({ ...SIGNIN, requestId: "BBBBBBBBBBBBBBBBBBBBBB", top: "https://accounts.evernote.com/login" });
    await seen.elapse();
    expect(seen.notices.map((notice) => (notice?.kind === "card" ? notice.ask : undefined))).toEqual([SIGNIN.requestId, "BBBBBBBBBBBBBBBBBBBBBB"]);
  });

  it("does not ask for a browser opened for the person (rule 505): an offer, not a wait", async () => {
    const { notifier: notify, asked, elapse } = notifier(1);
    notify.noticed({ type: "run_start", runId: "run-5", title: "Open example.com", at: 1 });
    notify.noticed({ type: "run_update", runId: "run-5", state: "waiting", handover: true, open: true, site: "example.com" });
    await elapse();
    expect(asked).toEqual([]);
  });
});

describe("askTitle", () => {
  it("says each kind of ask in one plain line of the words its card shows", () => {
    expect(askTitle({ kind: "approval", action: "paying Shop $4.50" })).toBe("Needs your OK: paying Shop $4.50");
    expect(askTitle({ kind: "approval", task: "Check my flights" })).toBe("Needs your OK: Check my flights");
    expect(askTitle({ kind: "approval" })).toBe("Needs your OK");
    expect(askTitle({ kind: "question", question: "Which **time** suits you?" })).toBe("Which time suits you?");
    expect(askTitle({ kind: "routine" })).toBe("Needs your OK: a routine");
    expect(askTitle({ kind: "confirm", command: "email send" })).toBe("Needs your OK: email send");
    expect(askTitle({ kind: "signin", site: "www.example.com" })).toBe("Sign in to www.example.com");
    expect(askTitle({ kind: "payment" })).toBe("Payment to approve");
    expect(askTitle({ kind: "handover", task: "Check my flights" })).toBe("Take control: Check my flights");
    expect(askTitle({ kind: "handover" })).toBe("Take control");
    expect(askTitle({ kind: "coding", line: "A coding session is waiting for you." })).toBe("A coding session is waiting for you.");
  });

  it("never holds a code or username of a Vault request, a card's name or number, a level, or the details asked for", () => {
    const username = "jack.kim@example.com";
    const asks: VaultAsk[] = [
      { what: "login", op: "add", site: "netflix.com", username },
      { what: "login", op: "edit", site: "netflix.com", username },
      { what: "login", op: "add", username },
      { what: "card", op: "edit", name: "Visa 4242 4242 4242 4242" },
      { what: "autonomy", level: "transcendence" },
      { what: "details", fields: ["passport", "dob"] },
    ];
    const lines = asks.map((ask) => askTitle({ kind: "vault", ask }));
    expect(lines).toEqual([
      "Add a login to your Vault for netflix.com",
      "Update a login in your Vault for netflix.com",
      "Add a login to your Vault",
      "Update a card in your Vault",
      "Change how much your Sylo does on its own",
      "Your details are needed",
    ]);
    const joined = lines.join("\n");
    for (const secret of [username, "jack.kim", "4242", "Visa", "transcendence", "passport", "dob"]) {
      expect(joined).not.toContain(secret);
    }
  });

  it("takes a site only as a bare host: a path, a query, a user or a port in it leaves the site out", () => {
    for (const site of ["www.example.com/account", "www.example.com?next=checkout", "user@www.example.com", "www.example.com:8443", "not a host"]) {
      expect(askTitle({ kind: "signin", site })).toBe("Sign in needed");
      expect(askTitle({ kind: "vault", ask: { what: "login", op: "add", site } })).toBe("Add a login to your Vault");
    }
  });

  it("names the site a sign-in is on by its host alone, never a path, a query, a user or a host the card does not show", async () => {
    const { notifier: notify, notices, elapse } = notifier(0, { agent: AGENT });
    notify.noticed(SIGNIN);
    const withUser = new URL("https://www.example.com:8443/account");
    withUser.search = "?next=checkout";
    withUser.username = "user";
    withUser.password = "hunter2";
    // each of another task: a task's sign-in is one push (below), so these are three tasks'
    notify.noticed({ ...SIGNIN, requestId: "CCCCCCCCCCCCCCCCCCCCCC", runId: "run-2", top: withUser.href });
    notify.noticed({ ...SIGNIN, requestId: "DDDDDDDDDDDDDDDDDDDDDD", runId: "run-3", top: "not a url" });
    await elapse();
    const texts = notices.map((notice) => (notice?.kind === "card" ? notice.text : undefined));
    expect(texts).toEqual(["Sign in to www.example.com", "Sign in to www.example.com", "Sign in needed"]);
    for (const leaked of ["secret", "billing", "account", "hunter2", "checkout", "8443", "login.example.com"]) {
      expect(JSON.stringify(notices)).not.toContain(leaked);
    }
  });

  it("says an approval by the words the desk reads from the open card and, with none, by its task, and never by the sealed action bytes", async () => {
    const withWords = notifier(0, { agent: AGENT, words: () => "sending an email to ann@example.com" });
    withWords.notifier.noticed(APPROVAL);
    await withWords.elapse();
    expect(JSON.stringify(withWords.notices)).toContain("Needs your OK: sending an email to ann@example.com");
    const throws = notifier(0, { agent: AGENT, words: () => Reflect.get({}, "x").y });
    throws.notifier.noticed(RUN_STARTED);
    throws.notifier.noticed(APPROVAL);
    await throws.elapse();
    expect(JSON.stringify(throws.notices)).toContain("Needs your OK: Check my flights");
    expect(JSON.stringify(throws.notices)).not.toContain("AAAA");
  });
});

describe("the notice an ask carries", () => {
  it("says a coding session's fixed words, as a card, and nothing else", async () => {
    const { notifier: notify, notices, asked, elapse } = notifier(0, { agent: AGENT });
    notify.says({ id: "code1", open: () => true }, "A coding session is asking before it uses a tool.");
    await elapse();
    expect(asked).toEqual(["card"]);
    expect(JSON.stringify(notices)).toContain("A coding session is asking before it uses a tool.");
    expect(notices).toEqual([expect.objectContaining({ kind: "card", ask: "code1" })]);
  });

  it("names the coding session in the notice only when every device reads it, and a key that is not a session key never", async () => {
    const session = "00000000-0000-4000-8000-00000000000b";
    const run = `r${"0".repeat(15)}b`;
    const told = async (key: string | undefined, options: Parameters<typeof notifier>[1]) => {
      const { notifier: notify, notices, elapse } = notifier(0, options);
      notify.says({ id: "code1a1a1a1a", open: () => true, session: key }, "A coding session is waiting for you.");
      await elapse();
      return notices;
    };
    expect(await told(session, { agent: AGENT, sessionNotices: () => true })).toEqual([
      expect.objectContaining({ kind: "card", ask: "code1a1a1a1a", session }),
    ]);
    expect(await told(run, { agent: AGENT, sessionNotices: () => true })).toEqual([expect.objectContaining({ session: run })]);
    // a device that does not read it is among the person's, or the host does not say: today's notice, with no session
    for (const options of [{ agent: AGENT, sessionNotices: () => false }, { agent: AGENT }]) {
      const [notice] = await told(session, options);
      expect(notice).toBeDefined();
      expect(notice).not.toHaveProperty("session");
      expect(notice).toMatchObject({ kind: "card", ask: "code1a1a1a1a", text: "A coding session is waiting for you." });
    }
    // never guessed: a key of another shape leaves the key out and keeps the notice
    for (const bad of ["../etc", "r0123", "00000000-0000-4000-8000-00000000000g", "a b", "x".repeat(65), ""]) {
      const [notice] = await told(bad, { agent: AGENT, sessionNotices: () => true });
      expect(notice).toBeDefined();
      expect(notice).not.toHaveProperty("session");
    }
    // a card that is not a coding session's names none
    const { notifier: notify, notices, elapse } = notifier(0, { agent: AGENT, sessionNotices: () => true });
    notify.ask({ id: "card1", title: "Needs your OK", open: () => true });
    await elapse();
    expect(notices[0]).not.toHaveProperty("session");
  });

  it("puts the session's key only in what is sealed: the backend is told the kind and an envelope, nothing of the key", async () => {
    const session = "00000000-0000-4000-8000-00000000000c";
    const { notifier: notify, sealedNotices, notices, asked, elapse } = notifier(0, { agent: AGENT, sessionNotices: () => true });
    notify.says({ id: "code2b2b2b2b", open: () => true, session }, "A coding session needs you at your computer.");
    await elapse();
    // the key goes into the notice handed to the seal, and nowhere else
    expect(sealedNotices).toEqual([expect.objectContaining({ session })]);
    expect(notices).toEqual([expect.objectContaining({ session })]);
    expect(asked).toEqual(["card"]);
  });

  it("says your Sylo's messages in the window as plain trimmed words with their lines, the newest five, oldest first, under its name", async () => {
    const { notifier: notify, notices, elapse } = notifier(0, { agent: AGENT });
    notify.noticed(message(1, "**Booked** for 8. [Menu](https://example.com/menu)"));
    for (let seq = 2; seq <= 7; seq++) {
      notify.noticed(message(seq, `  Message ${seq}\n\nwith *a* second line  `));
    }
    await elapse();
    expect(notices).toEqual([
      {
        v: 1,
        kind: "message",
        agent: AGENT,
        at: expect.any(Number),
        items: [3, 4, 5, 6, 7].map((seq) => ({ seq, text: `Message ${seq}\nwith a second line` })),
      },
    ]);
  });

  it("seals the time it was sealed inside, so a phone can tell a notice replayed long after", async () => {
    const { notifier: notify, notices, clock, elapse } = notifier(0, { agent: AGENT });
    clock.now += 12_345;
    notify.noticed(message(1, "Done."));
    await elapse();
    expect(notices).toEqual([{ v: 1, kind: "message", agent: AGENT, at: clock.now, items: [{ seq: 1, text: "Done." }] }]);
  });

  it("keeps the name it sealed with when the host stops giving one before the ask (a routine's run ended inside the window), and not into the next window", async () => {
    const options: { agent?: string | undefined } = { agent: AGENT };
    const { notifier: notify, notices, sealedNotices, elapse, clock } = notifier(0, options);
    notify.noticed(message(1, "Done."));
    options.agent = undefined;
    await elapse();
    expect(notices.map((notice) => notice?.kind === "message" && notice.agent)).toEqual([AGENT]);
    // The words did not change, so nothing was sealed again for the ask.
    expect(sealedNotices).toHaveLength(1);
    clock.now += 2 * 60 * 60_000;
    notify.noticed(message(2, "Later."));
    await elapse();
    expect(notices.at(-1)?.kind === "message" && notices.at(-1)?.agent).toBe("Your Sylo");
  });

  it("skips a message with nothing readable, falls back to Your Sylo as the name, and cuts a long one at a word", async () => {
    const { notifier: notify, notices, elapse } = notifier();
    notify.noticed(message(1, "```\ncode only\n```"));
    notify.noticed(message(2, `${"word ".repeat(100)}end`));
    await elapse();
    const [notice] = notices;
    expect(notice?.kind === "message" && notice.agent).toBe("Your Sylo");
    expect(notice?.kind === "message" && notice.items.map((item) => item.seq)).toEqual([2]);
    expect(notice?.kind === "message" && [...(notice.items[0]?.text ?? "")].length).toBeLessThanOrEqual(240);
    expect(notice?.kind === "message" && notice.items[0]?.text.endsWith("…")).toBe(true);
  });

  it("asks without a notice when nothing readable is left, or when it cannot seal", async () => {
    const unreadable = notifier(0, { agent: AGENT });
    unreadable.notifier.noticed(message(1, "```\ncode only\n```"));
    await unreadable.elapse();
    expect(unreadable.asked).toEqual(["message"]);
    expect(unreadable.notices).toEqual([undefined]);
    const locked = notifier(0, { agent: AGENT, sealable: false });
    locked.notifier.noticed(message(1, "Booked."));
    await locked.elapse();
    expect(locked.asked).toEqual(["message"]);
    expect(locked.notices).toEqual([undefined]);
  });

  it("seals the words as they come, so keys dropped before the window ends (a routine's) still leave the notice sealed", async () => {
    const options = { agent: AGENT, sealable: true };
    const { notifier: notify, notices, sealedNotices, elapse } = notifier(0, options);
    notify.noticed(message(1, "First."));
    notify.noticed(message(2, "Second."));
    options.sealable = false;
    await elapse();
    expect(sealedNotices).toHaveLength(2);
    expect(notices).toEqual([
      {
        v: 1,
        kind: "message",
        agent: AGENT,
        at: expect.any(Number),
        items: [
          { seq: 1, text: "First." },
          { seq: 2, text: "Second." },
        ],
      },
    ]);
    // A message after the keys went is not in it, but the ask still carries the words that were sealed.
    options.sealable = true;
    const late = notifier(0, options);
    late.notifier.noticed(message(1, "Before."));
    options.sealable = false;
    late.notifier.noticed(message(2, "After."));
    await late.elapse();
    expect(late.notices).toEqual([{ v: 1, kind: "message", agent: AGENT, at: expect.any(Number), items: [{ seq: 1, text: "Before." }] }]);
  });

  it("asks without a notice when sealing throws", async () => {
    const asked: (SealedNotice | undefined)[] = [];
    const logged: string[] = [];
    const lasting: Promise<void>[] = [];
    const kept = new Map<string, unknown>();
    const notify = new Notifier({
      kv: { get: <T>(key: string) => kept.get(key) as T | undefined, put: (key, value) => void kept.set(key, value), delete: (key) => kept.delete(key) },
      log: (event) => void logged.push(event),
      clients: () => 0,
      seal: () => {
        throw new Error("your Sylo holds no keys for this");
      },
      ask: (_kind, notice) => {
        asked.push(notice);
        return Promise.resolve({ ok: true, sent: 1 });
      },
      keepAlive: (work) => void lasting.push(work),
      now: () => 1_790_000_000_000,
      wait: () => Promise.resolve(),
    });
    notify.noticed(message(1, "Booked."));
    await Promise.all(lasting);
    expect(asked).toEqual([undefined]);
    expect(logged).toContain("notify.unsealed");
  });

  it("uses the newest message's thread and only its items", async () => {
    const { notifier: notify, notices, elapse } = notifier(0, { agent: AGENT });
    notify.noticed(message(1, "In the side chat.", "side-1"));
    notify.noticed(message(2, "In the main chat."));
    notify.noticed(message(3, "Also main."));
    await elapse();
    expect(notices).toEqual([
      {
        v: 1,
        kind: "message",
        agent: AGENT,
        at: expect.any(Number),
        items: [
          { seq: 2, text: "In the main chat." },
          { seq: 3, text: "Also main." },
        ],
      },
    ]);
    const side = notifier(0, { agent: AGENT });
    side.notifier.noticed(message(1, "Main one."));
    side.notifier.noticed(message(2, "Side one.", "side-1"));
    await side.elapse();
    expect(side.notices).toEqual([{ v: 1, kind: "message", agent: AGENT, at: expect.any(Number), thread: "side-1", items: [{ seq: 2, text: "Side one." }] }]);
  });

  it("names the side chat a question was asked in, so the notice opens that chat and not the main one", async () => {
    const asked = (thread?: string): ServerFrame => ({
      type: "card",
      cardId: "c1",
      kind: "choice",
      state: "open",
      title: "Which table?",
      options: [{ id: "a", label: "Window" }],
      multiple: false,
      ...(thread === undefined ? {} : { thread }),
    });
    const side = notifier(0, { agent: AGENT });
    side.notifier.noticed(asked("side-1"));
    await side.elapse();
    expect(side.notices).toEqual([{ v: 1, kind: "card", agent: AGENT, at: expect.any(Number), thread: "side-1", ask: "c1", text: "Which table?" }]);
    const main = notifier(0, { agent: AGENT });
    main.notifier.noticed(asked());
    await main.elapse();
    expect(main.notices).toEqual([{ v: 1, kind: "card", agent: AGENT, at: expect.any(Number), ask: "c1", text: "Which table?" }]);
  });

  it("drops the oldest messages until the notice fits an envelope", async () => {
    const { notifier: notify, notices, elapse } = notifier(0, { agent: AGENT });
    // Four-byte characters: five messages of 240 are far past what an envelope holds.
    for (let seq = 1; seq <= 5; seq++) {
      notify.noticed(message(seq, "🌟".repeat(239)));
    }
    await elapse();
    const [notice] = notices;
    expect(notice?.kind).toBe("message");
    const items = notice?.kind === "message" ? notice.items : [];
    expect(items.length).toBeGreaterThanOrEqual(1);
    expect(items.length).toBeLessThan(5);
    expect(items.at(-1)?.seq).toBe(5);
    expect(new TextEncoder().encode(notice === undefined ? undefined : noticePlaintext(notice)).length).toBeLessThanOrEqual(NOTICE_PLAINTEXT_BYTES);
  });

  it("says a card in one line from what its frame carries", async () => {
    const lines: [ServerFrame, string][] = [
      [
        { type: "card", cardId: "c1", kind: "choice", state: "open", title: "Which **time** suits you?", options: [{ id: "a", label: "8" }], multiple: false },
        "Which time suits you?",
      ],
      [{ type: "card", cardId: "c1", kind: "approval", state: "open", action: "AAAA", expires: 9 }, "Needs your OK"],
      [{ type: "confirm_card", cardId: "c2", state: "open", what: "command", command: "email send", flags: {}, expires: 9 }, "Needs your OK: email send"],
      [{ type: "confirm_card", cardId: "c2", state: "open", what: "routine", routine: "AAAAAAAAAAAAAAAAAAAAAA", expires: 9 }, "Needs your OK: a routine"],
      [
        {
          type: "signin",
          state: "open",
          requestId: "AAAAAAAAAAAAAAAAAAAAAA",
          runId: "run-1",
          fill: "AAAAAAAAAAAAAAAAAAAAAA",
          key: "AAAA",
          origin: "https://login.example.com",
          top: "https://www.example.com",
          field: "password",
          username: true,
          expires: 9,
        },
        "Sign in to www.example.com",
      ],
      [
        {
          type: "pay",
          state: "open",
          requestId: "AAAAAAAAAAAAAAAAAAAAAA",
          runId: "run-1",
          top: "https://shop.example.com",
          merchant: "example.com",
          amount: 2499,
          currency: "USD",
          recogniser: "stripe",
          host: "api.stripe.com",
          expires: 9,
        },
        "Payment to approve",
      ],
    ];
    for (const [frame, text] of lines) {
      const { notifier: notify, notices, elapse } = notifier(0, { agent: AGENT });
      notify.noticed(message(1, "Something."));
      notify.noticed(frame);
      await elapse();
      const ask = idOf(frame);
      // the ask is told alone: a message in the same window is not also pushed
      expect(notices, text).toEqual([{ v: 1, kind: "card", agent: AGENT, at: expect.any(Number), ask, text }]);
    }
  });

  it("names the routine a routine card or its confirmation waits on, by the title keys can open, and only says a routine when they cannot", async () => {
    const card: ServerFrame = {
      type: "card",
      cardId: "card-1",
      kind: "routine",
      state: "open",
      schedule: { at: [450], tz: "UTC" },
      scopes: ["core"],
      expires: 9,
    };
    const confirm: ServerFrame = { type: "confirm_card", cardId: "c2", state: "open", what: "routine", routine: "AAAAAAAAAAAAAAAAAAAAAA", expires: 9 };
    const titles: Record<string, string | undefined> = { "card-1": "Watch **iPhone** price", AAAAAAAAAAAAAAAAAAAAAA: "Morning brief" };
    const seen: unknown[] = [];
    // A lookup that notes what it was asked.
    const recording = (ref: { card: string } | { routine: string }): string | undefined => {
      seen.push(ref);
      return titles["card" in ref ? ref.card : ref.routine];
    };
    const cases: [ServerFrame, ((ref: { card: string } | { routine: string }) => string | undefined) | undefined, string][] = [
      [card, recording, "Needs your OK: Watch iPhone price"],
      [confirm, recording, "Needs your OK: Morning brief"],
      // No keys to open it, no lookup at all, a lookup that throws, or a title with nothing readable in it.
      [card, () => undefined, "Needs your OK: a routine"],
      [confirm, undefined, "Needs your OK: a routine"],
      [card, () => Reflect.get({}, "x").y, "Needs your OK: a routine"],
      [card, () => "```\ncode\n```", "Needs your OK: a routine"],
      // A long title is cut at a word with an ellipsis, on one line, at 60 code points: a name, not a sentence.
      [
        card,
        () => `Check ${"the airline fares to Lisbon ".repeat(12)}`,
        expect.stringMatching(/^Needs your OK: Check the airline fares.*\u2026$/) as unknown as string,
      ],
    ];
    for (const [frame, titleOf, text] of cases) {
      const { notifier: notify, notices, elapse } = notifier(0, { agent: AGENT, ...(titleOf === undefined ? {} : { titles: titleOf }) });
      notify.noticed(frame);
      await elapse();
      expect(notices).toEqual([{ v: 1, kind: "card", agent: AGENT, at: expect.any(Number), ask: idOf(frame), text }]);
    }
    // A card is asked after by its own id, a confirmation by the routine's.
    expect(seen).toEqual([{ card: "card-1" }, { routine: "AAAAAAAAAAAAAAAAAAAAAA" }]);
  });

  it("says a task by the title its run started with, and a to-do it completed from what it saw plainly", async () => {
    const started: ServerFrame = { type: "run_start", runId: "run-1", title: "Book **dinner** for two", at: 1, thread: "side-2" };
    const { notifier: notify, notices, elapse } = notifier(0, { agent: AGENT });
    notify.noticed(started);
    notify.noticed(message(3, "Done, it is booked.", "side-2", "run-1"));
    notify.noticed(RUN_DONE);
    await elapse();
    // The first line of what it wrote in that chat goes under the task's own line.
    expect(notices).toEqual([
      { v: 1, kind: "task", agent: AGENT, at: expect.any(Number), thread: "side-2", text: "Finished: Book dinner for two\nDone, it is booked." },
    ]);
    // A message of another run, even in the same chat, is not its result; and a long result is cut so the whole line stays within the notice's limit.
    const other = notifier(0, { agent: AGENT });
    other.notifier.noticed(started);
    other.notifier.noticed(message(3, "Unrelated, from another run of the chat.", "side-2", "run-2"));
    other.notifier.noticed(RUN_DONE);
    await other.elapse();
    expect(other.notices).toEqual([{ v: 1, kind: "task", agent: AGENT, at: expect.any(Number), thread: "side-2", text: "Finished: Book dinner for two" }]);
    const long = notifier(0, { agent: AGENT });
    long.notifier.noticed({ ...started, title: "Checking TBD booking" });
    long.notifier.noticed(message(4, `2 tables free at 8pm, ${"and a long list of other times ".repeat(10)}\n\nA second paragraph.`, "side-2", "run-1"));
    long.notifier.noticed(RUN_DONE);
    await long.elapse();
    const text = long.notices[0]?.kind === "task" ? long.notices[0].text : "";
    expect(text.startsWith("Finished: Checking TBD booking\n2 tables free at 8pm, and a long")).toBe(true);
    expect([...text].length).toBeLessThanOrEqual(160);
    expect(text.endsWith("\u2026")).toBe(true);
    expect(text).not.toContain("second paragraph");
    const unknown = notifier(0, { agent: AGENT });
    unknown.notifier.noticed({ ...RUN_DONE, runId: "run-9" });
    await unknown.elapse();
    expect(unknown.notices).toEqual([{ v: 1, kind: "task", agent: AGENT, at: expect.any(Number), text: "Finished a task" }]);
    const todo = notifier(0, { agent: AGENT });
    todo.notifier.wants("task");
    await todo.elapse();
    expect(todo.notices).toEqual([{ v: 1, kind: "task", agent: AGENT, at: expect.any(Number), text: "Finished a to-do" }]);
  });

  it("says a task, and the line under it, as the words alone: a model's emoji and marks never reach a notification", async () => {
    const { notifier: notify, notices, elapse } = notifier(0, { agent: AGENT });
    notify.noticed({ type: "run_start", runId: "run-1", title: "🖱️ **MX Master 3S** prices 🔔", at: 1, thread: "side-2" });
    notify.noticed(message(3, "🖱️ **Got** both shops 🔔", "side-2", "run-1"));
    notify.noticed(RUN_DONE);
    await elapse();
    expect(notices).toEqual([
      { v: 1, kind: "task", agent: AGENT, at: expect.any(Number), thread: "side-2", text: "Finished: MX Master 3S prices\nGot both shops" },
    ]);
  });

  it("keeps a task's words sealed before its run's message when the keys went by the time that message lands", async () => {
    const options = { agent: AGENT, sealable: true };
    const { notifier: notify, notices, elapse } = notifier(0, options);
    notify.noticed({ type: "run_start", runId: "run-1", title: "Book dinner", at: 1 });
    notify.noticed(RUN_DONE_OF("run-1"));
    options.sealable = false;
    notify.noticed(message(3, "Booked for 8.", undefined, "run-1"));
    await elapse();
    expect(notices).toEqual([{ v: 1, kind: "task", agent: AGENT, at: expect.any(Number), text: "Finished: Book dinner" }]);
  });

  it("does not seal words sealed under the conversation again under core", async () => {
    const { notifier: notify, notices, elapse } = notifier(0, { agent: AGENT, scopes: ["conversation", "core", "core"] });
    notify.noticed(message(1, "From the session."));
    // The session's keys went and a routine's release holds core: the earlier words stay as they were sealed.
    notify.noticed(message(2, "From the routine."));
    await elapse();
    expect(notices).toEqual([{ v: 1, kind: "message", agent: AGENT, at: expect.any(Number), items: [{ seq: 1, text: "From the session." }] }]);
  });

  it("forgets the titles of the oldest runs past a bound", async () => {
    const { notifier: notify, notices, elapse } = notifier(0, { agent: AGENT });
    for (let run = 0; run < 200; run++) {
      notify.noticed({ type: "run_start", runId: `run-${run}`, title: `Task ${run}`, at: run });
    }
    notify.noticed({ ...RUN_DONE, runId: "run-0" });
    await elapse();
    expect(notices).toEqual([{ v: 1, kind: "task", agent: AGENT, at: expect.any(Number), text: "Finished a task" }]);
  });

  it("keeps the notice out of storage", async () => {
    const { notifier: notify, kept, elapse } = notifier(0, { agent: AGENT });
    notify.noticed(message(1, "A private word."));
    await elapse();
    expect(JSON.stringify([...kept])).not.toContain("private");
  });
});

function serve(backend: TestBackend): void {
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    const request = new Request(input, init);
    return request.url.startsWith(`${TEST_BACKEND_URL}/`) ? backend.handle(request) : real(input, init);
  });
}

/**
 * What the backend keeps for `person` but the sticker book, which the turns' first words and the name now earn beside every conversation
 * (stickers.ts): the book has tests of its own (sealed-stickers.test.ts, sealed-sticker-detectors.test.ts).
 */
function keptBesideStickers(backend: TestBackend, person: TestPerson): KeptRecord[] {
  return backend.recordsOf(person).filter((record) => record.kind !== "stickers" && record.kind !== "todos");
}

function use(scripted: ScriptedModel): void {
  model.streamFn = scripted.streamFn;
}

function activationKeyOf(frames: readonly ServerFrame[]): string {
  const found = frames.find((frame) => frame.type === "welcome");
  if (found?.type !== "welcome" || found.activationKey === undefined) {
    throw new Error("no activation key");
  }
  return found.activationKey;
}

async function signedIn(person: TestPerson, minor = 0, zone?: string): Promise<Device> {
  const device = await connect(person.name);
  if (zone !== undefined) {
    device.send({ type: "hello", minor, afterSeq: 0, client: "test/1.0", zone });
  }
  const { id: _, ...session } = person.session(activationKeyOf(zone === undefined ? await device.open(0, minor) : await device.drain()));
  device.send(session);
  return device;
}

function replies(device: Device): string[] {
  return device.arrivals.flatMap(({ frame }) => (frame.type === "message" && frame.from === "sylo" ? [frame.text] : []));
}

/** A promise a test settles when it chooses: what a scripted reply waits on before it ends. */
function gate(): { readonly held: Promise<void>; readonly release: () => void } {
  let release = (): void => undefined;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { held, release };
}

/** Waits until the Sylo has let go of every connection the test closed. */
function allClosed(name: string): Promise<void> {
  return vi.waitFor(async () => {
    const open = await runInDurableObject(syloStub(env, name), (_instance, state) => state.getWebSockets().length);
    if (open > 0) {
      throw new Error(`${open} connections open`);
    }
  });
}

/** Whether each client connection of the account's Sylo says its app is hidden (client protocol, rule 1018). */
function hiddenConnections(name: string): Promise<boolean[]> {
  return runInDurableObject(syloStub(env, name), (_instance, state) => state.getWebSockets(CLIENT_TAG).map((socket) => isHidden(socket)));
}

describe("an account's Sylo", () => {
  it("asks nothing while the person's app is connected", async () => {
    use(scriptedModel([{ text: ["Here."] }]));
    const person = new TestPerson();
    const backend = new TestBackend(person);
    serve(backend);
    const device = await signedIn(person);
    device.send({ type: "send", clientMessageId: "one", text: "Hello" });
    await vi.waitFor(() => expect(replies(device)).toEqual(["Here."]));
    expect(backend.notified).toEqual([]);
  });

  it("asks with the reply sealed to the person's devices when it lands after the app closed, and the backend sees only the envelope", async () => {
    const reply = gate();
    const canary = "cn-41d9";
    use(scriptedModel([{ text: [`First, ${canary}`], hold: reply.held }]));
    const person = new TestPerson();
    const backend = new TestBackend(person);
    serve(backend);
    const first = await signedIn(person);
    first.send({ type: "send", clientMessageId: "one", text: "Book a table" });
    await vi.waitFor(() => expect(first.arrivals.some(({ frame }) => frame.type === "ack")).toBe(true));
    first.close(1000);
    await allClosed(person.name);
    reply.release();
    await vi.waitFor(() => expect(keptBesideStickers(backend, person)).toHaveLength(2), { timeout: 8000 });
    await vi.waitFor(() => expect(backend.notified).toHaveLength(1), { timeout: 8000 });
    const body = backend.notified[0]?.body as { kind: string; notice?: { id: string; envelope: string } };
    expect(Object.keys(body).sort()).toEqual(["kind", "notice"]);
    expect(body.kind).toBe("message");
    expect(JSON.stringify(backend.notified)).not.toContain(canary);
    // The person's device opens it under the conversation scope and the id beside it, and reads what their Sylo wrote; any other id does not open it.
    const { id, envelope } = body.notice ?? { id: "", envelope: "" };
    expect(decodeBase64url(id)).toHaveLength(16);
    expect(decodeBase64url(envelope)?.length).toBeLessThanOrEqual(2304);
    const opened = person.open("conversation", noticeContext(id, "conversation"), decodeBase64url(envelope) ?? new Uint8Array());
    // Padded with spaces to a 256-byte bucket, so the envelope's length doesn't say the words' length.
    expect(new TextEncoder().encode(opened).length % NOTICE_PAD_BYTES).toBe(0);
    const notice = noticeSchema.parse(JSON.parse(opened));
    expect(notice).toMatchObject({ v: 1, kind: "message", agent: "Your Sylo", items: [{ text: `First, ${canary}` }] });
    expect(() =>
      person.open("conversation", noticeContext(encodeBase64url(new Uint8Array(16)), "conversation"), decodeBase64url(envelope) ?? new Uint8Array()),
    ).toThrow();
  }, 30_000);

  it("asks when the reply lands while the person's app is hidden for a short trip, with its connection still open (rule 1018)", async () => {
    const reply = gate();
    use(scriptedModel([{ text: ["First."], hold: reply.held }]));
    const person = new TestPerson();
    const backend = new TestBackend(person);
    serve(backend);
    const first = await signedIn(person, VISIBILITY_MINOR);
    first.send({ type: "send", clientMessageId: "one", text: "Book a table" });
    await vi.waitFor(() => expect(first.arrivals.some(({ frame }) => frame.type === "ack")).toBe(true));
    // the app goes to the background and keeps its connection: nobody is looking through it
    first.send({ type: "visibility", hidden: true });
    await vi.waitFor(async () => expect(await hiddenConnections(person.name)).toEqual([true]));
    reply.release();
    await vi.waitFor(() => expect(replies(first)).toEqual(["First."]), { timeout: 8000 });
    // the reply, and the routines a new Sylo offers beside it, which wait on the person and are told whoever is connected: a push goes either way
    await vi.waitFor(() => expect(backend.notified.length).toBeGreaterThan(0), { timeout: 8000 });
    expect(backend.notified.map(({ body }) => (body as { kind: string }).kind)).toSatisfy((kinds: string[]) =>
      kinds.every((kind) => kind === "message" || kind === "card"),
    );
    // the connection carried the reply and is open still
    expect(await hiddenConnections(person.name)).toEqual([true]);
    // back in front: it is a client connection again
    first.send({ type: "visibility", hidden: false });
    await vi.waitFor(async () => expect(await hiddenConnections(person.name)).toEqual([false]));
  }, 30_000);

  // Guard 1, in the Sylo itself: a connection that is open and in front no longer holds an ask back.
  it("pushes the routines it offers beside a reply while the person's app is connected and in front, each sealed with its ask id", async () => {
    use(scriptedModel([{ text: ["Here you go."] }]));
    const person = new TestPerson();
    const backend = new TestBackend(person);
    serve(backend);
    // (the defaults it offers are drafted in the zone the device says it is in)
    const first = await signedIn(person, VISIBILITY_MINOR, "UTC");
    first.send({ type: "send", clientMessageId: "one", text: "Hello" });
    await vi.waitFor(() => expect(replies(first)).toEqual(["Here you go."]), { timeout: 8000 });
    expect(await hiddenConnections(person.name)).toEqual([false]);
    const cards = (): { ask?: string; text: string }[] =>
      backend.notified.flatMap(({ body }) => {
        const { notice } = body as { notice?: { id: string; envelope: string } };
        if (notice === undefined) {
          return [];
        }
        const opened = person.open("conversation", noticeContext(notice.id, "conversation"), decodeBase64url(notice.envelope) ?? new Uint8Array());
        const parsed = noticeSchema.parse(JSON.parse(opened));
        return parsed.kind === "card" ? [{ ...(parsed.ask === undefined ? {} : { ask: parsed.ask }), text: parsed.text }] : [];
      });
    await vi.waitFor(() => expect(cards().length).toBeGreaterThan(0), { timeout: 8000 });
    const asks = cards();
    expect(asks.every((card) => card.ask !== undefined && card.text.startsWith("Needs your OK"))).toBe(true);
    expect(new Set(asks.map((card) => card.ask)).size).toBe(asks.length);
    // and only the backend's kind is in the clear
    expect(backend.notified.every(({ body }) => ["kind", "notice"].every((key) => key in (body as object)) || (body as { kind: string }).kind === "card")).toBe(
      true,
    );
  }, 30_000);

  it("asks again without the words when the backend is one from before notices and refuses them", async () => {
    const reply = gate();
    use(scriptedModel([{ text: ["Here."], hold: reply.held }]));
    const person = new TestPerson();
    const backend = new TestBackend(person);
    backend.refuseNotices = true;
    serve(backend);
    const first = await signedIn(person);
    first.send({ type: "send", clientMessageId: "one", text: "Hello" });
    await vi.waitFor(() => expect(first.arrivals.some(({ frame }) => frame.type === "ack")).toBe(true));
    first.close(1000);
    await allClosed(person.name);
    reply.release();
    await vi.waitFor(() => expect(backend.notified).toHaveLength(1), { timeout: 8000 });
    expect(backend.notified[0]?.body).toEqual({ kind: "message" });
  }, 30_000);
});

// A Hub tool app's notice (`sylo.notify`, apps spec, rule 18): the notifier's one boundary for them. Its seal here is a keyed scramble of the notice's own JSON, so what the
// backend is handed can be checked to hold none of the app's words, and opened again to see what the person's device would be handed.
const SCRAMBLE = 0x5a;
const scramble = (bytes: Uint8Array): Uint8Array => bytes.map((byte) => byte ^ SCRAMBLE);
const WORDS = "MARKER-notify-7c1d";

function appWorld(options: { zone?: string | undefined; sealable?: boolean; agent?: string } = {}) {
  const kept = new Map<string, unknown>();
  const pushes: { kind: NotifyKind; arg: { id: string; envelope: string } | undefined }[] = [];
  const logs: { event: string; fields: unknown }[] = [];
  const windows: (() => void)[] = [];
  const lasting: Promise<void>[] = [];
  const clock = { now: Date.UTC(2026, 10, 9, 8, 30, 0) };
  const state = { sealable: options.sealable ?? true, standing: true, answer: { ok: true, sent: 1 } as Awaited<ReturnType<NotifierHost["ask"]>> };
  const host: NotifierHost = {
    kv: {
      get: <T>(key: string) => kept.get(key) as T | undefined,
      put: (key: string, value: unknown) => void kept.set(key, value),
      delete: (key: string) => kept.delete(key),
    },
    log: (event, fields) => void logs.push({ event, fields }),
    clients: () => 1,
    agent: () => options.agent,
    zone: () => options.zone,
    seal: (notice) => {
      const plain = noticePlaintext(notice);
      return !state.sealable || plain === undefined
        ? undefined
        : { id: "AAAAAAAAAAAAAAAAAAAAAA", envelope: encodeBase64url(scramble(new TextEncoder().encode(plain))), scope: "conversation" };
    },
    ask: (kind, notice) => {
      pushes.push({ kind, arg: notice === undefined ? undefined : { ...notice } });
      return Promise.resolve(state.answer);
    },
    keepAlive: (work) => void lasting.push(work),
    now: () => clock.now,
    wait: () => new Promise<void>((resolve) => windows.push(resolve)),
  };
  const subject = new Notifier(host);
  /** One notice of `app`, its window let go. */
  const release = async (): Promise<void> => {
    windows.splice(0).forEach((resolve) => {
      resolve();
    });
    await Promise.all(lasting.splice(0));
  };
  const send = async (words: { title: string; body?: string }, app = "price-watch", from = "Price Watch") => {
    const note: AppNote = { app, from, ...words, open: () => state.standing };
    const result = subject.app(note);
    await release();
    return result;
  };
  const opened = (): Notice => {
    const arg = pushes.at(-1)?.arg;
    if (arg === undefined) {
      throw new Error("nothing was pushed with words");
    }
    return noticeSchema.parse(JSON.parse(new TextDecoder().decode(scramble(decodeBase64url(arg.envelope) ?? new Uint8Array()))));
  };
  return { notifier: subject, send, release, pushes, logs, kept, clock, state, opened, days: new AppDayCounts(() => clock.now, host.kv) };
}

describe("a Hub app's notice (sylo.notify)", () => {
  it("notify.sealed: the backend is asked as a message with an envelope that holds none of the app's words, and the envelope opens to the app notice", async () => {
    const w = appWorld({ agent: AGENT });
    expect(await w.send({ title: `Price dropped ${WORDS}`, body: `Now 41.50 ${WORDS}` })).toEqual({ ok: true });
    expect(w.pushes).toHaveLength(1);
    expect(w.pushes[0]?.kind).toBe("message");
    expect(Object.keys(w.pushes[0]?.arg ?? {}).sort()).toEqual(["envelope", "id"]);
    expect(JSON.stringify(w.pushes)).not.toContain(WORDS);
    // Nor in the envelope's own bytes, read as text: what the backend carries is the sealed record, not the notice.
    for (const each of w.pushes) {
      expect(new TextDecoder().decode(decodeBase64url(each.arg?.envelope ?? "") ?? new Uint8Array())).not.toContain(WORDS);
    }
    expect(JSON.stringify(w.logs)).not.toContain(WORDS);
    expect(w.opened()).toEqual({
      v: 1,
      kind: "app",
      agent: AGENT,
      at: w.clock.now,
      app: "price-watch",
      from: "Price Watch",
      title: `Price dropped ${WORDS}`,
      body: `Now 41.50 ${WORDS}`,
    });
  });

  it("is pushed once its window has ended, whatever connection is open, and as a message of its own", async () => {
    const w = appWorld();
    const result = w.notifier.app({ app: "price-watch", from: "Price Watch", title: "Hello", open: () => true });
    expect(w.pushes).toEqual([]);
    await w.release();
    expect(await result).toEqual({ ok: true });
    expect(w.pushes.map((each) => each.kind)).toEqual(["message"]);
  });

  it("cleans the words: one trimmed line, invisible and direction characters gone, an empty title invalid, past 40 and 160 code points too_large", async () => {
    const w = appWorld();
    expect(await w.send({ title: "  Price\n drop\u202e\u200b  ", body: "Now\r\n41.50\u0007\t today " })).toEqual({ ok: true });
    expect(w.opened()).toMatchObject({ title: "Price drop", body: "Now 41.50 today" });
    const empty = appWorld();
    expect(await empty.send({ title: " \n\u202e " })).toEqual({ ok: false, code: "invalid" });
    expect(await empty.send({ title: "x".repeat(41) })).toEqual({ ok: false, code: "too_large" });
    expect(await empty.send({ title: "ok", body: "y".repeat(161) })).toEqual({ ok: false, code: "too_large" });
    expect(await empty.send({ title: "🌟".repeat(40), body: "🌟".repeat(160) })).toEqual({ ok: true });
    expect(empty.pushes).toHaveLength(1);
    // No body is no member; the app's name is cleaned as the words are, and is its id where nothing is left of it.
    const bare = appWorld();
    await bare.send({ title: "Hi" }, "price-watch", "\u202e \n");
    expect(bare.opened()).toEqual(expect.objectContaining({ from: "price-watch", title: "Hi" }));
    expect("body" in bare.opened()).toBe(false);
  });

  it("cleans the words as every text an app writes: fillers, variation selectors, a grapheme joiner, a joiner and tag characters are gone from the title, body and name", async () => {
    const hidden = ["\u115f", "\u1160", "\u3164", "\uffa0", "\ufe0f", "\ufe00", "\u{e0100}", "\u034f", "\u200d", "\u{e0041}"];
    for (const each of hidden) {
      const w = appWorld();
      expect(await w.send({ title: `Pri${each}ce`, body: `No${each}w` }, "price-watch", `Price${each} Watch`)).toEqual({ ok: true });
      expect(w.opened(), `U+${each.codePointAt(0)?.toString(16)}`).toMatchObject({ title: "Price", body: "Now", from: "Price Watch" });
    }
    // A title of nothing but a filler is no words to read.
    const empty = appWorld();
    expect(await empty.send({ title: "\u3164\u115f\u1160\uffa0" })).toEqual({ ok: false, code: "invalid" });
    expect(empty.pushes).toEqual([]);
  });

  it("notify.breaker: the 11th in a day, a second inside 5 minutes, the 31st across apps and one in quiet hours are each rate_limited with the seconds to wait, and none is pushed", async () => {
    // 5 minutes for each app.
    const five = appWorld();
    expect(await five.send({ title: "one" })).toEqual({ ok: true });
    five.clock.now += 60_000;
    expect(await five.send({ title: "two" })).toEqual({ ok: false, code: "rate_limited", retryAfter: 240 });
    expect(five.pushes).toHaveLength(1);
    five.clock.now += APP_NOTICE_EVERY_MS - 60_000;
    expect(await five.send({ title: "three" })).toEqual({ ok: true });
    // 10 a day for each app: the 11th, 6 minutes after the 10th, waits for the UTC midnight.
    const day = appWorld();
    for (let each = 0; each < APP_NOTICES_A_DAY; each++) {
      expect(await day.send({ title: `n${each}` }), String(each)).toEqual({ ok: true });
      day.clock.now += APP_NOTICE_EVERY_MS + 1000;
      day.notifier.opened();
    }
    const left = Math.ceil((Date.UTC(2026, 10, 10) - day.clock.now) / 1000);
    expect(await day.send({ title: "eleven" })).toEqual({ ok: false, code: "rate_limited", retryAfter: left });
    expect(day.pushes).toHaveLength(APP_NOTICES_A_DAY);
    // 30 a day across apps: three apps send ten each, a fourth app's first is the 31st.
    const across = appWorld();
    for (let round = 0; round < APP_NOTICES_A_DAY; round++) {
      for (const app of ["alpha", "beta", "gamma"]) {
        expect(await across.send({ title: "x" }, app), `${app} ${round}`).toEqual({ ok: true });
        across.clock.now += NOTIFY_EVERY_MS + 1000;
        across.notifier.opened();
      }
      across.clock.now += APP_NOTICE_EVERY_MS;
    }
    expect(across.pushes).toHaveLength(APP_NOTICES_A_DAY_ACROSS);
    const untilMidnight = Math.ceil((Date.UTC(2026, 10, 10) - across.clock.now) / 1000);
    expect(across.clock.now).toBeLessThan(Date.UTC(2026, 10, 9, 22));
    expect(await across.send({ title: "x" }, "delta")).toEqual({ ok: false, code: "rate_limited", retryAfter: untilMidnight });
    expect(across.pushes).toHaveLength(APP_NOTICES_A_DAY_ACROSS);
    // Quiet hours in the person's zone: 23:00 in New York on 9 November is 04:00 UTC on the 10th (UTC-5), and 8 hours remain of the 9.
    const quiet = appWorld({ zone: "America/New_York" });
    quiet.clock.now = Date.UTC(2026, 10, 10, 4, 0, 0);
    expect(await quiet.send({ title: "late" })).toEqual({ ok: false, code: "rate_limited", retryAfter: 9 * 3600 });
    quiet.clock.now = Date.UTC(2026, 10, 10, 8, 0, 0);
    expect(await quiet.send({ title: "early" })).toEqual({ ok: false, code: "rate_limited", retryAfter: 5 * 3600 });
    expect(quiet.pushes).toEqual([]);
    quiet.clock.now = Date.UTC(2026, 10, 10, 13, 0, 0);
    expect(await quiet.send({ title: "morning" })).toEqual({ ok: true });
    // UTC where no zone is known.
    const unknown = appWorld();
    unknown.clock.now = Date.UTC(2026, 10, 9, 23, 0, 0);
    expect(await unknown.send({ title: "late" })).toEqual({ ok: false, code: "rate_limited", retryAfter: 9 * 3600 });
    unknown.clock.now = Date.UTC(2026, 10, 9, 12, 0, 0);
    expect(await unknown.send({ title: "noon" })).toEqual({ ok: true });
  });

  it("shares the notifier's gap and hourly limit with its quiet kinds: another app's notice 5 s after waits the gap, and 20 unread in the hour hold it", async () => {
    const w = appWorld();
    expect(await w.send({ title: "a" }, "alpha")).toEqual({ ok: true });
    w.clock.now += 5000;
    expect(await w.send({ title: "b" }, "beta")).toEqual({ ok: false, code: "rate_limited", retryAfter: 10 });
    w.clock.now += NOTIFY_EVERY_MS;
    expect(await w.send({ title: "b" }, "beta")).toEqual({ ok: true });
    // The hour: twenty asks within it while nothing was opened.
    const hour = appWorld();
    hour.kept.set("notify.unread", true);
    hour.kept.set(
      "notify.asks",
      Array.from({ length: NOTIFY_UNREAD_PER_HOUR }, (_, each) => hour.clock.now - 60_000 + each),
    );
    expect(await hour.send({ title: "x" })).toEqual({ ok: false, code: "rate_limited", retryAfter: Math.ceil((60 * 60_000 - 60_000) / 1000) });
    expect(hour.pushes).toEqual([]);
  });

  it("notify.no-keys: with no keys to seal with nothing is pushed at all, not even without words, and nothing of the app's day or gap is spent", async () => {
    const w = appWorld({ sealable: false });
    expect(await w.send({ title: "x" })).toEqual({ ok: false, code: "unavailable" });
    expect(w.pushes).toEqual([]);
    expect(w.days.total("notify")).toBe(0);
    w.state.sealable = true;
    expect(await w.send({ title: "x" })).toEqual({ ok: true });
    expect(w.pushes).toHaveLength(1);
  });

  it("gives back the day and the gap when the backend does not take it, and when the app no longer stands once the window ends", async () => {
    const refused = appWorld();
    refused.state.answer = { ok: false, code: "unavailable" };
    expect(await refused.send({ title: "x" })).toEqual({ ok: false, code: "unavailable" });
    expect(refused.days.total("notify")).toBe(0);
    refused.state.answer = { ok: true, sent: 1 };
    refused.clock.now += NOTIFY_EVERY_MS;
    expect(await refused.send({ title: "x" })).toEqual({ ok: true });
    const gone = appWorld();
    gone.state.standing = false;
    expect(await gone.send({ title: "x" })).toEqual({ ok: false, code: "unavailable" });
    expect(gone.pushes).toEqual([]);
    expect(gone.days.total("notify")).toBe(0);
    gone.state.standing = true;
    expect(await gone.send({ title: "x" })).toEqual({ ok: true });
  });

  it("keeps only app ids, times and counts, and the day survives a new notifier over the same storage", async () => {
    const w = appWorld();
    await w.send({ title: WORDS, body: WORDS });
    expect(JSON.stringify([...w.kept])).not.toContain(WORDS);
    expect(w.days.total("notify")).toBe(1);
    expect(w.kept.get("notify.app.last")).toEqual({ "price-watch": w.clock.now });
  });
});

describe("the quiet hours", () => {
  it("run from 22:00 to 08:00 in the person's zone, and in UTC where none is known or the zone is not one", () => {
    const at = (hour: number, minute = 0) => Date.UTC(2026, 10, 9, hour, minute, 0);
    expect(quietSeconds(at(12), undefined)).toBeUndefined();
    expect(quietSeconds(at(8), undefined)).toBeUndefined();
    expect(quietSeconds(at(7, 59), undefined)).toBe(60);
    expect(quietSeconds(at(22), undefined)).toBe(10 * 3600);
    expect(quietSeconds(at(23, 30), undefined)).toBe(8.5 * 3600);
    expect(quietSeconds(at(0), undefined)).toBe(8 * 3600);
    expect(quietSeconds(at(23), "Not/AZone")).toBe(9 * 3600);
    // Tokyo is nine hours ahead: 13:00 UTC is 22:00 there.
    expect(quietSeconds(at(13), "Asia/Tokyo")).toBe(10 * 3600);
    expect(quietSeconds(at(12), "Asia/Tokyo")).toBeUndefined();
  });
});

describe("a quiet ask held back while a connection counts as watching", () => {
  const words = (notice: Notice | undefined): string[] => (notice?.kind === "message" ? notice.items.map((item) => item.text) : []);
  const later: ServerFrame = { type: "message", seq: 3, at: 2, from: "sylo", text: "And the car is booked.", messageId: "m-2" };

  // Breaks if the held reply is dropped when its connection turns out dead: the person is never told.
  it("is asked once, with its words, when every watching connection went silent, and not again", async () => {
    const { notifier: notify, asked, notices, clock, elapse } = notifier(1, { watching: () => true });
    notify.noticed(SYLO_MESSAGE);
    await elapse();
    expect(asked).toEqual([]);
    expect(notify.watchedSince()).toBe(clock.now);
    clock.clients = 0;
    notify.unwatched();
    await elapse();
    expect(asked).toEqual(["message"]);
    expect(words(notices[0])).toEqual(["Booked for 8."]);
    expect(notify.watchedSince()).toBeUndefined();
    notify.unwatched();
    await elapse();
    expect(asked).toEqual(["message"]);
  });

  it("is dropped when the connection was heard after it, or one opened: the app showed it", async () => {
    for (const read of ["seen", "opened"] as const) {
      const { notifier: notify, asked, clock, elapse } = notifier(1, { watching: () => true });
      notify.noticed(SYLO_MESSAGE);
      await elapse();
      notify[read]();
      expect(notify.watchedSince()).toBeUndefined();
      clock.clients = 0;
      notify.unwatched();
      await elapse();
      expect(asked, read).toEqual([]);
    }
  });

  it("is held by nothing when the host cannot look again (silence counts for nothing there): dropped, as before", async () => {
    const { notifier: notify, asked, clock, elapse } = notifier(1, { watching: () => false });
    notify.noticed(SYLO_MESSAGE);
    await elapse();
    expect(notify.watchedSince()).toBeUndefined();
    clock.clients = 0;
    notify.unwatched();
    await elapse();
    expect(asked).toEqual([]);
  });

  // Breaks if a hibernation between the hold and the look loses the ask: the kind is kept, content-free, and asked without words.
  it("is asked with its kind alone after a hibernation lost its words, the strongest kind held", async () => {
    const { notifier: notify, asked, notices, clock, elapse, kept, restarted } = notifier(1, { watching: () => true });
    notify.noticed(SYLO_MESSAGE);
    notify.noticed(RUN_DONE);
    await elapse();
    // nothing of what was said is kept: a time and a kind
    expect(JSON.stringify([...kept.values()])).not.toContain("Booked");
    clock.clients = 0;
    const woke = restarted();
    expect(woke.watchedSince()).toBe(clock.now);
    woke.unwatched();
    await elapse();
    expect(asked).toEqual(["task"]);
    expect(notices).toEqual([undefined]);
    woke.unwatched();
    await elapse();
    expect(asked).toEqual(["task"]);
  });

  it("goes with the next ask once its connection went silent, in one push and in order", async () => {
    const { notifier: notify, asked, notices, clock, elapse } = notifier(1, { watching: () => true });
    notify.noticed(SYLO_MESSAGE);
    await elapse();
    clock.clients = 0;
    notify.noticed(later);
    await elapse();
    expect(asked).toEqual(["message"]);
    expect(words(notices[0])).toEqual(["Booked for 8.", "And the car is booked."]);
    notify.unwatched();
    await elapse();
    expect(asked).toEqual(["message"]);
  });

  // Breaks if a later ask's push takes what was held without the look at a keepalive answered since: a reply the app had already shown goes with it.
  it("goes with the next ask without what the app was heard after, though the look at the silence has not come yet", async () => {
    const heard = { at: 0 };
    const { notifier: notify, asked, notices, clock, elapse } = notifier(1, { watching: () => true, heard: () => heard.at });
    const held = clock.now;
    notify.noticed(SYLO_MESSAGE);
    await elapse();
    // the app's keepalive was answered after the reply, then its connection died; the alarm that would look is late
    heard.at = held + 5_000;
    clock.now += 90_000;
    clock.clients = 0;
    notify.noticed(later);
    await elapse();
    expect(asked).toEqual(["message"]);
    expect(words(notices[0])).toEqual(["And the car is booked."]);
    expect(notify.watchedSince()).toBeUndefined();
  });

  it("goes with the next ask, words and all, when the app was last heard before it was held", async () => {
    const heard = { at: 0 };
    const { notifier: notify, asked, notices, clock, elapse } = notifier(1, { watching: () => true, heard: () => heard.at });
    heard.at = clock.now - 1_000;
    notify.noticed(SYLO_MESSAGE);
    await elapse();
    clock.now += 90_000;
    clock.clients = 0;
    notify.noticed(later);
    await elapse();
    expect(asked).toEqual(["message"]);
    expect(words(notices[0])).toEqual(["Booked for 8.", "And the car is booked."]);
  });

  // Breaks if a worded push of a later ask leaves the mark a hibernation kept: the silence's look then pushes the same news again, without words.
  it("is asked once after a hibernation when a later ask goes out first: the look at the silence asks nothing more", async () => {
    const { notifier: notify, asked, clock, elapse, restarted } = notifier(1, { watching: () => true });
    notify.noticed(SYLO_MESSAGE);
    await elapse();
    const woke = restarted();
    clock.clients = 0;
    woke.noticed(later);
    await elapse();
    expect(asked).toEqual(["message"]);
    clock.now += 2 * NOTIFY_EVERY_MS;
    woke.unwatched();
    await elapse();
    expect(asked).toEqual(["message"]);
  });

  // Breaks if a later hold moves the time of everything held: a keepalive between the two would be forgotten, and the reply the app had pushed with the other.
  it("drops only what was held before the connection was last heard, each by its own time, and keeps the rest across a hibernation", async () => {
    const { notifier: notify, asked, notices, clock, elapse, restarted } = notifier(1, { watching: () => true });
    const held = clock.now;
    notify.noticed(SYLO_MESSAGE);
    await elapse();
    clock.now += 10_000;
    notify.noticed(later);
    await elapse();
    expect(notify.watchedSince()).toBe(held);
    notify.heardAt(held + 5_000);
    expect(notify.watchedSince()).toBe(held + 10_000);
    clock.clients = 0;
    notify.unwatched();
    await elapse();
    expect(asked).toEqual(["message"]);
    expect(words(notices[0])).toEqual(["And the car is booked."]);
    // the same after a hibernation: the kind of what is left goes, and none of what was heard
    const again = notifier(1, { watching: () => true });
    again.notifier.noticed(RUN_DONE);
    await again.elapse();
    again.clock.now += 10_000;
    again.notifier.noticed(later);
    await again.elapse();
    const woke = again.restarted();
    woke.heardAt(again.clock.now - 5_000);
    again.clock.clients = 0;
    woke.unwatched();
    await again.elapse();
    expect(again.asked).toEqual(["message"]);
    void restarted;
  });
});
