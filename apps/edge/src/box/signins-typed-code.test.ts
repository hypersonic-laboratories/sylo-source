// A code typed in a chat (the client protocol, rule 744, the edge half). A message of code shape is judged a code by a durable window (`SignIns.judgeCode`, over the
// keeper's plain record), never by a live request; `SignIns.typedCode` then takes it for the open code request, seals it with the same core as a code from mail,
// fills it through the same `#fill`, and lets nothing of it go anywhere else. When no request takes it, a line says so.
import type { BrowserAnswer, HostArg } from "@sylo/cli/context";
import type { SigninFrame } from "@sylo/protocol/client/frames";
import { describe, expect, it } from "vitest";
import { CODE_TAIL_MS, CODE_WINDOW_KEY, SigninKeeper } from "./signin-keeper.ts";
import { type MailLookParts, type MailSealInput, NOT_FILLED, SignIns } from "./signins.ts";

const CODE = "482913";
const OFFER = { fill: "AAECAwQFBgcICQoLDA0ODw", key: "omF2AWRw".padEnd(80, "A"), origin: "https://login.example.com", top: "https://www.example.com" };
const CODE_FIELD = { op: "type", args: { ref: "e4", role: "textbox", name: "Verification code", text: "1" } } as const;
const THREADS: Record<string, string | undefined> = { "run-1": "side-1", "run-2": undefined };
/** What a message judged a code that no request takes is told. */
const NOT_TAKEN = "That looked like a sign-in code, so it wasn't sent. To send a number as a message, add a word to it.";

function setUp(
  offer: Record<string, unknown> = { field: "code", username: false, parts: 6 },
  seals: (input: MailSealInput) => string | undefined = () => "c2VhbGVk",
  mailParts = true,
) {
  let now = 1_800_000_000_000;
  const calls: { op: string; args: { readonly [name: string]: HostArg } }[] = [];
  const told: SigninFrame[] = [];
  const logged: string[] = [];
  const outcomes: string[] = [];
  const sealed: MailSealInput[] = [];
  const mail: MailLookParts = {
    connected: () => true,
    inbox: async () => [],
    loginSite: (host) => host.split(".").slice(-2).join("."),
    seal: (input) => {
      sealed.push(input);
      return seals(input);
    },
    broadcast: () => undefined,
    send: () => undefined,
    keepAlive: () => undefined,
  };
  const answer = async (op: string, args: { readonly [name: string]: HostArg }): Promise<BrowserAnswer> => {
    calls.push({ op, args });
    return { outcome: "done", text: JSON.stringify(op === "fill_offer" ? { ...OFFER, ...offer } : { filled: 6 }) };
  };
  let next = 1;
  // the keeper over a plain store and no keys: the window is written whatever the keys
  const kv = new Map<string, unknown>();
  // a store that can refuse a write, as a failing storage does
  const fail = { put: false as boolean };
  const keeper = new SigninKeeper({
    kv: {
      get: (key) => kv.get(key),
      put: (key, value) => {
        if (fail.put) {
          throw new Error("the storage refused a write");
        }
        kv.set(key, value);
      },
      delete: (key) => void kv.delete(key),
    },
    keys: () => undefined,
  });
  const signins = new SignIns({
    keep: {
      save: (requests, at) => keeper.save(requests, at),
      load: () => keeper.load(),
      judge: (id, at, awaitedUntil) => keeper.judge(id, at, awaitedUntil),
      judgeHeld: (id, at) => keeper.judgeHeld(id, at),
    },
    own: answer,
    pageNow: async () => "Page",
    settle: async () => undefined,
    outcome: async (_run, text) => {
      outcomes.push(text);
      return true;
    },
    broadcast: (frame) => told.push(frame),
    send: () => undefined,
    refuse: () => undefined,
    log: (event, fields) => logged.push(`${event} ${JSON.stringify(fields)}`),
    failed: (error) => {
      throw error;
    },
    ...(mailParts ? { mail } : {}),
    now: () => now,
    random: (bytes) => new Uint8Array(bytes).fill(next++),
    later: () => () => undefined,
  });
  const offered = async (...runs: string[]) => {
    for (const run of runs) {
      signins.acted(run, now);
      now += 1_000;
      await signins.offer(run, CODE_FIELD, "https://www.example.com/login");
    }
  };
  const typed = (text: string, chat: string | undefined, record: (line: string) => Promise<boolean> = async () => true, steered?: string) =>
    signins.typedCode(text, chat, steered, (run) => THREADS[run], record);
  const everything = () => JSON.stringify([logged, told, outcomes, calls.filter((call) => call.op !== "fill")]);
  return { signins, calls, told, sealed, offered, typed, everything, outcomes, kv, fail, clock: { now: () => now } };
}

const fills = (h: ReturnType<typeof setUp>) => h.calls.filter((call) => call.op === "fill");
/** What `typed` wrote down as lines, in order. */
const linesOf = () => {
  const lines: string[] = [];
  return { lines, record: async (line: string): Promise<boolean> => lines.push(line) > 0 };
};

describe("a code typed in a chat", () => {
  it("is sealed to the waiting code request's fill key and filled, recorded with the site's name and no digit anywhere else", async () => {
    const h = setUp();
    await h.offered("run-1");
    const { lines, record } = linesOf();
    await h.typed(CODE, undefined, record);
    expect(lines).toEqual(["Sent your code to the example.com sign-in"]);
    expect(h.sealed).toMatchObject([{ key: OFFER.key, run: "run-1", fill: OFFER.fill, origin: OFFER.origin, top: OFFER.top, code: CODE }]);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(fills(h)).toEqual([{ op: "fill", args: { fill: OFFER.fill, sealed: "c2VhbGVk" } }]);
    expect(h.told.map((frame) => frame.state)).toEqual(["open", "filling", "filled"]);
    // the seal is the one thing that holds the code, and it was the core's: never a log, a frame, a result the task reads, or a call but the fill's
    expect(h.everything()).not.toContain(CODE);
    expect(h.told.at(-1)).not.toHaveProperty("mine");
  });

  it("with two waiting goes to the one whose task is in the chat it was typed in, else the newest", async () => {
    const h = setUp();
    await h.offered("run-1", "run-2");
    await h.typed(CODE, "side-1");
    expect(h.sealed.map((each) => each.run)).toEqual(["run-1"]);
    // run-1's request is filled now: one waits, and a chat that holds none of them gets it
    await h.typed("551234", "side-7");
    expect(h.sealed.map((each) => each.run)).toEqual(["run-1", "run-2"]);
    const again = setUp();
    await again.offered("run-1", "run-2");
    await again.typed(CODE, "side-7");
    expect(again.sealed.map((each) => each.run)).toEqual(["run-2"]);
  });

  it("a code typed in the main chat reaches the only waiting sign-in of a task that works in a side chat", async () => {
    const h = setUp();
    await h.offered("run-1");
    await h.typed(CODE, undefined);
    expect(h.sealed.map((each) => each.run)).toEqual(["run-1"]);
  });

  it("goes to the run a steer names before the chat it was typed in", async () => {
    const h = setUp();
    await h.offered("run-1", "run-2");
    await h.typed(CODE, "side-1", async () => true, "run-2");
    expect(h.sealed.map((each) => each.run)).toEqual(["run-2"]);
  });

  it("is taken for a code that only fits the request's own count of characters, and that is no refusal when it reaches the task", async () => {
    const four = setUp({ field: "code", username: false, parts: 4 });
    await four.offered("run-1");
    expect(four.signins.wantsCode("run-1", "4829")).toBe(true);
    expect(four.signins.wantsCode("run-1", "my code is 4829")).toBe(false);
    expect(four.signins.wantsCode("run-2", "4829")).toBe(false);
    await four.typed("4829", undefined);
    expect(four.sealed).toMatchObject([{ run: "run-1", code: "4829" }]);
    expect(four.signins.wantsCode("run-1", "4829")).toBe(false);
  });

  it("is no code for a request that takes another number of characters or none: a line says it was not sent, and nothing is sealed, filled or failed", async () => {
    const none = setUp();
    const password = setUp({ field: "password", username: true });
    await password.offered("run-1");
    const six = setUp();
    await six.offered("run-1");
    for (const [h, words] of [
      [none, CODE],
      [password, CODE],
      [six, "48291"],
      [six, "4829133"],
      [six, "2026"],
    ] as const) {
      const { lines, record } = linesOf();
      await h.typed(words, undefined, record);
      expect(lines, words).toEqual([NOT_TAKEN]);
      expect(JSON.stringify(lines)).not.toContain(words);
    }
    expect(six.sealed).toEqual([]);
    expect(fills(six)).toEqual([]);
    expect(six.told.map((frame) => frame.state)).toEqual(["open"]);
    expect(password.told.map((frame) => frame.state)).toEqual(["open"]);
  });

  it("fills nothing when the message could not be written down, and the request stays open for the code to be sent again", async () => {
    const h = setUp();
    await h.offered("run-1");
    // the words are the code's all the same: they are not handed on, and the request is not failed
    await h.typed(CODE, undefined, async () => false);
    expect(fills(h)).toEqual([]);
    expect(h.told.map((frame) => frame.state)).toEqual(["open"]);
    await h.typed(CODE, undefined);
    expect(h.sealed).toHaveLength(2);
  });

  it("is not taken for a request that was filled already: the line says no request took it", async () => {
    const h = setUp();
    await h.offered("run-1");
    await h.typed(CODE, undefined);
    const { lines, record } = linesOf();
    await h.typed(CODE, undefined, record);
    expect(lines).toEqual([NOT_TAKEN]);
    expect(h.sealed).toHaveLength(1);
  });
});

// Whether words are a code is judged before anything else, by the keeper's durable window and never by whether a request is live (G10 and the Sylo's gate): a
// code request open raises it, and it lowers to the tail only when none is.
describe("the judgement of a message of code shape", () => {
  it("is a code while a code request is open and for the tail after it ends, whether or not any request is in memory", async () => {
    const h = setUp();
    expect(h.signins.judgeCode("m-0", h.clock.now())).toBe(false);
    await h.offered("run-1");
    expect(h.signins.judgeCode("m-1", h.clock.now())).toBe(true);
    h.signins.answeredInWords("run-1");
    const ended = h.clock.now();
    expect(h.signins.judgeCode("m-2", ended + CODE_TAIL_MS - 1_000)).toBe(true);
    expect(h.signins.judgeCode("m-3", ended + CODE_TAIL_MS + 1_000)).toBe(false);
    // an id judged is a code whatever has ended since
    expect(h.signins.judgeCode("m-1", ended + CODE_TAIL_MS + 1_000)).toBe(true);
  });

  it("holds no site, run, digit or word in the plain record it keeps", async () => {
    const h = setUp();
    await h.offered("run-1");
    h.signins.judgeCode("m-1", h.clock.now());
    const record = JSON.stringify(h.kv.get(CODE_WINDOW_KEY));
    expect(record).toContain("m-1");
    expect(record).not.toMatch(/example|run-1|login/);
  });

  it("is a code while a code request is open in memory though the save that should have raised its window failed, and raises the window as it notes the id (G17)", async () => {
    const h = setUp();
    // the storage refuses the write of the window: the request opens in memory, and the window stays shut
    h.fail.put = true;
    await h.offered("run-1").then(
      () => undefined,
      () => undefined,
    );
    h.fail.put = false;
    expect(h.signins.syncFrames()).toHaveLength(1);
    expect(h.kv.get(CODE_WINDOW_KEY)).toBeUndefined();
    expect(h.signins.judgeCode("m-1", h.clock.now())).toBe(true);
    expect(h.kv.get(CODE_WINDOW_KEY)).toMatchObject({ ids: [["m-1", h.clock.now()]] });
    expect((h.kv.get(CODE_WINDOW_KEY) as { until: number }).until).toBeGreaterThan(h.clock.now() + CODE_TAIL_MS);
    // a request that is no code's judges nothing
    const password = setUp({ field: "password", username: true });
    password.fail.put = true;
    await password.offered("run-1").then(
      () => undefined,
      () => undefined,
    );
    password.fail.put = false;
    expect(password.signins.judgeCode("m-1", password.clock.now())).toBe(false);
  });

  it("is still the code's when it is sent again after a take-back replaced the window, if the Sylo judged it while it was held back (shape alone): the line only, no digit anywhere", async () => {
    const h = setUp();
    const at = h.clock.now();
    const kept = {
      get: (key: string) => h.kv.get(key),
      put: (key: string, value: unknown) => void h.kv.set(key, value),
      delete: (key: string) => void h.kv.delete(key),
    };
    const keeper = new SigninKeeper({ kv: kept, keys: () => undefined });
    // judged while held back, with no window at all; then the computer's storage replaces this one's but for the ids: its window is shut and has not judged this id
    expect(keeper.judgeHeld("m-2", at)).toBe(true);
    h.kv.set(CODE_WINDOW_KEY, { until: at - 3_600_000, ids: [] });
    const late = at + 10 * CODE_TAIL_MS;
    expect(h.signins.judgeHeld("m-3", late)).toBe(true);
    expect(h.signins.judgeCode("m-2", late)).toBe(true);
    const { lines, record } = linesOf();
    await h.typed(CODE, undefined, record);
    expect(lines).toEqual([NOT_TAKEN]);
    expect(h.sealed).toEqual([]);
    expect(JSON.stringify([lines, h.everything(), [...h.kv.values()]])).not.toContain(CODE);
  });

  it("is no code for a password's request alone", async () => {
    const h = setUp({ field: "password", username: true });
    await h.offered("run-1");
    expect(h.signins.judgeCode("m-1", h.clock.now() + CODE_TAIL_MS)).toBe(false);
  });
});

// A message judged a code is the code's whatever happens: a failure keeps a content-free line, ends the request `failed` for its card and its task, and never lets
// the words go on as a message (to the intake, a steer or the model).
describe("a code typed in a chat when it cannot go in", () => {
  const notSent = (site: string): string => `Your code for the ${site} sign-in didn't go in.`;
  // the site is the registrable domain when the core can work it out, else the page's host
  const failures: readonly [string, () => ReturnType<typeof setUp>, string][] = [
    [
      "the core's seal throws",
      () =>
        setUp(undefined, () => {
          throw new Error(`seal broke on ${CODE}`);
        }),
      "example.com",
    ],
    ["the core refuses the seal", () => setUp(undefined, () => undefined), "example.com"],
    ["there are no mail parts to seal with", () => setUp(undefined, undefined, false), "login.example.com"],
  ];

  it.each(failures)("is dropped, with a line that holds no digit and a card that ends failed, when %s", async (_name, make, site) => {
    const h = make();
    await h.offered("run-1");
    const { lines, record } = linesOf();
    await h.typed(CODE, undefined, record);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(lines).toEqual([notSent(site)]);
    expect(fills(h)).toEqual([]);
    expect(h.told.map((frame) => frame.state)).toEqual(["open", "failed"]);
    expect(h.told.at(-1)).toMatchObject({ code: "failed" });
    expect(h.outcomes.at(-1)).toContain(NOT_FILLED);
    expect(JSON.stringify([lines, h.everything()])).not.toContain(CODE);
    // once the task asks again, a code is a code again; with none asked, the line says so
    const again = linesOf();
    await h.typed(CODE, undefined, again.record);
    expect(again.lines).toEqual([NOT_TAKEN]);
  });

  it("is dropped the same way when the request ends while it is being sealed", async () => {
    let ended: (() => void) | undefined;
    const h = setUp(undefined, () => {
      ended?.();
      return "c2VhbGVk";
    });
    await h.offered("run-1");
    ended = () => h.signins.answeredInWords("run-1");
    const { lines, record } = linesOf();
    await h.typed(CODE, undefined, record);
    expect(lines).toEqual([notSent("example.com")]);
    expect(fills(h)).toEqual([]);
    expect(h.told.map((frame) => frame.state)).toEqual(["open", "declined"]);
  });

  it("says no request took a code that was judged one when its request has ended: only the line, never a message (a resend after a decline)", async () => {
    const h = setUp(undefined, () => undefined);
    await h.offered("run-1");
    // first try: judged, and the store could not take the line; the request stays open
    expect(h.signins.judgeCode("m-7", h.clock.now())).toBe(true);
    await h.typed(CODE, undefined, async () => false, undefined);
    h.signins.answeredInWords("run-1");
    const { lines, record } = linesOf();
    // sent again once the request has ended (declined on another device), long after the tail: still judged, because its id was
    const late = h.clock.now() + 2 * CODE_TAIL_MS;
    expect(h.signins.judgeCode("m-7", late)).toBe(true);
    expect(h.signins.judgeCode("m-8", late)).toBe(false);
    await h.typed(CODE, undefined, record, undefined);
    expect(lines).toEqual([NOT_TAKEN]);
    expect(fills(h)).toEqual([]);
  });

  it("says the code was not used, and fails nothing, when the sign-in went through another way while it was sealed", async () => {
    let filledByDevice: (() => void) | undefined;
    const h = setUp(undefined, () => {
      filledByDevice?.();
      return "c2VhbGVk";
    });
    await h.offered("run-1");
    const [request] = h.told;
    filledByDevice = () => {
      // the request's answer from a device, or the mail's code, takes it first
      const asked = request?.requestId;
      expect(asked).toBeDefined();
      void h.signins.answer({} as WebSocket, { type: "signin_answer", requestId: asked ?? "", sealed: "c2VhbGVk" });
    };
    const { lines, record } = linesOf();
    await h.typed(CODE, undefined, record);
    expect(lines).toEqual(["The example.com sign-in already had its code, so yours wasn't used."]);
    expect(h.told.map((frame) => frame.state)).not.toContain("failed");
  });
});
