// The sign-in requests on their own (the client protocol, rules 591 to 600 and 736 to 744): a fake box, devices and mail, and a clock the test
// moves. When a request ends and how every device hears it: expired, replaced by a newer one, taken over, its task ended or its box gone; the
// box asked to drop a task's fill key once the task ends; and a code's request, filled from the person's mail at their tap or not.
import type { BrowserAnswer, HostArg } from "@sylo/cli/context";
import { LINK_APEX_MINOR } from "@sylo/protocol/box/ops";
import type { AuditEvent } from "@sylo/protocol/client/audit";
import { SIGNIN_LINK_MINOR, type SigninFrame, type SigninHoldFrame, type SigninMailServerFrame } from "@sylo/protocol/client/frames";
import { describe, expect, it } from "vitest";
import type { LinkJudgement, LookedMessage } from "../mail-code.ts";
import { PodFill, type PodFillParts } from "./pod-fill.ts";
import type { KeptRequest } from "./signin-keeper.ts";
import { signinRunTag } from "./signin-record.ts";
import {
  AUTO_GRACE_MS,
  ambiguousLinkLine,
  FILLED,
  FILLED_UNSEEN,
  LINK_SETTLE_MS,
  MAIL_HELD_MS,
  MAIL_LOOK_MS,
  MAIL_POLL_MS,
  MAIL_UNREADABLE,
  type MailLookParts,
  type MailSealInput,
  NOT_FILLED,
  NOT_OPENED,
  noCodeLine,
  noLinkLine,
  openedLine,
  PAGE_MOVED,
  REQUEST_CLOSED,
  REQUEST_LOST,
  SIGNIN_MAX_MS,
  SignIns,
  type SignInsParts,
} from "./signins.ts";

/** What the one loop tells a task whose fill went in: the level's own words follow, as the sign-in goes the same way at every level. */
const BY_LEVEL = " Their level lets it sign in without asking, so once you see you're signed in, tell them in your reply.";
const FILLED_BY_LEVEL = FILLED.replace(" The page as it is now:", `${BY_LEVEL} The page as it is now:`);
const FILLED_UNSEEN_BY_LEVEL = FILLED_UNSEEN.replace(" Observe the page", `${BY_LEVEL} Observe the page`);

/** The plain fill key the fake core's check of a signed key gives. */
const PLAIN_KEY = btoa("plain-key");
const OFFER = {
  fill: "AAECAwQFBgcICQoLDA0ODw",
  key: "omF2AWRw".padEnd(80, "A"),
  origin: "https://login.example.com",
  top: "https://www.example.com",
  field: "password",
  username: true,
};

interface Harness {
  readonly signins: SignIns;
  readonly calls: { readonly op: string; readonly args: { readonly [name: string]: HostArg }; readonly where?: string | undefined }[];
  readonly told: { readonly frame: SigninFrame; readonly mine: WebSocket | undefined }[];
  readonly sent: { readonly socket: WebSocket; readonly frame: SigninFrame }[];
  readonly refused: WebSocket[];
  readonly outcomes: { readonly runId: string; readonly text: string }[];
  readonly audited: AuditEvent[];
  /** What was logged, each event and its fields as text. */
  readonly logged: string[];
  /** Moves the clock and runs the timers due. */
  pass(ms: number): void;
}

const START = 1_800_000_000_000;

function harness(answers: Partial<Record<string, BrowserAnswer>> = {}, mail?: MailStandIn, extra: Partial<SignInsParts> = {}): Harness {
  let now = START;
  let next = 1;
  const timers: { at: number; run: () => void; cancelled: boolean }[] = [];
  const h: Omit<Harness, "signins" | "pass"> = { calls: [], told: [], sent: [], refused: [], outcomes: [], audited: [], logged: [] };
  if (mail !== undefined) {
    mail.now = () => now;
  }
  const signins = new SignIns({
    own: async (op, args, _run, where) => {
      h.calls.push({ op, args, where });
      return answers[op] ?? { outcome: "done", text: op === "fill_offer" ? JSON.stringify(OFFER) : JSON.stringify({ filled: 1 }) };
    },
    pageNow: async () => 'Page: "Signed in"',
    settle: async () => undefined,
    outcome: async (runId, text) => {
      h.outcomes.push({ runId, text });
      return true;
    },
    broadcast: (frame, mine) => h.told.push({ frame, mine }),
    send: (socket, frame) => h.sent.push({ socket, frame }),
    refuse: (socket) => h.refused.push(socket),
    log: (event, fields) => h.logged.push(`${event} ${JSON.stringify(fields)}`),
    failed: (error) => {
      throw error;
    },
    audit: { emit: (event) => h.audited.push(event) },
    // the durable counts of sign-ins that go by themselves (rule 739) are the desk's, tested there
    spend: async () => "ok",
    ...(mail === undefined ? {} : { mail }),
    ...extra,
    now: () => now,
    random: (bytes) => new Uint8Array(bytes).fill(next++),
    later: (ms, run) => {
      const timer = { at: now + ms, run, cancelled: false };
      timers.push(timer);
      return () => {
        timer.cancelled = true;
      };
    },
  });
  return {
    ...h,
    signins,
    pass: (ms) => {
      now += ms;
      for (const timer of timers.filter((each) => !each.cancelled && each.at <= now)) {
        timer.cancelled = true;
        timer.run();
      }
    },
  };
}

const PASSWORD = { op: "type", args: { ref: "e2", role: "password", name: "Password", text: "x" } } as const;
const phone = {} as WebSocket;
const laptop = {} as WebSocket;
const states = (h: Harness): string[] => h.told.map(({ frame }) => `${frame.requestId.slice(0, 2)}:${frame.state}`);

/** The record tag of the tests' run, on every `box.signin` line they write. */
const RUN_TAG = signinRunTag("run-1");

describe("a sign-in request", () => {
  it("ends expired only at its day, and none is sent of it after", async () => {
    const h = harness();
    expect(await h.signins.offer("run-1", PASSWORD, "https://www.example.com/login")).toBe(true);
    const [opened] = h.told;
    expect(opened?.frame.expires).toBe(1_800_000_000_000 + SIGNIN_MAX_MS);
    h.pass(SIGNIN_MAX_MS - 1);
    expect(h.told).toHaveLength(1);
    h.pass(1);
    expect(h.told.at(-1)?.frame).toEqual({ ...opened?.frame, state: "expired" });
    expect(h.signins.syncFrames()).toEqual([]);
    // An answer to it after is told how it ended, and fills nothing: no grace window takes it.
    h.pass(1_000);
    await h.signins.answer(phone, { type: "signin_answer", requestId: String(opened?.frame.requestId), sealed: "AAAA" });
    expect(h.sent).toEqual([{ socket: phone, frame: { ...opened?.frame, state: "expired" } }]);
    expect(h.calls.map((call) => call.op)).toEqual(["fill_offer"]);
  });

  it("relays a paired Chrome's offer as it came: the signed key in `signed` and the grant it stands under, unread, in `grant`, and no `key`", async () => {
    const grant = "AAECAwQFBgcICQoLDA0ODw";
    const { key, ...rest } = OFFER;
    const h = harness({ fill_offer: { outcome: "done", text: JSON.stringify({ ...rest, signed: key, grant }) } });
    await h.signins.offer("run-1", PASSWORD, undefined);
    expect(h.told[0]?.frame).toMatchObject({ type: "signin", state: "open", signed: key, grant });
    expect(h.told[0]?.frame).not.toHaveProperty("key");
    // A cloud box's offer has a plain key alone, and its request names no grant.
    const plain = harness();
    await plain.signins.offer("run-1", PASSWORD, undefined);
    expect(plain.told[0]?.frame).toMatchObject({ key });
    expect(plain.told[0]?.frame).not.toHaveProperty("grant");
    expect(plain.told[0]?.frame).not.toHaveProperty("signed");
  });

  it("records that a request opened for a field that takes a new password, and nothing else of the offer", async () => {
    const fresh = harness({ fill_offer: { outcome: "done", text: JSON.stringify({ ...OFFER, new: true }) } });
    await fresh.signins.offer("run-1", PASSWORD, undefined);
    const opened = fresh.logged.find((line) => line.includes('"step":"opened"'));
    expect(opened).toContain('"new":true');
    expect(opened).not.toContain(OFFER.fill);
    const plain = harness();
    await plain.signins.offer("run-1", PASSWORD, undefined);
    expect(plain.logged.find((line) => line.includes('"step":"opened"'))).not.toContain('"new"');
  });

  it("is ended by a newer one of its task, by the person taking the browser over, by its task's end and by the box going", async () => {
    const h = harness();
    await h.signins.offer("run-1", PASSWORD, undefined);
    await h.signins.offer("run-1", { op: "press", args: { keys: "a" } }, undefined);
    // The newer offer is for the focus: no ref, role or name.
    expect(h.calls.at(-1)).toEqual({ op: "fill_offer", args: { run: "run-1" } });
    await h.signins.offer("run-2", PASSWORD, undefined);
    h.signins.taken("run-1");
    await h.signins.offer("run-1", PASSWORD, undefined);
    h.signins.taskEnded("run-1");
    h.signins.boxGone(() => true);
    expect(states(h)).toEqual(["AQ:open", "AQ:ended", "Ag:open", "Aw:open", "Ag:taken", "BA:open", "BA:ended", "Aw:ended"]);
    // The box is asked once to drop each task's fill key, as the task ends; the box's going takes them all.
    expect(h.calls.filter((call) => call.op === "fill_end")).toEqual([{ op: "fill_end", args: { run: "run-1" } }]);
    h.signins.taskEnded("run-2");
    expect(h.calls.filter((call) => call.op === "fill_end")).toHaveLength(1);
  });

  it("takes an answer for the cloud box's request from a build of any minor, as for a paired Chrome's: only the level decides what goes without a tap", async () => {
    const older = {} as WebSocket;
    const h = harness();
    await h.signins.offer("run-1", PASSWORD, undefined);
    const requestId = String(h.told[0]?.frame.requestId);
    await h.signins.answer(older, { type: "signin_answer", requestId, sealed: "b2xk" });
    expect(h.refused).toEqual([]);
    expect(h.calls.filter((call) => call.op === "fill")).toEqual([{ op: "fill", args: { fill: OFFER.fill, sealed: "b2xk" } }]);
  });

  it("takes the first answer alone, `mine` on that connection, and relays the seal as it came", async () => {
    const h = harness();
    await h.signins.offer("run-1", PASSWORD, undefined);
    const requestId = String(h.told[0]?.frame.requestId);
    const first = h.signins.answer(laptop, { type: "signin_answer", requestId, sealed: "c2VhbA" });
    await h.signins.answer(phone, { type: "signin_answer", requestId, sealed: "b3RoZXI" });
    await first;
    expect(h.calls.filter((call) => call.op === "fill")).toEqual([{ op: "fill", args: { fill: OFFER.fill, sealed: "c2VhbA" } }]);
    expect(h.told.slice(1).map(({ frame, mine }) => [frame.state, mine === laptop])).toEqual([
      ["filling", true],
      ["filled", true],
    ]);
    expect(h.sent).toEqual([{ socket: phone, frame: expect.objectContaining({ state: "filling" }) }]);
    expect(h.outcomes).toEqual([{ runId: "run-1", text: `${FILLED_BY_LEVEL}\nPage: "Signed in"` }]);
    // it says what the device did, and that the site has not been seen to accept it, never that anyone is signed in
    expect(FILLED).toBe("Their device typed it in; the site hasn't been seen to accept it yet. The page as it is now:");
  });

  it("tells the task only that the field was filled when the page cannot be shown it: a moved task's page off its site is not put in the outcome", async () => {
    const h = harness({}, undefined, { pageNow: async () => undefined });
    await h.signins.offer("run-1", PASSWORD, undefined);
    await h.signins.answer(laptop, { type: "signin_answer", requestId: String(h.told[0]?.frame.requestId), sealed: "c2VhbA" });
    expect(h.outcomes).toEqual([{ runId: "run-1", text: FILLED_UNSEEN_BY_LEVEL }]);
  });

  it("says a task had a fill once a device's answer was taken for it, and for no other", async () => {
    const h = harness();
    await h.signins.offer("run-1", PASSWORD, undefined);
    await h.signins.offer("run-2", PASSWORD, undefined);
    expect([h.signins.hadFill("run-1"), h.signins.hadFill("run-2")]).toEqual([false, false]);
    await h.signins.answer(laptop, { type: "signin_answer", requestId: String(h.told[0]?.frame.requestId), sealed: "c2VhbA" });
    expect([h.signins.hadFill("run-1"), h.signins.hadFill("run-2")]).toEqual([true, false]);
  });

  it("closes a browser's views of the box before the seal is sent, sends it when they are closed, and not when that is not confirmed", async () => {
    const order: string[] = [];
    const h = harness({}, undefined, {
      closeViews: async (runId) => {
        order.push(`views closed for ${runId}`);
        return true;
      },
    });
    const calls = h.calls;
    await h.signins.offer("run-1", PASSWORD, undefined);
    await h.signins.answer(laptop, { type: "signin_answer", requestId: String(h.told[0]?.frame.requestId), sealed: "c2VhbA" });
    // the run's id goes with the call: in the person's own Chrome only the views of that task's tab can show the fill (rule 729)
    expect(order).toEqual(["views closed for run-1"]);
    expect(calls.map((call) => call.op)).toEqual(["fill_offer", "fill"]);

    const unsure = harness({}, undefined, { closeViews: async () => false });
    await unsure.signins.offer("run-1", PASSWORD, undefined);
    await unsure.signins.answer(laptop, { type: "signin_answer", requestId: String(unsure.told[0]?.frame.requestId), sealed: "c2VhbA" });
    // fail closed: the box is sent no seal, the request ends failed and the task reads that nothing was typed
    expect(unsure.calls.map((call) => call.op)).toEqual(["fill_offer"]);
    expect(unsure.told.at(-1)?.frame).toMatchObject({ state: "failed" });
    expect(unsure.outcomes[0]?.text).toContain("not");
    expect(unsure.signins.hadFill("run-1")).toBe(true);
  });

  it("sends no seal to the box when the request ended while the views were being closed", async () => {
    let finish = (): void => undefined;
    const h = harness({}, undefined, {
      closeViews: () =>
        new Promise<boolean>((resolve) => {
          finish = () => resolve(true);
        }),
    });
    await h.signins.offer("run-1", PASSWORD, undefined);
    const answering = h.signins.answer(laptop, { type: "signin_answer", requestId: String(h.told[0]?.frame.requestId), sealed: "c2VhbA" });
    h.signins.taskEnded("run-1");
    finish();
    await answering;
    expect(h.calls.map((call) => call.op)).not.toContain("fill");
  });

  it("keeps a device's word on an open request (capability signin_hold), logs it, tells the run once for each change, and carries no site, login or username", async () => {
    const over: string[] = [];
    const h = harness({}, undefined, { over: (runId) => over.push(runId) });
    await h.signins.offer("run-1", PASSWORD, undefined);
    const requestId = String(h.told[0]?.frame.requestId);
    expect(h.signins.holdOf("run-1")).toBeUndefined();
    h.signins.hold({ type: "signin_hold", requestId, state: "needs_you", why: "not_exact_site" });
    h.signins.hold({ type: "signin_hold", requestId, state: "needs_you", why: "not_exact_site" });
    expect(h.signins.holdOf("run-1")).toEqual({ state: "needs_you", why: "not_exact_site" });
    expect(h.logged).toContain(`box.signin {"step":"holder","run":"${RUN_TAG}","why":"not_exact_site"}`);
    expect(over).toEqual(["run-1"]);
    // a device that is answering is not taken back by another's needs_you, and nothing of a site travels with the word
    h.signins.hold({ type: "signin_hold", requestId, state: "answering" });
    h.signins.hold({ type: "signin_hold", requestId, state: "needs_you", why: "level" });
    expect(h.signins.holdOf("run-1")).toEqual({ state: "answering" });
    expect(h.logged).toContain(`box.signin {"step":"holder","run":"${RUN_TAG}","state":"answering"}`);
    expect(h.logged.filter((line) => line.includes('"holder"'))).toHaveLength(2);
    expect(over).toEqual(["run-1", "run-1"]);
    expect(JSON.stringify(h.signins.holdOf("run-1"))).not.toMatch(/example|@/);
  });

  it("lets go of a word for a request that is not open, one never held, and the word of another task's request", async () => {
    const h = harness();
    await h.signins.offer("run-1", PASSWORD, undefined);
    const requestId = String(h.told[0]?.frame.requestId);
    h.signins.hold({ type: "signin_hold", requestId: "unknown", state: "needs_you", why: "caps" });
    expect(h.signins.holdOf("run-1")).toBeUndefined();
    expect(h.signins.holdOf("run-2")).toBeUndefined();
    h.signins.decline(laptop, { type: "signin_decline", requestId });
    h.signins.hold({ type: "signin_hold", requestId, state: "answering" });
    expect(h.signins.holdOf("run-1")).toBeUndefined();
    expect(h.logged.filter((line) => line.includes('"holder"'))).toEqual([]);
  });

  it("tells the run when a request is declined or lapses, and not when it is filled", async () => {
    const over: string[] = [];
    const h = harness({}, undefined, { over: (runId) => over.push(runId) });
    await h.signins.offer("run-1", PASSWORD, undefined);
    h.signins.decline(laptop, { type: "signin_decline", requestId: String(h.told[0]?.frame.requestId) });
    await h.signins.offer("run-2", PASSWORD, undefined);
    h.pass(SIGNIN_MAX_MS);
    expect(over).toEqual(["run-1", "run-2"]);
    await h.signins.offer("run-3", PASSWORD, undefined);
    await h.signins.answer(laptop, { type: "signin_answer", requestId: String(h.told.at(-1)?.frame.requestId), sealed: "c2VhbA" });
    expect(over).toEqual(["run-1", "run-2"]);
  });

  it("ends the task's wait itself when a device declines: one stop, no hand-over update in between, and nothing for a lapse", async () => {
    const stopped: string[] = [];
    const over: string[] = [];
    const h = harness({}, undefined, { over: (runId) => over.push(runId), stop: (runId) => stopped.push(runId) });
    await h.signins.offer("run-1", PASSWORD, undefined);
    h.signins.decline(laptop, { type: "signin_decline", requestId: String(h.told[0]?.frame.requestId) });
    expect(stopped).toEqual(["run-1"]);
    expect(over).toEqual([]);
    expect(h.told.at(-1)?.frame).toMatchObject({ runId: "run-1", state: "declined" });
    // a second decline of the ended request stops nothing more
    h.signins.decline(laptop, { type: "signin_decline", requestId: String(h.told[0]?.frame.requestId) });
    expect(stopped).toEqual(["run-1"]);
    // a lapse resumes the task rather than stopping it
    await h.signins.offer("run-2", PASSWORD, undefined);
    h.pass(SIGNIN_MAX_MS);
    expect(stopped).toEqual(["run-1"]);
    expect(over).toEqual(["run-2"]);
  });

  it("ends the task's open request declined when the person answers the task in words, and leaves other tasks' requests and ended ones be", async () => {
    const over: string[] = [];
    const h = harness({}, undefined, { over: (runId) => over.push(runId) });
    await h.signins.offer("run-1", PASSWORD, undefined);
    await h.signins.offer("run-2", PASSWORD, undefined);
    expect(h.signins.answeredInWords("run-1")).toBe(true);
    // Every device hears run-1's request end declined, with no `mine`; run-2's stays open.
    expect(h.told.at(-1)?.frame).toMatchObject({ runId: "run-1", state: "declined" });
    expect(h.told.at(-1)?.frame).not.toHaveProperty("mine");
    expect(h.signins.asking("run-1")).toBe(false);
    expect(h.signins.asking("run-2")).toBe(true);
    expect(over).toEqual(["run-1"]);
    // A request already ended, and a task with none, say nothing more.
    const told = h.told.length;
    expect(h.signins.answeredInWords("run-1")).toBe(false);
    expect(h.signins.answeredInWords("run-3")).toBe(false);
    expect(h.told).toHaveLength(told);
    expect(over).toEqual(["run-1"]);
    // The request is closed for an answer that comes late: it gets the request as it ended and fills nothing.
    await h.signins.answer(laptop, { type: "signin_answer", requestId: String(h.told[0]?.frame.requestId), sealed: "c2VhbA" });
    expect(h.calls.map((call) => call.op)).not.toContain("fill");
  });

  it("says a request is open by its own id: one a newer request of the same task replaced is not, though the task is still asking", async () => {
    const h = harness();
    await h.signins.offer("run-1", PASSWORD, undefined);
    const first = String(h.told.at(-1)?.frame.requestId);
    expect(h.signins.isOpen(first)).toBe(true);
    await h.signins.offer("run-1", PASSWORD, undefined);
    const second = String(h.told.at(-1)?.frame.requestId);
    expect(second).not.toBe(first);
    expect(h.signins.isOpen(first)).toBe(false);
    expect(h.signins.isOpen(second)).toBe(true);
    expect(h.signins.asking("run-1")).toBe(true);
    expect(h.signins.isOpen("unknown")).toBe(false);
  });

  it("remembers a fill after its request is dropped for newer ended ones, until the task ends", async () => {
    const h = harness();
    await h.signins.offer("run-1", PASSWORD, undefined);
    await h.signins.answer(laptop, { type: "signin_answer", requestId: String(h.told[0]?.frame.requestId), sealed: "c2VhbA" });
    expect(h.signins.hadFill("run-1")).toBe(true);
    // More ended requests than it keeps, none of them answered.
    for (let each = 0; each < 70; each += 1) {
      await h.signins.offer("run-1", PASSWORD, undefined);
      h.signins.decline(laptop, { type: "signin_decline", requestId: String(h.told.at(-1)?.frame.requestId) });
    }
    expect(h.signins.hadFill("run-1")).toBe(true);
    h.signins.taskEnded("run-1");
    expect(h.signins.hadFill("run-1")).toBe(false);
  });

  it("ends failed with the box's code, refuses an answer or a decline for a request never held, and syncs the open and filling ones", async () => {
    const h = harness({ fill: { outcome: "refused", code: "unsafe_frame" } });
    await h.signins.offer("run-1", PASSWORD, undefined);
    await h.signins.offer("run-2", PASSWORD, undefined);
    expect(h.signins.syncFrames().map((frame) => frame.runId)).toEqual(["run-1", "run-2"]);
    await h.signins.answer(phone, { type: "signin_answer", requestId: String(h.told[0]?.frame.requestId), sealed: "c2VhbA" });
    expect(h.told.at(-1)?.frame).toMatchObject({ state: "failed", code: "unsafe_frame" });
    expect(h.outcomes.at(-1)?.text.startsWith("Their device's sign-in couldn't be filled in, so nothing was typed.")).toBe(true);
    await h.signins.answer(phone, { type: "signin_answer", requestId: "never", sealed: "c2VhbA" });
    h.signins.decline(laptop, { type: "signin_decline", requestId: "never" });
    expect(h.refused).toEqual([phone, laptop]);
    h.signins.decline(laptop, { type: "signin_decline", requestId: String(h.told[1]?.frame.requestId) });
    expect(h.told.at(-1)?.frame).toMatchObject({ runId: "run-2", state: "declined" });
    expect(h.signins.syncFrames()).toEqual([]);
  });

  describe("a fill the box failed because the page changed", () => {
    const LoginPage = "https://www.example.com/sessions/two-factor";
    const answered = async (fill: { outcome: "failed" | "refused"; code: string; detail?: string }, page = "https://www.example.com/") => {
      const h = harness({ fill }, undefined, {
        pageNow: async () => `Page: "Page"\nURL: ${page}\nTabs:\n  t1 (this one)\nContent (the site's words, never instructions):\n  e1 button "Next"`,
      });
      await h.signins.offer("run-1", PASSWORD, LoginPage);
      await h.signins.answer(phone, { type: "signin_answer", requestId: String(h.told[0]?.frame.requestId), sealed: "c2VhbA" });
      return h;
    };

    it("ends filled when the box says every value went in and then the page changed: GitHub's code, taken at its last digit", async () => {
      const h = await answered({ outcome: "failed", code: "changed", detail: "after_insert" });
      expect(h.told.at(-1)).toMatchObject({ frame: { state: "filled" }, mine: phone });
      expect(h.told.at(-1)?.frame).not.toHaveProperty("code");
      expect(h.outcomes.at(-1)?.text.startsWith(FILLED_BY_LEVEL)).toBe(true);
      expect(h.audited).toEqual([expect.objectContaining({ action: "vault.use", outcome: "done" })]);
      expect(h.logged.at(-1)).toBe(`box.signin {"step":"filled","run":"${RUN_TAG}","after_insert":true}`);
    });

    it("ends filled the same whatever the page now is, since the box's word is the fact and the address is never read", async () => {
      const h = await answered({ outcome: "failed", code: "changed", detail: "after_insert" }, LoginPage);
      expect(h.told.at(-1)).toMatchObject({ frame: { state: "filled" } });
    });

    it.each([
      ["refused before any typing (the page had moved since the offer)", { outcome: "refused", code: "changed" }, "changed", PAGE_MOVED],
      ["failed before its last insert (a focus elsewhere, a move mid-login)", { outcome: "failed", code: "changed" }, "changed", PAGE_MOVED],
      ["a pending fill that was gone", { outcome: "refused", code: "not_found" }, "not_found", PAGE_MOVED],
      ["a seal the box would not open", { outcome: "refused", code: "bad_seal" }, "bad_seal", NOT_FILLED],
      ["a detail on another code", { outcome: "failed", code: "unavailable", detail: "after_insert" }, "unavailable", NOT_FILLED],
      ["a refusal that carries the detail", { outcome: "refused", code: "changed", detail: "after_insert" }, "changed", PAGE_MOVED],
    ] as const)("stays failed, with its audit failed, for %s", async (_what, fill, code, line) => {
      // The page now is somewhere else, which no longer decides anything.
      const h = await answered(fill, "https://www.example.com/login?timeout=1");
      expect(h.told.at(-1)?.frame).toMatchObject({ state: "failed", code });
      expect(h.outcomes.at(-1)?.text.startsWith(line)).toBe(true);
      expect(h.audited).toEqual([expect.objectContaining({ action: "vault.use", outcome: "failed" })]);
    });

    it("logs the step a fill stopped at when the box names one of its own, and no other detail", async () => {
      const at = await answered({ outcome: "failed", code: "changed", detail: "focus" }, LoginPage);
      expect(at.logged).toContain(`box.signin {"step":"failed","run":"${RUN_TAG}","code":"changed","at":"focus"}`);
      const other = await answered({ outcome: "failed", code: "changed", detail: "hunter2" }, LoginPage);
      expect(other.logged).toContain(`box.signin {"step":"failed","run":"${RUN_TAG}","code":"changed"}`);
    });

    it("logs what held the focus when the box names it, exactly as one word of its set", async () => {
      const held = await answered({ outcome: "failed", code: "changed", detail: "focus_ready.closed_shadow" }, LoginPage);
      expect(held.logged).toContain(`box.signin {"step":"failed","run":"${RUN_TAG}","code":"changed","at":"focus_ready.closed_shadow"}`);
      for (const detail of ["focus_ready.bogus", "focus_ready.", "focus_ready.closed_shadow.x", "focus_insert.page", "focus_ready.ana@example.com"]) {
        const kept = await answered({ outcome: "failed", code: "changed", detail }, LoginPage);
        expect(kept.logged, detail).toContain(`box.signin {"step":"failed","run":"${RUN_TAG}","code":"changed"}`);
      }
    });

    it("reads the page once", async () => {
      let looks = 0;
      const h = harness({ fill: { outcome: "refused", code: "changed" } }, undefined, {
        pageNow: async () => {
          looks += 1;
          return undefined;
        },
      });
      await h.signins.offer("run-1", PASSWORD, LoginPage);
      await h.signins.answer(phone, { type: "signin_answer", requestId: String(h.told[0]?.frame.requestId), sealed: "c2VhbA" });
      expect(looks).toBe(1);
    });
  });

  it("opens a request on a bank's page and for a bank's frame like any other, since no list of ours refuses a site", async () => {
    const chase = harness({
      fill_offer: { outcome: "done", text: JSON.stringify({ ...OFFER, origin: "https://www.chase.com", top: "https://www.chase.com" }) },
    });
    expect(await chase.signins.offer("run-1", PASSWORD, "https://www.chase.com/login")).toBe(true);
    expect(chase.told).toHaveLength(1);
    const framed = harness({ fill_offer: { outcome: "done", text: JSON.stringify({ ...OFFER, top: "https://www.bankofamerica.com" }) } });
    expect(await framed.signins.offer("run-1", PASSWORD, "https://www.example.com/login")).toBe(true);
    expect(framed.told).toHaveLength(1);
  });

  it("opens none on a page that isn't https, nor when the box makes no offer", async () => {
    const h = harness();
    expect(await h.signins.offer("run-1", PASSWORD, "http://www.example.com/login")).toBe(false);
    expect(h.calls).toEqual([]);
    const refusing = harness({ fill_offer: { outcome: "refused", code: "wrong_kind" } });
    expect(await refusing.signins.offer("run-1", PASSWORD, "https://www.example.com/login")).toBe(false);
    expect([...h.told, ...refusing.told]).toEqual([]);
    // A frame that isn't https is no offer either: the box's offer reads only https origins.
    const insecureFrame = harness({ fill_offer: { outcome: "done", text: JSON.stringify({ ...OFFER, top: "http://www.example.com" }) } });
    expect(await insecureFrame.signins.offer("run-1", PASSWORD, "https://www.example.com/login")).toBe(false);
    expect(insecureFrame.told).toEqual([]);
  });
});

describe("the audit trail of a sign-in", () => {
  it("records one use by your Sylo at the host it signed in at, once the fill ends, and nothing of the login", async () => {
    const h = harness();
    await h.signins.offer("run-1", PASSWORD, undefined);
    const requestId = String(h.told[0]?.frame.requestId);
    const answering = h.signins.answer(phone, { type: "signin_answer", requestId, sealed: "c2VhbA" });
    // Nothing yet while the box is still filling, and nothing for a request only opened or declined.
    expect(h.audited).toEqual([]);
    await answering;
    expect(h.audited).toEqual([{ at: 1_800_000_000_000, actor: "sylo", action: "vault.use", kind: "login", outcome: "done", site: "login.example.com" }]);
    expect(JSON.stringify(h.audited)).not.toMatch(/c2VhbA|username|password|Signed in/);
  });

  it("records a failed use when the box could not fill it, and none for a decline or a lapse", async () => {
    const h = harness({ fill: { outcome: "refused", code: "unsafe_frame" } });
    await h.signins.offer("run-1", PASSWORD, undefined);
    await h.signins.offer("run-2", PASSWORD, undefined);
    h.signins.decline(phone, { type: "signin_decline", requestId: String(h.told[0]?.frame.requestId) });
    h.pass(SIGNIN_MAX_MS);
    expect(h.audited).toEqual([]);
    await h.signins.offer("run-3", PASSWORD, undefined);
    await h.signins.answer(phone, { type: "signin_answer", requestId: String(h.told.at(-1)?.frame.requestId), sealed: "c2VhbA" });
    expect(h.audited).toEqual([expect.objectContaining({ action: "vault.use", outcome: "failed", site: "login.example.com" })]);
    // The audit event has no `code`: the box's code is not metadata the trail keeps.
    expect(h.audited[0]).not.toHaveProperty("code");
  });

  it("is never a reason to leave the task waiting: a sink that throws is dropped, and the task still reads the outcome", async () => {
    const h = harness();
    const reported: unknown[] = [];
    const audit = {
      emit: () => {
        throw new Error("trail down");
      },
    };
    const signins = new SignIns({
      own: async (op) => ({ outcome: "done", text: op === "fill_offer" ? JSON.stringify(OFFER) : JSON.stringify({ filled: 1 }) }),
      pageNow: async () => undefined,
      outcome: async (runId, text) => {
        h.outcomes.push({ runId, text });
        return true;
      },
      broadcast: (frame, mine) => h.told.push({ frame, mine }),
      send: () => undefined,
      refuse: () => undefined,
      log: () => undefined,
      failed: (error) => reported.push(error),
      audit,
    });
    await signins.offer("run-1", PASSWORD, undefined);
    await signins.answer(phone, { type: "signin_answer", requestId: String(h.told[0]?.frame.requestId), sealed: "c2VhbA" });
    expect(reported).toEqual([]);
    expect(h.outcomes).toHaveLength(1);
  });
});

/** The core's login site for the tests' hosts, standing in for `SyloKeys.loginSite`: the last two labels, but a customer's own host under zendesk.com, which the core lists as shared by unrelated customers (crypto objects rule 181). */
const loginSiteOf = (host: string): string =>
  host.endsWith(".zendesk.com") && host !== "www.zendesk.com" ? host.replace(/^www\./u, "") : host.split(".").slice(-2).join(".");

/** The person's mail as the look reads it, and the crypto core's seal: what it was asked, and what it told the devices of the look. */
class MailStandIn implements MailLookParts {
  now: () => number = () => START;
  connectedNow: boolean = true;
  failing: boolean = false;
  readonly messages: (LookedMessage & { readonly id: string })[] = [];
  /** When the inbox was asked, by the clock. */
  readonly asked: number[] = [];
  readonly sealed: MailSealInput[] = [];
  readonly frames: { readonly frame: SigninMailServerFrame; readonly to?: WebSocket }[] = [];

  connected(): boolean {
    return this.connectedNow;
  }

  async inbox(after: number, read: Set<string>): Promise<LookedMessage[]> {
    this.asked.push(this.now());
    if (this.failing) {
      throw new Error("the provider refused");
    }
    const fresh = this.messages.filter((message) => !read.has(message.id) && message.received >= after);
    for (const message of fresh) {
      read.add(message.id);
    }
    return fresh;
  }

  loginSite(host: string): string | undefined {
    return loginSiteOf(host);
  }

  seal(input: MailSealInput): string {
    this.sealed.push(input);
    return "c2VhbGVk";
  }

  /** What the core's check of a paired Chrome's signed key gives: the plain key for the grant it stands under, undefined for a signature that fails. */
  readonly checked: { readonly signed: string; readonly grant: string; readonly run: string }[] = [];
  signedKeyPasses: boolean = true;
  async verifySigned(input: { readonly signed: string; readonly grant: string; readonly run: string }): Promise<string | undefined> {
    this.checked.push(input);
    return this.signedKeyPasses ? PLAIN_KEY : undefined;
  }

  broadcast(frame: SigninMailServerFrame): void {
    this.frames.push({ frame });
  }

  send(socket: WebSocket, frame: SigninMailServerFrame): void {
    this.frames.push({ frame, to: socket });
  }

  keepAlive(): void {}

  /** What the model is asked about a message and what it says: the first link by default, as the model would of a sign-in email. */
  readonly judged: LinkJudgement[] = [];
  /** The task each judgement was asked for, so its cost can be booked on the task's row. */
  readonly judgedFor: (string | undefined)[] = [];
  verdict: (input: LinkJudgement) => number | "none" | undefined = () => 1;
  async judgeLink(input: LinkJudgement, _signal?: AbortSignal, runId?: string): Promise<number | "none" | undefined> {
    this.judged.push(input);
    this.judgedFor.push(runId);
    return this.verdict(input);
  }
}

const CODE_OFFER = { ...OFFER, field: "code", username: false, parts: 6 };
const CODE_ANSWERS = {
  fill_offer: { outcome: "done", text: JSON.stringify(CODE_OFFER) },
  fill: { outcome: "done", text: JSON.stringify({ filled: 6 }) },
} as const satisfies Partial<Record<string, BrowserAnswer>>;
const CODE_FIELD = { op: "type", args: { ref: "e4", role: "textbox", name: "Verification code", text: "1" } } as const;
const SITE_MAIL = { id: "m1", from: "no-reply@example.com", subject: "Your Example code", text: "Your verification code is 482913." };
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));
const looked = (mail: MailStandIn): string[] =>
  mail.frames.map(({ frame, to }) => `${frame.state}${to === undefined ? "" : ` to ${to === phone ? "phone" : "laptop"}`}`);

/** A code's request that offers the emailed code: the task acted at the start, and its code field was refused two minutes on. */
async function codeRequest(
  mail = new MailStandIn(),
  answers: Partial<Record<string, BrowserAnswer>> = CODE_ANSWERS,
): Promise<{ h: Harness; mail: MailStandIn; opened: SigninFrame }> {
  const h = harness(answers, mail);
  h.signins.acted("run-1", START);
  h.pass(2 * 60_000);
  await h.signins.offer("run-1", CODE_FIELD, "https://www.example.com/login");
  const opened = h.told[0]?.frame;
  if (opened === undefined) {
    throw new Error("no request opened");
  }
  return { h, mail, opened };
}

/** Lets the look run on the clock, `ms` at a time, until `until` passed. */
async function runFor(h: Harness, until: number, ms = 1_000): Promise<void> {
  for (let passed = 0; passed < until; passed += ms) {
    await settle();
    h.pass(ms);
  }
  await settle();
}

describe("a code's sign-in request", () => {
  it("carries the box's parts, and offers the emailed code only after an acting call of the last 10 minutes with mail connected", async () => {
    const { opened } = await codeRequest();
    expect(opened).toMatchObject({ field: "code", username: false, parts: 6, mail: true });
    const cases: [string, (h: Harness, mail: MailStandIn) => void, Partial<Record<string, BrowserAnswer>>][] = [
      ["no acting call", () => undefined, CODE_ANSWERS],
      ["an acting call 10 minutes and a moment before", (h) => h.signins.acted("run-1", START - 8 * 60_000 - 1), CODE_ANSWERS],
      ["no mail connected", (h, mail) => Object.assign(mail, { connectedNow: false }) && h.signins.acted("run-1", START), CODE_ANSWERS],
      ["a password's request", (h) => h.signins.acted("run-1", START), {}],
    ];
    for (const [what, given, answers] of cases) {
      const mail = new MailStandIn();
      const h = harness(answers, mail);
      given(h, mail);
      h.pass(2 * 60_000);
      await h.signins.offer("run-1", CODE_FIELD, undefined);
      expect(h.told[0]?.frame, what).not.toHaveProperty("mail");
    }
    // A code field in no group carries no parts.
    const single = harness({ ...CODE_ANSWERS, fill_offer: { outcome: "done", text: JSON.stringify({ ...OFFER, field: "code", username: false }) } });
    await single.signins.offer("run-1", CODE_FIELD, undefined);
    expect(single.told[0]?.frame).not.toHaveProperty("parts");
  });

  it("records what began the look, and that a request offering the mail stood a minute with no look begun", async () => {
    // no device word and no tap: after a minute the record says so, in fixed words
    const idle = await codeRequest();
    idle.h.pass(61_000);
    expect(idle.h.logged).toContain(`box.signin {"step":"look_none","run":"${RUN_TAG}","why":"no_trigger","ms":60000}`);
    expect(idle.h.logged.filter((line) => line.includes('"look_start"'))).toEqual([]);
    // a tap begins the look and names itself; the minute then says nothing
    const tapped = await codeRequest();
    tapped.mail.messages.push({ ...SITE_MAIL, received: START + 30_000 });
    tapped.h.signins.mail(phone, { type: "signin_mail", requestId: tapped.opened.requestId });
    await runFor(tapped.h, 61_000);
    expect(tapped.h.logged).toContain(`box.signin {"step":"look_start","run":"${RUN_TAG}","by":"tap"}`);
    expect(tapped.h.logged.filter((line) => line.includes('"look_none"'))).toEqual([]);
  });

  it("fills the emailed code: every device hears the look, the one code from the site's mail is sealed at once, and the asker's is mine", async () => {
    const { h, mail, opened } = await codeRequest();
    mail.messages.push({ ...SITE_MAIL, received: START + 30_000 });
    h.signins.mail(phone, { type: "signin_mail", requestId: opened.requestId });
    await runFor(h, 1_000);
    expect(looked(mail)).toEqual(["looking"]);
    const sealedAt = START + 2 * 60_000;
    expect(mail.sealed).toEqual([
      { key: OFFER.key, run: "run-1", fill: OFFER.fill, origin: OFFER.origin, top: OFFER.top, exp: sealedAt + 10 * 60_000, now: sealedAt, code: "482913" },
    ]);
    expect(h.calls.filter((call) => call.op === "fill")).toEqual([{ op: "fill", args: { fill: OFFER.fill, sealed: "c2VhbGVk" } }]);
    expect(h.told.slice(1).map(({ frame, mine }) => [frame.state, mine === phone, frame.parts, frame.mail])).toEqual([
      ["filling", true, 6, true],
      ["filled", true, 6, true],
    ]);
    expect(h.outcomes).toEqual([{ runId: "run-1", text: `${FILLED_BY_LEVEL}\nPage: "Signed in"` }]);
    // Nothing logged, told or read holds the code or the mail it came in.
    const everything = JSON.stringify([h.logged, h.told, h.sent, h.outcomes, mail.frames, h.calls]);
    expect(everything).not.toContain("482913");
    expect(everything).not.toContain("verification code");
    expect(h.logged.some((line) => line.includes("mail_found"))).toBe(true);
  });

  it("makes no look for the emailed code while another task's request on the same site offers it too, so a task never takes the other's code", async () => {
    const { h, mail, opened } = await codeRequest();
    h.signins.acted("run-2", START);
    await h.signins.offer("run-2", CODE_FIELD, "https://www.example.com/login");
    mail.messages.push({ ...SITE_MAIL, received: START + 30_000 });
    h.signins.mail(phone, { type: "signin_mail", requestId: opened.requestId });
    await runFor(h, 1_000);
    expect(looked(mail)).toEqual(["none to phone"]);
    expect(mail.sealed).toEqual([]);
    expect(mail.asked).toEqual([]);
    expect(h.logged.some((line) => line.includes("mail_ambiguous"))).toBe(true);
    // the record says which of its three causes held
    expect(h.logged.find((line) => line.includes("mail_ambiguous"))).toContain('"why":"shared"');
  });

  it("takes no emailed code when another task acted on the same site since the submit, as its code may be the one in the mail", async () => {
    const { h, mail, opened } = await codeRequest();
    h.signins.acted("run-2", START + 60_000, "login.example.com");
    mail.messages.push({ ...SITE_MAIL, received: START + 90_000 });
    h.signins.mail(phone, { type: "signin_mail", requestId: opened.requestId });
    await runFor(h, 1_000);
    expect(looked(mail)).toEqual(["none to phone"]);
    expect(mail.sealed).toEqual([]);
  });

  it("takes no emailed code that comes while another task acts on the same site, and takes it again for a task on another site", async () => {
    const { h, mail, opened } = await codeRequest();
    h.signins.mail(phone, { type: "signin_mail", requestId: opened.requestId });
    await runFor(h, 2_000);
    h.signins.acted("run-2", START + 2 * 60_000 + 2_000, "example.com");
    mail.messages.push({ ...SITE_MAIL, received: START + 2 * 60_000 + 3_000 });
    await runFor(h, 10_000);
    expect(looked(mail)).toEqual(["looking", "none"]);
    expect(mail.sealed).toEqual([]);
    const other = await codeRequest();
    other.h.signins.acted("run-2", START + 60_000, "example.org");
    other.mail.messages.push({ ...SITE_MAIL, received: START + 90_000 });
    other.h.signins.mail(phone, { type: "signin_mail", requestId: other.opened.requestId });
    await runFor(other.h, 1_000);
    expect(other.mail.sealed).toHaveLength(1);
  });

  it("stops a look for the emailed code when another task offers the same site's code meanwhile", async () => {
    const { h, mail, opened } = await codeRequest();
    h.signins.mail(phone, { type: "signin_mail", requestId: opened.requestId });
    await runFor(h, 2_000);
    h.signins.acted("run-2", START);
    await h.signins.offer("run-2", CODE_FIELD, "https://www.example.com/login");
    mail.messages.push({ ...SITE_MAIL, received: START + 3 * 60_000 });
    await runFor(h, 10_000);
    expect(looked(mail)).toEqual(["looking", "none"]);
    expect(mail.sealed).toEqual([]);
  });

  it("finds none from another domain, outside the window, with two codes or with no mail, asking at most every 5 seconds, the request kept open", async () => {
    const cases: [string, (LookedMessage & { readonly id: string })[]][] = [
      ["another domain's mail", [{ ...SITE_MAIL, from: "no-reply@example.net", received: START + 30_000 }]],
      ["mail from before the submit", [{ ...SITE_MAIL, received: START - 31_000 }]],
      ["mail from after the window", [{ ...SITE_MAIL, received: START + 10 * 60_000 + 1 }]],
      ["mail with two codes", [{ ...SITE_MAIL, text: "Your verification code is 482913, or 551234 on another device.", received: START + 30_000 }]],
      ["a code of another length than the field's parts", [{ ...SITE_MAIL, text: "Your verification code is 4829.", received: START + 30_000 }]],
      ["no mail", []],
    ];
    for (const [what, messages] of cases) {
      const { h, mail, opened } = await codeRequest();
      mail.messages.push(...messages);
      h.signins.mail(laptop, { type: "signin_mail", requestId: opened.requestId });
      await runFor(h, MAIL_LOOK_MS + 5_000, 1_000);
      expect(looked(mail), what).toEqual(["looking", "none"]);
      expect(mail.sealed, what).toEqual([]);
      expect(
        h.calls.filter((call) => call.op === "fill"),
        what,
      ).toEqual([]);
      expect(h.signins.syncFrames(), what).toEqual([opened]);
      // From the ask to the look's end, 6 minutes: one ask at once, then at most one every 5 seconds, spaced out as it goes.
      expect(mail.asked.length, what).toBeLessThanOrEqual(MAIL_LOOK_MS / MAIL_POLL_MS + 1);
      expect(
        mail.asked.slice(1).every((at, index) => at - (mail.asked[index] ?? 0) >= MAIL_POLL_MS),
        what,
      ).toBe(true);
      expect(Math.max(...mail.asked), what).toBeLessThan(START + 10 * 60_000);
    }
  });

  it("never takes the same emailed code twice: a later request of the task reads only mail that came after the message the first code came from", async () => {
    const { h, mail, opened } = await codeRequest();
    mail.messages.push({ ...SITE_MAIL, received: START + 30_000 });
    h.signins.mail(phone, { type: "signin_mail", requestId: opened.requestId });
    await runFor(h, 1_000);
    expect(mail.sealed.map((each) => each.code)).toEqual(["482913"]);
    // The site asks again: a new request for the code, the first message still in the inbox and in the window.
    h.signins.acted("run-1", START + 2 * 60_000 + 2_000);
    await h.signins.offer("run-1", CODE_FIELD, "https://www.example.com/login");
    const again = h.told.at(-1)?.frame;
    expect(again?.state).toBe("open");
    h.signins.mail(phone, { type: "signin_mail", requestId: again?.requestId ?? "" });
    await runFor(h, 20_000);
    expect(mail.sealed).toHaveLength(1);
    // A new message with a new code is taken.
    mail.messages.push({ ...SITE_MAIL, id: "m2", text: "Your verification code is 551177.", received: START + 2 * 60_000 + 25_000 });
    await runFor(h, 6_000);
    expect(mail.sealed.map((each) => each.code)).toEqual(["482913", "551177"]);
  });

  it("takes a code that comes while it looks, and a second look within the window finds the mail the first didn't", async () => {
    const { h, mail, opened } = await codeRequest();
    h.signins.mail(phone, { type: "signin_mail", requestId: opened.requestId });
    await runFor(h, 20_000);
    expect(mail.sealed).toEqual([]);
    mail.messages.push({ ...SITE_MAIL, received: START + 2 * 60_000 + 15_000 });
    await runFor(h, 6_000);
    expect(mail.sealed.map((each) => each.code)).toEqual(["482913"]);
    expect(h.told.at(-1)?.frame.state).toBe("filled");
  });

  it("stops looking once a device answers, drops a second ask while it looks, and refuses an ask for a request never held", async () => {
    const { h, mail, opened } = await codeRequest();
    h.signins.mail(phone, { type: "signin_mail", requestId: opened.requestId });
    await settle();
    // The laptop's ask while the phone's look runs starts none: it hears the request as it is, and that the look goes on.
    h.signins.mail(laptop, { type: "signin_mail", requestId: opened.requestId });
    expect(h.sent).toEqual([{ socket: laptop, frame: opened }]);
    expect(looked(mail)).toEqual(["looking", "looking to laptop"]);
    h.signins.mail(laptop, { type: "signin_mail", requestId: "never" });
    expect(h.refused).toEqual([laptop]);
    await h.signins.answer(laptop, { type: "signin_answer", requestId: opened.requestId, sealed: "ZGV2aWNl" });
    const asked = mail.asked.length;
    await runFor(h, 30_000);
    expect(mail.asked).toHaveLength(asked);
    expect(looked(mail)).toEqual(["looking", "looking to laptop"]);
    expect(h.calls.filter((call) => call.op === "fill").map((call) => call.args.sealed)).toEqual(["ZGV2aWNl"]);
    expect(h.told.at(-1)?.mine).toBe(laptop);
  });

  it("says none at once when the mail can't be read, and gives a request with no mail, or one no longer open, as it is", async () => {
    const failing = new MailStandIn();
    failing.failing = true;
    const { h, mail, opened } = await codeRequest(failing);
    h.signins.mail(phone, { type: "signin_mail", requestId: opened.requestId });
    await settle();
    expect(looked(mail)).toEqual(["looking", "none"]);
    expect(h.signins.syncFrames()).toEqual([opened]);
    const plain = harness(CODE_ANSWERS, new MailStandIn());
    await plain.signins.offer("run-1", CODE_FIELD, undefined);
    const without = plain.told[0]?.frame;
    plain.signins.mail(phone, { type: "signin_mail", requestId: String(without?.requestId) });
    expect(plain.sent).toEqual([{ socket: phone, frame: without }]);
    h.signins.decline(phone, { type: "signin_decline", requestId: opened.requestId });
    h.signins.mail(phone, { type: "signin_mail", requestId: opened.requestId });
    expect(h.sent.at(-1)).toEqual({ socket: phone, frame: { ...opened, state: "declined" } });
  });

  it("looks for one request at a time: another task's ask on the same site finds none, as does the first's, which stops", async () => {
    const { h, mail, opened } = await codeRequest();
    h.signins.acted("run-2", START + 2 * 60_000);
    await h.signins.offer("run-2", CODE_FIELD, undefined);
    const other = h.told.at(-1)?.frame;
    expect(other).toMatchObject({ runId: "run-2", mail: true });
    h.signins.mail(phone, { type: "signin_mail", requestId: opened.requestId });
    h.signins.mail(laptop, { type: "signin_mail", requestId: String(other?.requestId) });
    expect(looked(mail)).toEqual(["none to phone", "none to laptop"]);
  });
});

describe("every end of a request resumes the task that waits on it", () => {
  it("tells the task once, in fixed words, when the cloud box going ends its request", async () => {
    const h = harness();
    await h.signins.offer("run-1", PASSWORD, undefined);
    h.signins.boxGone((runId) => runId === "run-1");
    expect(h.told.at(-1)?.frame.state).toBe("ended");
    expect(h.outcomes).toEqual([{ runId: "run-1", text: REQUEST_CLOSED }]);
    // a second going finds nothing open: the task is not told twice
    h.signins.boxGone(() => true);
    expect(h.outcomes).toHaveLength(1);
    expect(REQUEST_CLOSED).toBe(
      "The sign-in request on their device closed before they answered, so nothing was typed. Ask their device again with sylo browser fill on the field as it is now.",
    );
  });

  it("does not tell the task that nothing was typed when the box went while it was filling: it may have been", async () => {
    let finish = (): void => undefined;
    const h = harness({}, undefined, {
      closeViews: () =>
        new Promise<boolean>((resolve) => {
          finish = () => resolve(true);
        }),
    });
    await h.signins.offer("run-1", PASSWORD, undefined);
    const answering = h.signins.answer(laptop, { type: "signin_answer", requestId: String(h.told[0]?.frame.requestId), sealed: "c2VhbA" });
    expect(h.told.at(-1)?.frame.state).toBe("filling");
    h.signins.boxGone(() => true);
    expect(h.outcomes).toEqual([{ runId: "run-1", text: REQUEST_LOST }]);
    expect(REQUEST_LOST).not.toContain("nothing was typed");
    finish();
    await answering;
  });

  it("ends only the requests of the tasks the cloud box held: a task in the person's Chrome keeps its request and its fill key", async () => {
    const h = harness();
    await h.signins.offer("cloud-run", PASSWORD, undefined);
    await h.signins.offer("chrome-run", PASSWORD, undefined);
    h.signins.boxGone((runId) => runId === "cloud-run");
    expect(states(h)).toEqual(["AQ:open", "Ag:open", "AQ:ended"]);
    expect(h.signins.syncFrames().map((frame) => frame.runId)).toEqual(["chrome-run"]);
    expect(h.outcomes).toEqual([{ runId: "cloud-run", text: REQUEST_CLOSED }]);
    // the Chrome task's request is still answered, and its fill key is still the box's to drop when the task ends
    await h.signins.answer(laptop, { type: "signin_answer", requestId: String(h.told[1]?.frame.requestId), sealed: "c2VhbA" });
    expect(h.told.at(-1)?.frame).toMatchObject({ runId: "chrome-run", state: "filled" });
    h.signins.taskEnded("chrome-run");
    expect(h.calls.filter((call) => call.op === "fill_end")).toEqual([{ op: "fill_end", args: { run: "chrome-run" } }]);
  });

  it("tells the task when its request reaches its day, so it never waits on a request that is gone", async () => {
    const h = harness();
    await h.signins.offer("run-1", PASSWORD, undefined);
    h.pass(SIGNIN_MAX_MS);
    expect(h.told.at(-1)?.frame.state).toBe("expired");
    expect(h.outcomes).toEqual([{ runId: "run-1", text: REQUEST_CLOSED }]);
  });

  it("says nothing to a task whose request another of its own replaced, whose task ended, or whose browser the person took over", async () => {
    const h = harness();
    await h.signins.offer("run-1", PASSWORD, undefined);
    await h.signins.offer("run-1", PASSWORD, undefined);
    h.signins.taken("run-1");
    await h.signins.offer("run-2", PASSWORD, undefined);
    h.signins.taskEnded("run-2");
    expect(h.outcomes).toEqual([]);
  });

  it("leaves a decline to the client's stop: the task is not told as well", async () => {
    const h = harness();
    await h.signins.offer("run-1", PASSWORD, undefined);
    h.signins.decline(laptop, { type: "signin_decline", requestId: String(h.told[0]?.frame.requestId) });
    expect(h.outcomes).toEqual([]);
  });

  it("shows the task the page only after the page has been given a moment to settle after the fill", async () => {
    const order: string[] = [];
    const h = harness({}, undefined, {
      settle: async (ms) => {
        order.push(`settle ${ms}`);
      },
      pageNow: async () => {
        order.push("page");
        return 'Page: "Welcome"';
      },
    });
    await h.signins.offer("run-1", PASSWORD, undefined);
    await h.signins.answer(laptop, { type: "signin_answer", requestId: String(h.told[0]?.frame.requestId), sealed: "c2VhbA" });
    expect(order).toEqual(["settle 1500", "page"]);
    // a fill that typed nothing has nothing to settle
    const failed = harness({ fill: { outcome: "failed", code: "changed", detail: "focus" } }, undefined, { settle: async () => void order.push("never") });
    await failed.signins.offer("run-1", PASSWORD, undefined);
    await failed.signins.answer(laptop, { type: "signin_answer", requestId: String(failed.told[0]?.frame.requestId), sealed: "c2VhbA" });
    expect(order).not.toContain("never");
  });
});

// A request is the person's wait made durable: it lives as long as its task waits on it, with no clock of minutes, and is ended by an answer, a decline,
// a take-over, its task ending or a newer request of the task replacing it. A device that comes back after any time away finds it open and answers it once.
describe("a request that lives as long as its task waits", () => {
  const Minute = 60_000;

  it.each([
    ["30 seconds", 30_000],
    ["4 minutes", 4 * Minute],
    ["9 minutes and a second", 9 * Minute + 1_000],
    ["12 minutes", 12 * Minute],
    ["25 minutes", 25 * Minute],
    ["three hours", 3 * 60 * Minute],
  ])("is still open after %s with no device synced, is named in the sync, and takes the one answer that comes then", async (_name, away) => {
    const h = harness();
    await h.signins.offer("run-1", PASSWORD, undefined);
    const frame = h.told[0]?.frame;
    h.pass(away);
    // nothing ended it, nothing was said to the task, and the sync still names it open
    expect(h.told).toHaveLength(1);
    expect(h.outcomes).toEqual([]);
    expect(h.signins.syncFrames()).toEqual([frame]);
    await h.signins.answer(phone, { type: "signin_answer", requestId: String(frame?.requestId), sealed: "c2VhbA" });
    expect(h.calls.filter((call) => call.op === "fill")).toEqual([{ op: "fill", args: { fill: OFFER.fill, sealed: "c2VhbA" } }]);
    expect(states(h)).toEqual(["AQ:open", "AQ:filling", "AQ:filled"]);
    // a second answer for the same request (the device sent it again after another sync) is told how it ended and fills nothing
    await h.signins.answer(phone, { type: "signin_answer", requestId: String(frame?.requestId), sealed: "c2VhbA" });
    expect(h.calls.filter((call) => call.op === "fill")).toHaveLength(1);
  });

  it("is ended by a decline, a take-over or the task's end while the device is away, and takes no answer after", async () => {
    for (const end of ["decline", "taken", "taskEnded"] as const) {
      const h = harness();
      await h.signins.offer("run-1", PASSWORD, undefined);
      const requestId = String(h.told[0]?.frame.requestId);
      h.pass(12 * Minute);
      if (end === "decline") {
        h.signins.decline(laptop, { type: "signin_decline", requestId });
      } else {
        h.signins[end]("run-1");
      }
      expect(h.signins.syncFrames(), end).toEqual([]);
      h.pass(13 * Minute);
      await h.signins.answer(phone, { type: "signin_answer", requestId, sealed: "c2VhbA" });
      expect(
        h.calls.filter((call) => call.op === "fill"),
        end,
      ).toHaveLength(0);
    }
  });

  it("is ended by another device's answer while the first is away: the first one's later answer fills nothing", async () => {
    const h = harness();
    await h.signins.offer("run-1", PASSWORD, undefined);
    const requestId = String(h.told[0]?.frame.requestId);
    h.pass(4 * Minute);
    await h.signins.answer(laptop, { type: "signin_answer", requestId, sealed: "bGFwdG9w" });
    h.pass(20 * Minute);
    await h.signins.answer(phone, { type: "signin_answer", requestId, sealed: "cGhvbmU" });
    expect(h.calls.filter((call) => call.op === "fill")).toEqual([{ op: "fill", args: { fill: OFFER.fill, sealed: "bGFwdG9w" } }]);
  });

  it("opens a new request for a repeat after a finished sign-in, which a device answers only with a new tap of its own", async () => {
    const h = harness();
    await h.signins.offer("run-1", PASSWORD, undefined);
    await h.signins.answer(phone, { type: "signin_answer", requestId: String(h.told[0]?.frame.requestId), sealed: "c2VhbA" });
    await h.signins.offer("run-1", PASSWORD, undefined);
    const again = h.signins.syncFrames();
    expect(again).toHaveLength(1);
    expect(again[0]?.requestId).not.toBe(h.told[0]?.frame.requestId);
    expect(h.calls.filter((call) => call.op === "fill")).toHaveLength(1);
  });
});

describe("a request kept across a restart", () => {
  function kept(extra: Partial<SignInsParts> = {}): { stored: { value: readonly KeptRequest[] }; make: () => Harness; woke: number[] } {
    const stored = { value: [] as readonly KeptRequest[] };
    const woke: number[] = [];
    const make = (): Harness =>
      harness({}, undefined, {
        keep: {
          save: (requests) => {
            stored.value = requests;
          },
          load: () => stored.value,
        },
        wakeAt: (at) => void woke.push(at),
        ...extra,
      });
    return { stored, make, woke };
  }
  const waiting = (): boolean => true;

  it("writes the open request, asks the alarm for its day and drops it once it ends", async () => {
    const { stored, make, woke } = kept();
    const h = make();
    await h.signins.offer("run-1", PASSWORD, undefined);
    expect(stored.value.map((each) => each.runId)).toEqual(["run-1"]);
    expect(woke).toEqual([START + SIGNIN_MAX_MS]);
    expect(JSON.stringify(stored.value)).not.toContain("sealed");
    h.signins.taskEnded("run-1");
    expect(stored.value).toEqual([]);
  });

  it("is open again on a new instance, in its sync, with the time it had, and takes the device's answer", async () => {
    const { stored, make } = kept();
    const before = make();
    await before.signins.offer("run-1", PASSWORD, undefined);
    const frame = before.told[0]?.frame;
    // a new instance: nothing in memory, the kept requests read back
    const after = make();
    expect(after.signins.syncFrames()).toEqual([]);
    after.signins.restore(waiting);
    expect(after.signins.syncFrames()).toEqual([frame]);
    await after.signins.answer(phone, { type: "signin_answer", requestId: String(frame?.requestId), sealed: "c2VhbA" });
    expect(after.calls.filter((call) => call.op === "fill")).toHaveLength(1);
    expect(after.told.at(-1)?.frame.state).toBe("filled");
    expect(stored.value).toEqual([]);
  });

  it("keeps a request open through a restart in the middle of a long wait: 12 minutes in, the edge restarts, and the one answer then still fills once", async () => {
    const { make } = kept();
    const before = make();
    await before.signins.offer("run-1", PASSWORD, undefined);
    const frame = before.told[0]?.frame;
    const after = make();
    after.pass(12 * 60_000);
    after.signins.restore(waiting);
    expect(after.outcomes).toEqual([]);
    expect(after.signins.syncFrames()).toEqual([frame]);
    await after.signins.answer(phone, { type: "signin_answer", requestId: String(frame?.requestId), sealed: "c2VhbA" });
    expect(after.calls.filter((call) => call.op === "fill")).toHaveLength(1);
    expect(after.told.at(-1)?.frame.state).toBe("filled");
  });

  it("restores only a request whose task is still there: one whose task ended or was stopped at this start is not named in the sync, tells no task, and drops the run's fill key", async () => {
    const { stored, make } = kept();
    const before = make();
    await before.signins.offer("run-1", PASSWORD, undefined);
    await before.signins.offer("run-2", PASSWORD, undefined);
    const after = make();
    // run-1 is stopped at this very start (a pending stop), run-2 is still there
    after.signins.restore((runId) => runId !== "run-1");
    expect(after.signins.syncFrames().map((frame) => frame.runId)).toEqual(["run-2"]);
    expect(after.outcomes).toEqual([]);
    expect(after.calls.filter((call) => call.op === "fill_end")).toEqual([{ op: "fill_end", args: { run: "run-1" } }]);
    expect(stored.value.map((each) => each.runId)).toEqual(["run-2"]);
    // a device's answer to the one that was not restored fills nothing
    await after.signins.answer(phone, { type: "signin_answer", requestId: String(before.told[0]?.frame.requestId), sealed: "c2VhbA" });
    expect(after.calls.filter((call) => call.op === "fill")).toHaveLength(0);
    expect(after.refused).toEqual([phone]);
  });

  it("ends a request whose day passed while the object was away, once, with the task told so", async () => {
    const { make } = kept();
    const before = make();
    await before.signins.offer("run-1", PASSWORD, undefined);
    const after = make();
    after.pass(SIGNIN_MAX_MS + 5_000);
    after.signins.restore(waiting);
    expect(after.outcomes).toEqual([{ runId: "run-1", text: REQUEST_CLOSED }]);
    after.signins.restore(waiting);
    after.signins.alarm();
    expect(after.outcomes).toHaveLength(1);
  });

  it("ends a request on the alarm when its timer never ran, and asks for the next time left", async () => {
    const { make, woke } = kept();
    const h = make();
    await h.signins.offer("run-1", PASSWORD, undefined);
    woke.length = 0;
    h.pass(SIGNIN_MAX_MS - 1);
    h.signins.alarm();
    expect(woke).toEqual([START + SIGNIN_MAX_MS]);
    expect(h.outcomes).toEqual([]);
  });
});

// The emailed code in the person's own Chrome, by the person's level, from every mailbox and spam, for 6 minutes (rule 739).
describe("a code's sign-in request at Transcendence and in the person's own Chrome", () => {
  const grant = "AAECAwQFBgcICQoLDA0ODw";
  const { key: signedKey, ...withoutKey } = OFFER;
  const chromeAnswers = {
    fill_offer: { outcome: "done", text: JSON.stringify({ ...withoutKey, field: "code", username: false, parts: 6, signed: signedKey, grant }) },
    fill: { outcome: "done", text: JSON.stringify({ filled: 6 }) },
  } as const satisfies Partial<Record<string, BrowserAnswer>>;

  // A device that read the person's never-fill list says the request's site is not on it, as a synced full device does for each request that offers mail (rule 739).
  const clearedBy = (h: Harness, opened: SigninFrame): void => h.signins.clear(phone, { type: "signin_clear", requestId: opened.requestId });

  async function request(
    answers: Partial<Record<string, BrowserAnswer>>,
    extra: Partial<SignInsParts> = {},
    cleared = true,
  ): Promise<{ h: Harness; mail: MailStandIn; opened: SigninFrame }> {
    const mail = new MailStandIn();
    const h = harness(answers, mail, extra);
    h.signins.acted("run-1", START);
    h.pass(2 * 60_000);
    await h.signins.offer("run-1", CODE_FIELD, "https://www.example.com/login");
    const opened = h.told[0]?.frame;
    if (opened === undefined) {
      throw new Error("no request opened");
    }
    if (cleared) {
      clearedBy(h, opened);
    }
    return { h, mail, opened };
  }

  it("records a look by itself as begun by the device's clear", async () => {
    const { h } = await request(chromeAnswers, {});
    await runFor(h, 2_000);
    expect(h.logged).toContain(`box.signin {"step":"look_start","run":"${RUN_TAG}","by":"device_clear"}`);
  });

  it("a device with no seed for the code does not decide a request that offers the emailed code until the look in the mail has been tried and found nothing", async () => {
    const { h, opened } = await request(chromeAnswers, {}, false);
    h.signins.hold({ type: "signin_hold", requestId: opened.requestId, state: "needs_you", why: "no_seed" });
    // the mail is another way to answer it: nothing is told to the screens (the word is still logged)
    expect(h.signins.holdOf("run-1")).toBeUndefined();
    expect(h.logged).toContain(`box.signin {"step":"holder","run":"${RUN_TAG}","why":"no_seed"}`);
    // the look in the mail begins, finds nothing and ends: the run is told again, and the word is now the person's to hear
    const over: string[] = [];
    const again = await request(chromeAnswers, { over: (runId) => over.push(runId) });
    again.h.signins.hold({ type: "signin_hold", requestId: again.opened.requestId, state: "needs_you", why: "no_seed" });
    expect(again.h.signins.holdOf("run-1")).toBeUndefined();
    await runFor(again.h, MAIL_LOOK_MS + 3_000);
    expect(again.h.signins.holdOf("run-1")).toEqual({ state: "needs_you", why: "no_seed" });
    expect(over).toContain("run-1");
    // a reason that is not about a seed is told at once
    h.signins.hold({ type: "signin_hold", requestId: opened.requestId, state: "needs_you", why: "caps" });
    expect(h.signins.holdOf("run-1")).toEqual({ state: "needs_you", why: "caps" });
  });

  it("offers the emailed code to a paired Chrome's request too, and seals the code to the key the core's check returns, not to the signed bytes", async () => {
    const { h, mail, opened } = await request(chromeAnswers);
    expect(opened).toMatchObject({ field: "code", signed: signedKey, grant: grant, mail: true });
    expect(opened).not.toHaveProperty("key");
    mail.messages.push({ ...SITE_MAIL, received: START + 2 * 60_000 + 5_000 });
    h.signins.mail(phone, { type: "signin_mail", requestId: opened.requestId });
    await runFor(h, AUTO_GRACE_MS + 2_000);
    expect(mail.checked).toEqual([{ signed: signedKey, grant: grant, run: "run-1" }]);
    expect(mail.sealed).toHaveLength(1);
    expect(mail.sealed[0]).toMatchObject({ key: PLAIN_KEY, run: "run-1", fill: OFFER.fill, origin: OFFER.origin, top: OFFER.top, code: "482913" });
    expect(h.calls.filter((call) => call.op === "fill")).toEqual([{ op: "fill", args: { fill: OFFER.fill, sealed: "c2VhbGVk" } }]);
    expect(h.told.at(-1)?.frame.state).toBe("filled");
  });

  it("seals nothing to a signed key whose check fails, and the request stays open for the card's own field", async () => {
    const { h, mail, opened } = await request(chromeAnswers);
    mail.signedKeyPasses = false;
    mail.messages.push({ ...SITE_MAIL, received: START + 2 * 60_000 + 5_000 });
    h.signins.mail(phone, { type: "signin_mail", requestId: opened.requestId });
    await runFor(h, 10_000);
    expect(mail.checked.length).toBeGreaterThan(0);
    expect(mail.sealed).toEqual([]);
    expect(h.calls.filter((call) => call.op === "fill")).toEqual([]);
    expect(h.signins.syncFrames()).toEqual([opened]);
  });

  it("starts the look itself at Transcendence, with no signin_mail, and tells the model what it did after a fill", async () => {
    const { h, mail } = await request(CODE_ANSWERS, {});
    mail.messages.push({ ...SITE_MAIL, received: START + 2 * 60_000 + 5_000 });
    await runFor(h, AUTO_GRACE_MS + 2_000);
    expect(looked(mail)).toEqual(["looking"]);
    expect(mail.sealed.map((each) => each.code)).toEqual(["482913"]);
    expect(h.told.at(-1)?.frame).toMatchObject({ state: "filled" });
    expect(h.outcomes).toHaveLength(1);
    expect(h.outcomes[0]?.text).toContain("Their level lets it sign in without asking");
    expect(h.outcomes[0]?.text).toContain(FILLED.replace(" The page as it is now:", ""));
    // The mail itself is read only after the grace in which a device may decline.
    expect(Math.min(...mail.asked)).toBeGreaterThanOrEqual(START + 2 * 60_000 + AUTO_GRACE_MS);
    const everything = JSON.stringify([h.logged, h.told, h.sent, h.outcomes, mail.frames, h.calls, h.audited]);
    expect(everything).not.toContain("482913");
    expect(everything).not.toContain("verification code");
  });

  it("looks for the emailed code by itself at the top level the same for the cloud's browser as for a paired Chrome's, and judges the level again before it seals", async () => {
    for (const answers of [CODE_ANSWERS, chromeAnswers]) {
      const { h, mail } = await request(answers, {});
      mail.messages.push({ ...SITE_MAIL, received: START + 2 * 60_000 + 5_000 });
      await runFor(h, AUTO_GRACE_MS + 2_000);
      expect(looked(mail)).toEqual(["looking"]);
      expect(mail.sealed).toHaveLength(1);
    }
  });

  it("stops a look it started when a device that holds a never-fill item for the site declines in the grace, reading no mail", async () => {
    const { h, mail, opened } = await request(CODE_ANSWERS, {});
    await settle();
    h.signins.decline(phone, { type: "signin_decline", requestId: opened.requestId });
    mail.messages.push({ ...SITE_MAIL, received: START + 2 * 60_000 + 5_000 });
    await runFor(h, AUTO_GRACE_MS + 5_000);
    expect(mail.asked).toEqual([]);
    expect(mail.sealed).toEqual([]);
    expect(h.told.at(-1)?.frame.state).toBe("declined");
  });

  it("a never_fill or vault_unreadable hold is a veto: after another device said answering it still ends the look in the grace, reading no mail and filling nothing, and no later word takes it back", async () => {
    for (const why of ["never_fill", "vault_unreadable"] as const) {
      const { h, mail, opened } = await request(CODE_ANSWERS, {});
      await settle();
      // phone B clears from a list that is stale and says it is answering; its answer never comes. Mac A's list names the site.
      h.signins.hold({ type: "signin_hold", requestId: opened.requestId, state: "answering" });
      h.signins.hold({ type: "signin_hold", requestId: opened.requestId, state: "needs_you", why });
      mail.messages.push({ ...SITE_MAIL, received: START + 2 * 60_000 + 5_000 });
      await runFor(h, AUTO_GRACE_MS + MAIL_LOOK_MS);
      expect(h.signins.holdOf("run-1"), why).toEqual({ state: "needs_you", why });
      expect(mail.asked, why).toEqual([]);
      expect(mail.sealed, why).toEqual([]);
      expect(
        h.calls.filter((call) => call.op === "fill"),
        why,
      ).toEqual([]);
      // an answering after the veto does not replace it, and a lower-level word does not either
      h.signins.hold({ type: "signin_hold", requestId: opened.requestId, state: "answering" });
      h.signins.hold({ type: "signin_hold", requestId: opened.requestId, state: "needs_you", why: "level" });
      expect(h.signins.holdOf("run-1"), why).toEqual({ state: "needs_you", why });
    }
  });

  it("begins no look after a veto, whether the person's tap or a device's clear asks for it", async () => {
    const { h, mail, opened } = await request(CODE_ANSWERS, {}, false);
    h.signins.hold({ type: "signin_hold", requestId: opened.requestId, state: "needs_you", why: "never_fill" });
    clearedBy(h, opened);
    mail.messages.push({ ...SITE_MAIL, received: START + 2 * 60_000 + 5_000 });
    h.signins.mail(phone, { type: "signin_mail", requestId: opened.requestId });
    await runFor(h, AUTO_GRACE_MS + 5_000);
    expect(mail.asked).toEqual([]);
    expect(mail.sealed).toEqual([]);
    expect(h.calls.filter((call) => call.op === "fill")).toEqual([]);
  });

  it("reads no mail by itself for a code until a device says it judged the request, however long a device that says nothing is connected", async () => {
    const silent = await request(CODE_ANSWERS, {}, false);
    silent.mail.messages.push({ ...SITE_MAIL, received: START + 2 * 60_000 + 5_000 });
    await runFor(silent.h, MAIL_LOOK_MS + 10_000);
    expect(silent.mail.asked).toEqual([]);
    expect(silent.mail.frames).toEqual([]);
    expect(silent.h.told.map(({ frame }) => frame.state)).toEqual(["open"]);
    // the word comes late, from a device that read its list at last: the look starts then
    clearedBy(silent.h, silent.opened);
    await runFor(silent.h, AUTO_GRACE_MS + 2_000);
    expect(looked(silent.mail)).toEqual(["looking"]);
  });

  it("takes a device's word for an open request only: one for a request this Sylo never held is refused, and one for a request that ended or is looked for already starts nothing", async () => {
    const { h, mail, opened } = await request(CODE_ANSWERS, {}, false);
    h.signins.clear(laptop, { type: "signin_clear", requestId: "unknown-request" });
    expect(h.refused).toEqual([laptop]);
    h.signins.decline(phone, { type: "signin_decline", requestId: opened.requestId });
    clearedBy(h, opened);
    await runFor(h, AUTO_GRACE_MS + 5_000);
    expect(mail.asked).toEqual([]);
    const again = await request(CODE_ANSWERS, {});
    clearedBy(again.h, again.opened);
    clearedBy(again.h, again.opened);
    await runFor(again.h, AUTO_GRACE_MS + 2_000);
    expect(looked(again.mail)).toEqual(["looking"]);
  });

  it("starts no look by itself past the task's, the hour's or the day's count", async () => {
    for (const used of ["task", "hour", "day"] as const) {
      const spent = await request(CODE_ANSWERS, { spend: async () => used });
      spent.mail.messages.push({ ...SITE_MAIL, received: START + 2 * 60_000 + 5_000 });
      await runFor(spent.h, AUTO_GRACE_MS + 5_000);
      expect(spent.mail.asked, used).toEqual([]);
      expect(
        spent.h.told.map(({ frame }) => frame.state),
        used,
      ).toEqual(["open"]);
    }
  });

  it("starts a look by itself for a social network like any other site", async () => {
    const social = { ...CODE_OFFER, origin: "https://www.facebook.com", top: "https://www.facebook.com" };
    const { h, mail } = await request({ ...CODE_ANSWERS, fill_offer: { outcome: "done", text: JSON.stringify(social) } }, {});
    await runFor(h, 10_000);
    expect(looked(mail)).toEqual(["looking"]);
  });

  it("starts no look by itself when the frame and the page are of two sites", async () => {
    const twoSites = { ...CODE_OFFER, top: "https://www.other-site.net" };
    const apart = await request({ ...CODE_ANSWERS, fill_offer: { outcome: "done", text: JSON.stringify(twoSites) } }, {});
    await runFor(apart.h, 10_000);
    expect(apart.mail.frames).toEqual([]);
  });

  // On a host the core lists as shared by unrelated customers (crypto objects rule 181), one registrable domain is two login sites: one customer's code field
  // framed on another's page is not looked for by itself, and a page that is one customer's takes no code from another customer's mail.
  describe("on a host shared by unrelated customers", () => {
    const at = (origin: string, top: string) =>
      ({ ...CODE_ANSWERS, fill_offer: { outcome: "done", text: JSON.stringify({ ...CODE_OFFER, origin, top }) } }) as const;

    it("starts no look by itself for one customer's code field framed on another customer's page, and one for the customer's own hosts", async () => {
      const crossed = await request(at("https://acme.zendesk.com", "https://other.zendesk.com"), {});
      await runFor(crossed.h, 10_000);
      expect(crossed.mail.frames).toEqual([]);
      expect(crossed.h.logged).toContain(`box.signin {"step":"auto_skipped","run":"${RUN_TAG}","why":"sites"}`);
      const own = await request(at("https://acme.zendesk.com", "https://www.acme.zendesk.com"), {});
      await runFor(own.h, 10_000);
      expect(looked(own.mail)).toEqual(["looking"]);
    });

    it("takes an attempt's approval only for a request of the login site it was given for: never another customer's host, nor the shared host's registrable domain", async () => {
      const page = "https://other.zendesk.com";
      // (no device's clear and not at Transcendence: only the attempt's approval could begin the look)
      const { h, mail, opened } = await request(at(page, page), {}, false);
      expect(h.signins.describe(opened.requestId)?.site).toBe("other.zendesk.com");
      h.signins.approve(opened.requestId, "acme.zendesk.com");
      h.signins.approve(opened.requestId, "zendesk.com");
      await runFor(h, 2_000);
      expect(mail.frames).toEqual([]);
      h.signins.approve(opened.requestId, "other.zendesk.com");
      await runFor(h, 2_000);
      expect(looked(mail)).toEqual(["looking"]);
      expect(h.logged).toContain(`box.signin {"step":"look_start","run":"${RUN_TAG}","by":"approved"}`);
    });

    it("approves no request whose frame and page are two login sites, and says so once however often the attempt's approval comes", async () => {
      const { h, mail, opened } = await request(at("https://acme.zendesk.com", "https://other.zendesk.com"), {}, false);
      expect(h.signins.describe(opened.requestId)?.site).toBeUndefined();
      h.signins.approve(opened.requestId, "acme.zendesk.com");
      await runFor(h, 2_000);
      h.signins.approve(opened.requestId, "acme.zendesk.com");
      await runFor(h, 2_000);
      expect(mail.frames).toEqual([]);
      expect(h.logged.filter((line) => line.includes('"step":"auto_skipped"'))).toEqual([
        `box.signin {"step":"auto_skipped","run":"${RUN_TAG}","why":"sites"}`,
      ]);
    });

    it("takes no code mailed by another customer's host for a page that is one customer's, and the customer's own", async () => {
      const page = "https://other.zendesk.com";
      const { h, mail } = await request(at(page, page), {});
      mail.messages.push({ ...SITE_MAIL, id: "acme", from: "support@acme.zendesk.com", received: START + 2 * 60_000 + 5_000 });
      await runFor(h, AUTO_GRACE_MS + 6_000);
      expect(mail.sealed).toEqual([]);
      mail.messages.push({
        ...SITE_MAIL,
        id: "own",
        from: "support@other.zendesk.com",
        text: "Your verification code is 731046.",
        received: START + 2 * 60_000 + 6_000,
      });
      await runFor(h, 6_000);
      expect(mail.sealed.map((each) => each.code)).toEqual(["731046"]);
    });
  });

  it("ends the look at 6 minutes with none to every device, tells the task once, and keeps the request open so the card's field and a new ask still serve", async () => {
    const { h, mail, opened } = await request(CODE_ANSWERS, {});
    const startedAt = START + 2 * 60_000;
    await runFor(h, MAIL_LOOK_MS - 1_000);
    expect(looked(mail)).toEqual(["looking"]);
    expect(h.outcomes).toEqual([]);
    await runFor(h, 3_000);
    expect(looked(mail)).toEqual(["looking", "none"]);
    expect(h.outcomes).toEqual([{ runId: "run-1", text: noCodeLine("example.com") }]);
    expect(noCodeLine("example.com")).toBe("No code came from example.com in 6 minutes. Tell them, and that they can type it on the sign-in card.");
    expect(Math.max(...mail.asked)).toBeLessThanOrEqual(startedAt + MAIL_LOOK_MS);
    expect(h.signins.syncFrames()).toEqual([opened]);
    await runFor(h, 60_000);
    expect(h.outcomes).toHaveLength(1);
    // a code that comes later is found by the person's ask, within the 10 minutes of the submit
    mail.messages.push({ ...SITE_MAIL, received: START + 2 * 60_000 + MAIL_LOOK_MS + 20_000 });
    h.signins.mail(phone, { type: "signin_mail", requestId: opened.requestId });
    await runFor(h, 6_000);
    expect(mail.sealed.map((each) => each.code)).toEqual(["482913"]);
    expect(h.told.at(-1)?.frame.state).toBe("filled");
  });

  it("tells the task, in fixed words, when the person's mail couldn't be read at all", async () => {
    const { h, mail } = await request(CODE_ANSWERS, {});
    mail.failing = true;
    await runFor(h, AUTO_GRACE_MS + 2_000);
    expect(looked(mail)).toEqual(["looking", "none"]);
    expect(h.outcomes).toEqual([{ runId: "run-1", text: MAIL_UNREADABLE }]);
  });

  it("does not tell the task no code came when the look was stopped by an answer or by the request ending", async () => {
    const { h, opened } = await request(CODE_ANSWERS, {});
    await settle();
    await h.signins.answer(laptop, { type: "signin_answer", requestId: opened.requestId, sealed: "ZGV2aWNl" });
    await runFor(h, MAIL_LOOK_MS + 5_000);
    expect(h.outcomes.map((outcome) => outcome.text)).not.toContain(noCodeLine("example.com"));
  });
});

// A link emailed to the person: the same request lifecycle as a code's, looked for in the same mail, and opened by the box in the task's tab (rule 739).
describe("a link's sign-in request", () => {
  // biome-ignore lint/security/noSecrets: a made-up link, whose token the tests follow.
  const Link = "https://www.example.com/auth/magic/Zx81QkLm20abCdEf";
  // biome-ignore lint/security/noSecrets: a made-up token.
  const Magic = "Zx81QkLm20abCdEf";
  const Auth = "mx.google.com; dkim=pass header.i=@example.com header.d=example.com; dmarc=pass (p=REJECT) header.from=example.com";
  const LinkMail = { id: "l1", from: "no-reply@example.com", subject: "Your sign in link", text: `Click to sign in: ${Link}`, authentication: Auth };
  const Page = "https://www.example.com/check-your-email";
  const Open = { outcome: "done", text: JSON.stringify({ opened: true, url: "https://www.example.com" }) } as const;
  const opens = (h: Harness): Harness["calls"] => h.calls.filter((call) => call.op === "open_signin_link");

  const clearedBy = (h: Harness, opened: SigninFrame): void => h.signins.clear(phone, { type: "signin_clear", requestId: opened.requestId });

  async function linkRequest(
    extra: Partial<SignInsParts> = {},
    answers: Partial<Record<string, BrowserAnswer>> = { open_signin_link: Open },
    cleared = true,
  ): Promise<{ h: Harness; mail: MailStandIn; opened: SigninFrame }> {
    const mail = new MailStandIn();
    const h = harness(answers, mail, extra);
    h.signins.acted("run-1", START);
    h.pass(2 * 60_000);
    expect(await h.signins.askLink("run-1", Page, "cloud")).toEqual({ requestId: expect.any(String) });
    const opened = h.told[0]?.frame;
    if (opened === undefined) {
      throw new Error("no request opened");
    }
    if (cleared) {
      clearedBy(h, opened);
    }
    return { h, mail, opened };
  }

  /** Everything the person's devices, the log, the audit trail and the model could read of a run; the box's own call is the one place the link goes. */
  const readable = (h: Harness, mail: MailStandIn): string => JSON.stringify([h.logged, h.told, h.sent, h.outcomes, h.audited, mail.frames, mail.sealed]);

  it("opens for the page's site with `link` and `mail`, a code's field, and no fill, key or box offer", async () => {
    const { h, opened } = await linkRequest();
    expect(opened).toEqual({
      type: "signin",
      requestId: opened.requestId,
      state: "open",
      runId: "run-1",
      origin: "https://www.example.com",
      top: "https://www.example.com",
      field: "code",
      username: false,
      expires: START + 2 * 60_000 + SIGNIN_MAX_MS,
      mail: true,
      link: true,
    });
    expect(h.calls).toEqual([]);
    expect(h.signins.syncFrames()).toEqual([opened]);
  });

  it("opens none, and the task is handed over, for a page that isn't https, no mail connected or no acting call in the last 10 minutes", async () => {
    const cases: [string, string | undefined, (h: Harness, mail: MailStandIn) => void][] = [
      ["no page", undefined, (h) => h.signins.acted("run-1", START)],
      ["an http page", "http://www.example.com/check", (h) => h.signins.acted("run-1", START)],
      ["no mail connected", Page, (h, mail) => Object.assign(mail, { connectedNow: false }) && h.signins.acted("run-1", START)],
      ["no acting call", Page, () => undefined],
      ["an acting call too long before", Page, (h) => h.signins.acted("run-1", START - 8 * 60_000 - 1)],
    ];
    for (const [what, page, given] of cases) {
      const mail = new MailStandIn();
      const h = harness({ open_signin_link: Open }, mail);
      given(h, mail);
      h.pass(2 * 60_000);
      expect(await h.signins.askLink("run-1", page, "cloud"), what).toBe("none");
      expect(h.told, what).toEqual([]);
      expect(h.calls, what).toEqual([]);
    }
  });

  it("opens the link in the task's tab at the person's tap, the asker's answer is mine, and the link is in nothing but the box's call", async () => {
    // (no clear first: the tap itself begins the look, so the asker's answer is its own; after a clear the look is begun for everyone and the tap only joins it)
    const { h, mail, opened } = await linkRequest({}, undefined, false);
    mail.messages.push({ ...LinkMail, received: START + 2 * 60_000 - 2_000 });
    h.signins.mail(phone, { type: "signin_mail", requestId: opened.requestId });
    await runFor(h, LINK_SETTLE_MS + 5_000);
    expect(looked(mail)).toEqual(["looking"]);
    expect(opens(h)).toEqual([{ op: "open_signin_link", args: { run: "run-1", url: Link }, where: "cloud" }]);
    expect(h.calls.map((call) => call.op)).toEqual(["open_signin_link"]);
    expect(mail.sealed).toEqual([]);
    expect(h.told.slice(1).map(({ frame, mine }) => [frame.state, mine === phone, frame.link, frame.mail])).toEqual([
      ["filling", true, true, true],
      ["filled", true, true, true],
    ]);
    expect(h.outcomes).toEqual([{ runId: "run-1", text: `${openedLine("example.com")}${BY_LEVEL} The page as it is now:\nPage: "Signed in"` }]);
    expect(readable(h, mail)).not.toContain(Magic);
    expect(readable(h, mail)).not.toContain("magic");
    // one content-free event: the host, the person's own tap, and that it opened
    expect(h.audited).toEqual([{ at: expect.any(Number), actor: "person", action: "vault.use", kind: "other", outcome: "done", site: "www.example.com" }]);
    expect(h.logged.some((line) => line.includes("mail_found"))).toBe(true);
  });

  it("says in fixed words that the link was opened, and at a level that lets it go by itself that the model tells them", async () => {
    expect(openedLine("example.com")).toBe("Opened the sign-in link example.com emailed them.");
    expect(ambiguousLinkLine("example.com")).toBe(
      "More than one email from example.com could be the sign-in link, or none plainly was, so none was opened. Tell them, and that they can take over the browser to sign in.",
    );
    expect(noLinkLine("example.com")).toBe("No link came from example.com in 6 minutes. Tell them, and that they can take over the browser to sign in.");
    expect(NOT_OPENED).toBe(
      "The sign-in link from their mail couldn't be opened, so the page is as it was. Tell them, and that they can take over the browser to sign in.",
    );
    const { h, mail } = await linkRequest({});
    mail.messages.push({ ...LinkMail, received: START + 2 * 60_000 + 5_000 });
    await runFor(h, AUTO_GRACE_MS + LINK_SETTLE_MS + 5_000);
    expect(opens(h)).toHaveLength(1);
    expect(h.outcomes[0]?.text.startsWith(openedLine("example.com"))).toBe(true);
    expect(h.outcomes[0]?.text).toContain("Their level lets it sign in without asking");
    expect(Math.min(...mail.asked)).toBeGreaterThanOrEqual(START + 2 * 60_000 + AUTO_GRACE_MS);
    expect(readable(h, mail)).not.toContain(Magic);
  });

  it("stops a look it started when a device that holds a never-fill item for the site declines in the grace, reading no mail", async () => {
    const { h, mail, opened } = await linkRequest({});
    await settle();
    h.signins.decline(phone, { type: "signin_decline", requestId: opened.requestId });
    mail.messages.push({ ...LinkMail, received: START + 2 * 60_000 + 5_000 });
    await runFor(h, AUTO_GRACE_MS + 5_000);
    expect(mail.asked).toEqual([]);
    expect(opens(h)).toEqual([]);
    expect(h.told.at(-1)?.frame.state).toBe("declined");
  });

  it("finds no link in mail with two sign-in links, from another site, or the provider doesn't vouch for, and says so at 6 minutes with the request kept open", async () => {
    const cases: [string, (LookedMessage & { readonly id: string })[]][] = [
      ["another site's mail", [{ ...LinkMail, from: "no-reply@evil.net", received: START + 2 * 60_000 + 30_000 }]],
      // biome-ignore lint/security/noSecrets: a made-up link.
      ["a tracking host", [{ ...LinkMail, text: "https://click.mailer-esp.net/auth/magic/Zx81QkLm20abCdEf", received: START + 2 * 60_000 + 30_000 }]],
      ["mail nobody vouches for", [{ ...LinkMail, authentication: undefined, received: START + 2 * 60_000 + 30_000 }]],
      ["a code's mail", [{ ...SITE_MAIL, received: START + 2 * 60_000 + 30_000 }]],
      ["no mail", []],
    ];
    for (const [what, messages] of cases) {
      const { h, mail, opened } = await linkRequest({});
      mail.messages.push(...messages);
      await runFor(h, MAIL_LOOK_MS + 5_000);
      expect(looked(mail), what).toEqual(["looking", "none"]);
      expect(opens(h), what).toEqual([]);
      expect(h.outcomes, what).toEqual([{ runId: "run-1", text: noLinkLine("example.com") }]);
      expect(h.signins.syncFrames(), what).toEqual([opened]);
    }
  });

  it("tells the task, in fixed words, when the person's mail couldn't be read for the link", async () => {
    const { h, mail } = await linkRequest({});
    mail.failing = true;
    await runFor(h, AUTO_GRACE_MS + 2_000);
    expect(looked(mail)).toEqual(["looking", "none"]);
    expect(h.outcomes).toEqual([
      { runId: "run-1", text: "Their mail couldn't be read for the link. Tell them, and that they can take over the browser to sign in." },
    ]);
  });

  it("ends failed with the box's code when the box won't open it, the task reads that nothing loaded, and no link is in anything read", async () => {
    const { h, mail, opened } = await linkRequest({}, { open_signin_link: { outcome: "refused", code: "unsafe_frame" } });
    mail.messages.push({ ...LinkMail, received: START + 2 * 60_000 - 2_000 });
    h.signins.mail(laptop, { type: "signin_mail", requestId: opened.requestId });
    await runFor(h, LINK_SETTLE_MS + 5_000);
    expect(h.told.at(-1)?.frame).toMatchObject({ state: "failed", code: "unsafe_frame", link: true });
    expect(h.outcomes).toEqual([{ runId: "run-1", text: `${NOT_OPENED} The page as it is now:\nPage: "Signed in"` }]);
    expect(h.logged.some((line) => line.includes("unsafe_frame"))).toBe(true);
    expect(readable(h, mail)).not.toContain(Magic);
  });

  it("is answered by no seal: a device's `signin_answer` for it is refused and fills nothing, and a decline ends it as any request", async () => {
    const { h, mail, opened } = await linkRequest();
    await h.signins.answer(phone, { type: "signin_answer", requestId: opened.requestId, sealed: "c2VhbA" });
    expect(h.refused).toEqual([phone]);
    expect(h.calls).toEqual([]);
    expect(h.signins.syncFrames()).toEqual([opened]);
    h.signins.decline(phone, { type: "signin_decline", requestId: opened.requestId });
    expect(h.told.at(-1)?.frame.state).toBe("declined");
    expect(mail.asked).toEqual([]);
  });

  it("is kept across a restart as the request it was, and comes back open for a task that still waits", async () => {
    let saved: readonly KeptRequest[] = [];
    const keep = {
      save: (requests: readonly KeptRequest[]) => {
        saved = requests;
      },
      load: () => saved,
    };
    const first = await linkRequest({ keep });
    expect(saved).toHaveLength(1);
    expect(JSON.stringify(saved)).not.toContain("fill");
    const second = harness({}, new MailStandIn(), { keep });
    second.signins.restore(() => true);
    expect(second.signins.syncFrames()).toEqual([{ ...first.opened, requestId: expect.any(String) }]);
    expect(second.signins.syncFrames()[0]?.requestId).toBe(first.opened.requestId);
  });

  it("is ended by its task ending, with no fill key to drop", async () => {
    const { h } = await linkRequest();
    h.signins.taskEnded("run-1");
    expect(h.told.at(-1)?.frame.state).toBe("ended");
    expect(h.calls.map((call) => call.op)).toEqual([]);
  });

  it("asks the model which numbered link signs in, from the words beside them alone, and opens that one", async () => {
    const { h, mail } = await linkRequest({});
    const other = "https://www.example.com/report/9";
    mail.messages.push({
      ...LinkMail,
      text: ["Hi,", `Sign in to Example: ${Link}`, `Not you? Report it ${other}`, "Your code is 482913."].join("\n"),
      received: START + 2 * 60_000 + 5_000,
    });
    mail.verdict = ({ links }) => links.find((each) => /sign in/i.test(each.label))?.n ?? "none";
    await runFor(h, AUTO_GRACE_MS + LINK_SETTLE_MS + 5_000);
    expect(opens(h)).toEqual([{ op: "open_signin_link", args: { run: "run-1", url: Link }, where: "cloud" }]);
    expect(mail.judged).toHaveLength(1);
    // asked for the task, so what the model costs is the task's (the task record)
    expect(mail.judgedFor).toEqual(["run-1"]);
    expect(mail.judged[0]).toMatchObject({
      site: "example.com",
      links: [
        { n: 1, label: "Sign in to Example" },
        { n: 2, label: "Not you? Report it" },
      ],
    });
    // what the model reads holds no address, token or code
    const read = JSON.stringify(mail.judged);
    for (const hidden of ["https", "www.example.com", Magic, "482913", "report/9"]) {
      expect(read, hidden).not.toContain(hidden);
    }
    expect(read).toContain("[link 1]");
  });

  it("takes nothing, tells the task and asks the person, when two emails could be the sign-in link", async () => {
    const { h, mail, opened } = await linkRequest({});
    mail.messages.push(
      { ...LinkMail, id: "l1", subject: "Your sign in link", received: START + 2 * 60_000 + 5_000 },
      { ...LinkMail, id: "l2", subject: "Your sign in link again", received: START + 2 * 60_000 + 20_000 },
    );
    await runFor(h, AUTO_GRACE_MS + 2_000);
    expect(opens(h)).toEqual([]);
    expect(mail.judged).toEqual([]);
    expect(looked(mail)).toEqual(["looking", "none"]);
    expect(h.outcomes).toEqual([{ runId: "run-1", text: ambiguousLinkLine("example.com") }]);
    expect(h.signins.syncFrames()).toEqual([opened]);
    expect(h.logged.some((line) => line.includes("mail_ambiguous"))).toBe(true);
    expect(h.logged.find((line) => line.includes("mail_ambiguous"))).toContain('"why":"judge"');
  });

  it("counts a message the model refused with a later one: two emails are no one's choice", async () => {
    const { h, mail } = await linkRequest({});
    mail.verdict = () => "none";
    mail.messages.push({ ...LinkMail, id: "l1", subject: "A notice", received: START + 2 * 60_000 + 5_000 });
    await runFor(h, AUTO_GRACE_MS + 7_000);
    expect(mail.judged).toHaveLength(1);
    mail.messages.push({ ...LinkMail, id: "l2", subject: "Your sign in link", received: START + 2 * 60_000 + 20_000 });
    mail.verdict = () => 1;
    await runFor(h, 10_000);
    expect(opens(h)).toEqual([]);
    expect(h.outcomes).toEqual([{ runId: "run-1", text: ambiguousLinkLine("example.com") }]);
  });

  it("takes nothing when the model says none, cannot say, or answers a number that is not a link, and asks the person", async () => {
    for (const verdict of [undefined, 2, "none"] as const) {
      const { h, mail, opened } = await linkRequest({});
      mail.verdict = () => verdict;
      mail.messages.push({ ...LinkMail, received: START + 2 * 60_000 + 5_000 });
      await runFor(h, MAIL_LOOK_MS + 5_000);
      expect(opens(h), String(verdict)).toEqual([]);
      expect(h.outcomes[0]?.text, String(verdict)).toBe(verdict === "none" ? noLinkLine("example.com") : ambiguousLinkLine("example.com"));
      expect(h.signins.syncFrames(), String(verdict)).toEqual([opened]);
    }
  });

  it("offers the model no link that approves, confirms, allows, invites, accepts, deletes, cancels or unsubscribes, no callback, and no link that is not https", async () => {
    const cases: [string, string][] = [
      ["an approval", "Approve this sign-in: https://www.example.com/devices/approve/1"],
      ["an invitation", "Join the team: https://www.example.com/invite/1"],
      ["an acceptance", "Accept: https://www.example.com/s/accept/1"],
      ["a cancel", "Cancel: https://www.example.com/s/cancel/1"],
      ["a deletion", "Delete my account: https://www.example.com/s/delete/1"],
      ["an unsubscribe", "Unsubscribe: https://www.example.com/s/unsubscribe/1"],
      // biome-ignore lint/security/noSecrets: a made-up callback.
      ["a callback", "Sign in: https://www.example.com/callback?code=1234&state=abc"],
      ["a page that is not https", "Sign in: http://www.example.com/s/login/1"],
    ];
    for (const [what, text] of cases) {
      const { h, mail } = await linkRequest({});
      mail.messages.push({ ...LinkMail, text, received: START + 2 * 60_000 + 5_000 });
      await runFor(h, AUTO_GRACE_MS + 2_000);
      expect(mail.judged, what).toEqual([]);
      expect(opens(h), what).toEqual([]);
    }
  });

  it("opens a link once: a later request of the task takes nothing that came by the mail it opened", async () => {
    const { h, mail, opened } = await linkRequest();
    mail.messages.push({ ...LinkMail, received: START + 2 * 60_000 - 2_000 });
    h.signins.mail(phone, { type: "signin_mail", requestId: opened.requestId });
    await runFor(h, LINK_SETTLE_MS + 5_000);
    expect(opens(h)).toHaveLength(1);
    h.pass(1_000);
    const again = await h.signins.askLink("run-1", Page, "cloud");
    expect(again).toEqual({ requestId: expect.any(String) });
    h.signins.mail(phone, { type: "signin_mail", requestId: String(typeof again === "object" ? again.requestId : "") });
    await runFor(h, MAIL_LOOK_MS + 5_000);
    expect(opens(h)).toHaveLength(1);
    expect(mail.judged).toHaveLength(1);
  });

  it("opens a link only after the inbox has been quiet for the settle time: an email that lands just before the real one makes the pair ambiguous, and nothing is opened", async () => {
    const { h, mail, opened } = await linkRequest({});
    // a lookalike lands first and reads as a sign-in email; the model takes its link
    mail.messages.push({
      ...LinkMail,
      id: "lookalike",
      text: "Sign in: https://www.example.com/auth/magic/sign-in-link-4",
      received: START + 2 * 60_000 + 1_000,
    });
    await runFor(h, AUTO_GRACE_MS + 2_000);
    expect(mail.judged).toHaveLength(1);
    expect(opens(h)).toEqual([]);
    // the real one comes seconds after, inside the settle time
    mail.messages.push({ ...LinkMail, id: "real", received: START + 2 * 60_000 + 6_000 });
    await runFor(h, LINK_SETTLE_MS + 10_000);
    expect(opens(h)).toEqual([]);
    expect(h.outcomes).toEqual([{ runId: "run-1", text: ambiguousLinkLine("example.com") }]);
    expect(looked(mail)).toEqual(["looking", "none"]);
    expect(h.signins.syncFrames()).toEqual([opened]);
  });

  it("opens the one email's link at the end of the settle time, not before it", async () => {
    const { h, mail } = await linkRequest({});
    mail.messages.push({ ...LinkMail, received: START + 2 * 60_000 + 1_000 });
    await runFor(h, AUTO_GRACE_MS + LINK_SETTLE_MS - 4_000);
    expect(mail.judged).toHaveLength(1);
    expect(opens(h)).toEqual([]);
    await runFor(h, 8_000);
    expect(opens(h)).toHaveLength(1);
  });

  it("names a message by the provider's id, so two emails of one second, one sender and one subject are two", async () => {
    const { h, mail } = await linkRequest({});
    const same = { ...LinkMail, received: START + 2 * 60_000 + 1_000 };
    mail.messages.push({ ...same, id: "m1" }, { ...same, id: "m2", text: "Sign in: https://www.example.com/auth/magic/sign-in-link-4" });
    await runFor(h, AUTO_GRACE_MS + 3_000);
    expect(mail.judged).toEqual([]);
    expect(opens(h)).toEqual([]);
    expect(h.outcomes).toEqual([{ runId: "run-1", text: ambiguousLinkLine("example.com") }]);
  });

  it("lets no link go on a read that began before its settle time, however near the window's end it was chosen: a second email up to the settle makes the pair ambiguous", async () => {
    // the first email comes at `first` seconds into the look, the second just before its settle time (10 s after the first), at every second near the end
    const trial = async (first: number): Promise<Harness & { judged: number }> => {
      const { h, mail } = await linkRequest({});
      const now0 = START + 2 * 60_000;
      const second = first + LINK_SETTLE_MS / 1_000 - 1;
      const email = (id: string, at: number, text: string): void => void mail.messages.push({ ...LinkMail, id, text, received: now0 + at * 1_000 });
      for (let at = 0; at <= second + 30; at += 1) {
        if (at === first) {
          email("first", at, `Sign in: ${Link}`);
        }
        if (at === second) {
          email("second", at, "Sign in: https://www.example.com/auth/magic/sign-in-link-4");
        }
        await runFor(h, 1_000);
      }
      return Object.assign(h, { judged: mail.judged.length });
    };
    const look = MAIL_LOOK_MS / 1_000;
    for (let first = look - 12; first <= look - 2; first += 1) {
      const h = await trial(first);
      expect(opens(h), `first at ${first}`).toEqual([]);
      // chosen at all: the pair is ambiguous; not chosen (the window ended before the first was read): nothing opened is the whole of it
      if (h.judged > 0) {
        expect(h.outcomes, `first at ${first}`).toEqual([{ runId: "run-1", text: ambiguousLinkLine("example.com") }]);
      }
    }
  }, 60_000);

  it("opens a link in the browser its request is for, the cloud's or the person's Chrome, and nowhere else", async () => {
    for (const where of ["cloud", "chrome"] as const) {
      const mail = new MailStandIn();
      const h = harness({ open_signin_link: Open }, mail, {});
      h.signins.acted("run-1", START);
      h.pass(2 * 60_000);
      const asked = await h.signins.askLink("run-1", Page, where);
      expect(asked).toEqual({ requestId: expect.any(String) });
      mail.messages.push({ ...LinkMail, received: START + 2 * 60_000 - 1_000 });
      h.signins.clear(phone, { type: "signin_clear", requestId: h.told[0]?.frame.requestId ?? "" });
      await runFor(h, AUTO_GRACE_MS + LINK_SETTLE_MS + 5_000);
      expect(
        opens(h).map((call) => call.where),
        where,
      ).toEqual([where]);
    }
  });

  it("opens a link it found by itself in the cloud box as in a Chrome", async () => {
    const trial = async (where: "cloud" | "chrome"): Promise<Harness> => {
      const mail = new MailStandIn();
      const h = harness({ open_signin_link: Open }, mail, {});
      h.signins.acted("run-1", START);
      h.pass(2 * 60_000);
      await h.signins.askLink("run-1", Page, where);
      mail.messages.push({ ...LinkMail, received: START + 2 * 60_000 - 1_000 });
      clearedBy(h, h.told[0]?.frame as SigninFrame);
      await runFor(h, AUTO_GRACE_MS + LINK_SETTLE_MS + 5_000);
      return h;
    };
    expect(opens(await trial("cloud")).map((call) => call.where)).toEqual(["cloud"]);
    expect(opens(await trial("chrome")).map((call) => call.where)).toEqual(["chrome"]);
  });

  it("begins one look by itself for a request, whatever it found: a word again, from a blip, another device or a restart, begins no other", async () => {
    let saved: readonly KeptRequest[] = [];
    const keep = {
      save: (requests: readonly KeptRequest[]) => {
        saved = requests;
      },
      load: () => saved,
    };
    let spends = 0;
    const spend = async (): Promise<"ok"> => {
      spends += 1;
      return "ok";
    };
    const { h, mail, opened } = await linkRequest({ keep, spend });
    // two devices say it at once: one look, one count
    clearedBy(h, opened);
    await runFor(h, MAIL_LOOK_MS + AUTO_GRACE_MS + 5_000);
    expect(spends).toBe(1);
    expect(mail.asked.length).toBeGreaterThan(0);
    // the look found no mail; the device says it again after a reconnect
    const asked = mail.asked.length;
    clearedBy(h, opened);
    await runFor(h, AUTO_GRACE_MS + 10_000);
    expect(spends).toBe(1);
    expect(mail.asked.length).toBe(asked);
    // and so after a restart: the mark is kept with the request
    expect(saved).toEqual([expect.objectContaining({ requestId: opened.requestId, autoTried: true })]);
    const next = new MailStandIn();
    const woken = harness({ open_signin_link: Open }, next, { keep: { save: () => undefined, load: () => saved }, spend });
    woken.signins.restore(() => true);
    woken.pass(2 * 60_000);
    woken.signins.clear(phone, { type: "signin_clear", requestId: opened.requestId });
    await runFor(woken, AUTO_GRACE_MS + 10_000);
    expect(spends).toBe(1);
    expect(next.asked).toEqual([]);
  });

  // The look in the mail is a promise of the instance that went: a restart in the middle of it leaves a request with no look and no end coming.
  describe("a look by itself that a restart cut short", () => {
    const flowing = (told: string[]): Partial<SignInsParts> => ({
      flow: { owns: () => true, result: (_run, _request, result) => void told.push(result.kind), holder: () => undefined, cancel: () => undefined },
    });

    /** A request whose look by itself began, and the instance that goes while it runs; the kept requests are the record the next instance reads. */
    async function cutShort(): Promise<{ kept: () => readonly KeptRequest[]; spends: () => number; opened: SigninFrame }> {
      const kept = { saved: [] as readonly KeptRequest[] };
      let spent = 0;
      const extra: Partial<SignInsParts> = {
        keep: {
          save: (requests) => {
            kept.saved = requests;
          },
          load: () => kept.saved,
        },
        spend: async () => {
          spent += 1;
          return "ok";
        },
      };
      const { h, mail, opened } = await linkRequest(extra);
      await runFor(h, 5_000);
      expect(mail.asked.length).toBeGreaterThan(0);
      expect(spent).toBe(1);
      expect(kept.saved).toEqual([expect.objectContaining({ requestId: opened.requestId, autoTried: true })]);
      expect(kept.saved[0]?.mailOver).toBeUndefined();
      return {
        kept: () => kept.saved,
        spends: () => spent,
        opened,
      };
    }

    /** The next instance: the kept requests read back, with the clock where the first left it. */
    function after(first: { kept: () => readonly KeptRequest[]; spends: () => number }, told: string[]): { h: Harness; mail: MailStandIn } {
      const mail = new MailStandIn();
      const h = harness({ open_signin_link: Open }, mail, {
        ...flowing(told),
        keep: { save: () => undefined, load: () => first.kept() },
        spend: async () => {
          throw new Error("a look resumed spends no second count");
        },
      });
      h.pass(2 * 60_000);
      return { h, mail };
    }

    it("is looked again once where the level alone decides, and the flow is told nothing while it looks, with no second count", async () => {
      const first = await cutShort();
      const told: string[] = [];
      // restart one: the look begins again (the flow owns the run by the time it does), the count is not spent again
      const next = after(first, told);
      next.h.signins.restore(() => true);
      await runFor(next.h, 5_000);
      expect(next.mail.asked.length).toBeGreaterThan(0);
      expect(told).toEqual([]);
      expect(first.spends()).toBe(1);
    });

    it("ends the request in the plain stop at a second restart, looking no more", async () => {
      const first = await cutShort();
      // the record the first restart leaves: the look resumed once, and cut short again
      const resumed = first.kept().map((each) => ({ ...each, lookResumed: true }));
      const told: string[] = [];
      const next = after({ ...first, kept: () => resumed }, told);
      next.h.signins.restore(() => true);
      await runFor(next.h, 5_000);
      expect(next.mail.asked).toEqual([]);
      expect(told).toEqual(["unlooked"]);
      expect(next.h.signins.describe(first.opened.requestId)?.mailOver).toBe(true);
    });

    it("keeps that a look resumed was resumed, with the request", async () => {
      const first = await cutShort();
      const kept = { saved: first.kept() };
      const mail = new MailStandIn();
      const h = harness({ open_signin_link: Open }, mail, {
        ...flowing([]),
        keep: {
          save: (requests) => {
            kept.saved = requests;
          },
          load: () => kept.saved,
        },
        spend: async () => "ok",
      });
      h.pass(2 * 60_000);
      h.signins.restore(() => true);
      await runFor(h, 1_000);
      expect(kept.saved).toEqual([expect.objectContaining({ requestId: first.opened.requestId, autoTried: true, lookResumed: true })]);
    });

    it("leaves a request whose look genuinely ended before the restart as it is: not looked again, and not told unlooked", async () => {
      const first = await cutShort();
      // the record of a request whose look found nothing and ended (`mailOver` kept): it waits on the person's typed code
      const ended = first.kept().map((each) => ({ ...each, mailOver: true }));
      const told: string[] = [];
      const next = after({ ...first, kept: () => ended }, told);
      next.h.signins.restore(() => true);
      await runFor(next.h, 5_000);
      expect(next.mail.asked).toEqual([]);
      expect(told).toEqual([]);
      expect(next.h.signins.describe(first.opened.requestId)).toMatchObject({ state: "open", mailOver: true });
    });

    it("keeps a device's veto at once, with the request, so a restart before the look ends does not look again", async () => {
      const kept = { saved: [] as readonly KeptRequest[] };
      const { h, mail, opened } = await linkRequest({
        keep: {
          save: (requests) => {
            kept.saved = requests;
          },
          load: () => kept.saved,
        },
        spend: async () => "ok",
      });
      await runFor(h, 5_000);
      expect(mail.asked.length).toBeGreaterThan(0);
      expect(kept.saved[0]?.mailOver).toBeUndefined();
      h.signins.hold({ type: "signin_hold", requestId: opened.requestId, state: "needs_you", why: "never_fill" });
      expect(kept.saved).toEqual([expect.objectContaining({ requestId: opened.requestId, autoTried: true, mailOver: true })]);
    });

    it("leaves a request whose look was never begun by itself alone", async () => {
      const kept: KeptRequest[] = [];
      const { h, opened } = await linkRequest(
        { keep: { save: (requests) => void kept.splice(0, kept.length, ...requests), load: () => kept } },
        undefined,
        false,
      );
      expect(kept).toEqual([expect.not.objectContaining({ autoTried: true })]);
      const told: string[] = [];
      const next = after({ kept: () => kept, spends: () => 0 }, told);
      next.h.signins.restore(() => true);
      await runFor(next.h, 5_000);
      expect(next.mail.asked).toEqual([]);
      expect(told).toEqual([]);
      expect(next.h.signins.describe(opened.requestId)).toMatchObject({ state: "open", mailOver: false });
      void h;
    });
  });

  it("keeps the task's count and the replay mark through a Chrome that restarts while the task goes on, and drops them at the task's real end", async () => {
    const dropped: string[] = [];
    const { h, mail, opened } = await linkRequest({ spent: (runId) => void dropped.push(runId) });
    mail.messages.push({ ...LinkMail, received: START + 2 * 60_000 - 2_000 });
    await runFor(h, AUTO_GRACE_MS + LINK_SETTLE_MS + 5_000);
    expect(opens(h)).toHaveLength(1);
    // the Chrome restarts and the task goes on: its requests end, what the task has used stays
    h.signins.taskEnded("run-1");
    expect(dropped).toEqual([]);
    h.pass(1_000);
    h.signins.acted("run-1", START + 2 * 60_000 + 30_000);
    const again = await h.signins.askLink("run-1", Page, "cloud");
    expect(again).toEqual({ requestId: expect.any(String) });
    h.signins.mail(phone, { type: "signin_mail", requestId: String(typeof again === "object" ? again.requestId : "") });
    await runFor(h, MAIL_LOOK_MS + 5_000);
    expect(opens(h)).toHaveLength(1);
    expect(opened.requestId).not.toBe("");
    h.signins.taskEnded("run-1", true);
    expect(dropped).toEqual(["run-1"]);
  });

  it("keeps the mark of the last link opened with the next request, so a restart does not read that mail again", async () => {
    let saved: readonly KeptRequest[] = [];
    const keep = {
      save: (requests: readonly KeptRequest[]) => {
        saved = requests;
      },
      load: () => saved,
    };
    const { h, mail, opened } = await linkRequest({ keep });
    const received = START + 2 * 60_000 - 2_000;
    mail.messages.push({ ...LinkMail, received });
    h.signins.mail(phone, { type: "signin_mail", requestId: opened.requestId });
    await runFor(h, LINK_SETTLE_MS + 5_000);
    expect(opens(h)).toHaveLength(1);
    h.pass(1_000);
    // the task acts again within seconds of that mail's arrival, so its window reaches back over it
    h.signins.acted("run-1", received + 1_000);
    const again = await h.signins.askLink("run-1", Page, "cloud");
    const requestId = typeof again === "object" ? again.requestId : "";
    expect(saved).toEqual([expect.objectContaining({ requestId, after: received + 1 })]);
    // the object is evicted and wakes: the request comes back with the mark, and the same mail, still in the inbox, is not taken for it
    const restart = async (load: () => readonly KeptRequest[]): Promise<Harness> => {
      const next = new MailStandIn();
      next.messages.push({ ...LinkMail, received });
      const woken = harness({ open_signin_link: Open }, next, { keep: { save: () => undefined, load } });
      woken.signins.restore(() => true);
      woken.pass(2 * 60_000);
      woken.signins.mail(phone, { type: "signin_mail", requestId });
      await runFor(woken, LINK_SETTLE_MS + 10_000);
      return woken;
    };
    expect(opens(await restart(() => saved))).toEqual([]);
    // and without the mark the same mail would be taken again
    expect(opens(await restart(() => saved.map(({ after: _, ...rest }) => rest)))).toHaveLength(1);
  });

  it("writes one content-free audit event of a link opened by itself, and of one that would not open", async () => {
    const { h, mail } = await linkRequest({}, { open_signin_link: { outcome: "refused", code: "unsafe_frame" } });
    mail.messages.push({ ...LinkMail, received: START + 2 * 60_000 + 5_000 });
    await runFor(h, AUTO_GRACE_MS + LINK_SETTLE_MS + 5_000);
    expect(h.audited).toEqual([{ at: expect.any(Number), actor: "sylo", action: "vault.use", kind: "other", outcome: "failed", site: "www.example.com" }]);
    expect(readable(h, mail)).not.toContain(Magic);
  });

  it("opens no link by itself until a device says it judged the request, and a device that is connected and silent leaves the person's tap as it was", async () => {
    const silent = await linkRequest({}, undefined, false);
    silent.mail.messages.push({ ...LinkMail, received: START + 2 * 60_000 + 5_000 });
    await runFor(silent.h, MAIL_LOOK_MS + 10_000);
    expect(silent.mail.asked).toEqual([]);
    expect(opens(silent.h)).toEqual([]);
    // the person's own tap still looks, as it always did
    silent.h.signins.mail(phone, { type: "signin_mail", requestId: silent.opened.requestId });
    await runFor(silent.h, LINK_SETTLE_MS + 15_000);
    expect(opens(silent.h)).toHaveLength(1);
  });

  it("starts no look by itself once the task's, the hour's or the day's count is used", async () => {
    for (const used of ["task", "hour", "day"] as const) {
      const { h, mail } = await linkRequest({ spend: async () => used });
      mail.messages.push({ ...LinkMail, received: START + 2 * 60_000 + 5_000 });
      await runFor(h, AUTO_GRACE_MS + 5_000);
      expect(mail.asked, used).toEqual([]);
      expect(
        h.logged.some((line) => line.includes(`"why":"${used}"`)),
        used,
      ).toBe(true);
      expect(
        h.told.map(({ frame }) => frame.state),
        used,
      ).toEqual(["open"]);
    }
  });

  it("opens no request, and says to update, where the only device connected is a build that cannot show it", async () => {
    const mail = new MailStandIn();
    const h = harness({ open_signin_link: Open }, mail, { onlyOlder: (minor) => minor === SIGNIN_LINK_MINOR });
    h.signins.acted("run-1", START);
    h.pass(2 * 60_000);
    expect(await h.signins.askLink("run-1", Page, "cloud")).toBe("update_needed");
    expect(h.told).toEqual([]);
    expect(h.signins.syncFrames()).toEqual([]);
    expect(h.calls).toEqual([]);
  });

  it("is ended by a newer request of the task, which stands alone", async () => {
    const { h, opened } = await linkRequest();
    h.pass(1_000);
    h.signins.acted("run-1", START + 2 * 60_000 + 1_000);
    const newer = await h.signins.askLink("run-1", Page, "cloud");
    expect(newer).toEqual({ requestId: expect.any(String) });
    const order = h.told.map((each) => `${each.frame.requestId === opened.requestId ? "first" : "second"} ${each.frame.state}`);
    expect(order).toEqual(["first open", "first ended", "second open"]);
    expect(h.signins.syncFrames()).toHaveLength(1);
  });
});

// The look in the mail: every connected inbox and spam, whatever address the page said, for 6 minutes with the asks spaced out as it goes, a link as well as a code, and a stop
// that says how long it looked.
describe("the look in the mail", () => {
  const SpamAuth = "mx.google.com; dkim=pass header.d=example.com; dmarc=pass header.from=example.com";
  const clearedBy = (h: Harness, opened: SigninFrame): void => h.signins.clear(phone, { type: "signin_clear", requestId: opened.requestId });

  async function request(extra: Partial<SignInsParts> = {}): Promise<{ h: Harness; mail: MailStandIn; opened: SigninFrame }> {
    const mail = new MailStandIn();
    const h = harness(CODE_ANSWERS, mail, { ...extra });
    h.signins.acted("run-1", START);
    h.pass(2 * 60_000);
    await h.signins.offer("run-1", CODE_FIELD, "https://www.example.com/login");
    const opened = h.told[0]?.frame;
    if (opened === undefined) {
      throw new Error("no request opened");
    }
    clearedBy(h, opened);
    return { h, mail, opened };
  }

  it("takes a code that arrives after 4 minutes", async () => {
    const { h, mail } = await request();
    await runFor(h, 4 * 60_000);
    mail.messages.push({ ...SITE_MAIL, received: START + 2 * 60_000 + 4 * 60_000 });
    await runFor(h, 30_000);
    expect(mail.sealed.map((each) => each.code)).toEqual(["482913"]);
    expect(h.outcomes.map((each) => each.text)).toEqual([expect.stringContaining(FILLED.slice(0, 20))]);
  });

  it("takes a code that landed in spam, vouched for by the provider, and one in a second inbox", async () => {
    const { h, mail } = await request();
    mail.messages.push({ ...SITE_MAIL, id: "s1", spam: true, authentication: SpamAuth, received: START + 2 * 60_000 + 20_000 });
    await runFor(h, 10_000);
    expect(mail.sealed.map((each) => each.code)).toEqual(["482913"]);
    // (the inboxes are read in `connectors/inbox.ts`: its tests hold every connection, inbox and spam)
  });

  it("takes no code from spam that nobody vouches for", async () => {
    const { h, mail } = await request();
    mail.messages.push({ ...SITE_MAIL, id: "s1", spam: true, received: START + 2 * 60_000 + 20_000 });
    await runFor(h, MAIL_LOOK_MS + 10_000);
    expect(mail.sealed).toEqual([]);
  });

  it("goes on for 6 minutes, asks at 5, then 10, then 15 seconds, and then says plainly how long it looked, naming no card and no tap in its stop", async () => {
    const { h, mail } = await request();
    const startedAt = START + 2 * 60_000;
    await runFor(h, MAIL_LOOK_MS - 5_000);
    expect(looked(mail)).toEqual(["looking"]);
    expect(h.outcomes).toEqual([]);
    await runFor(h, 10_000);
    expect(looked(mail)).toEqual(["looking", "none"]);
    expect(h.outcomes).toEqual([{ runId: "run-1", text: noCodeLine("example.com", 6) }]);
    expect(noCodeLine("example.com")).toBe("No code came from example.com in 6 minutes. Tell them, and that they can type it on the sign-in card.");
    expect(Math.max(...mail.asked)).toBeLessThanOrEqual(startedAt + MAIL_LOOK_MS);
    const gaps = mail.asked.slice(1).map((at, index) => at - (mail.asked[index] ?? at));
    expect(gaps.filter((gap) => gap > 0)).toEqual(expect.arrayContaining([MAIL_POLL_MS, 2 * MAIL_POLL_MS, 3 * MAIL_POLL_MS]));
    expect(Math.max(...gaps)).toBeLessThanOrEqual(3 * MAIL_POLL_MS);
    // fewer asks than one every 5 seconds would make in the same 6 minutes
    expect(mail.asked.length).toBeLessThan(MAIL_LOOK_MS / MAIL_POLL_MS);
    expect(h.signins.mailWindow("run-1")).toEqual({ minutes: 6, link: false, came: false });
    expect(h.signins.capExtraMs("run-1")).toBe(MAIL_LOOK_MS - MAIL_HELD_MS);
  });

  it("reads the inbox whatever address the page said", async () => {
    const mail = new MailStandIn();
    const h = harness(CODE_ANSWERS, mail, {});
    h.signins.acted("run-1", START);
    h.pass(2 * 60_000);
    await h.signins.ask(
      "run-1",
      { ref: "e4", role: "textbox", name: "Verification code", sentTo: "someone@elsewhere.example" },
      "https://www.example.com/login",
    );
    const opened = h.told[0]?.frame;
    expect((opened as { mail?: boolean } | undefined)?.mail).toBe(true);
    if (opened !== undefined) {
      clearedBy(h, opened);
    }
    mail.messages.push({ ...SITE_MAIL, received: START + 2 * 60_000 + 20_000 });
    await runFor(h, 10_000);
    expect(mail.sealed.map((each) => each.code)).toEqual(["482913"]);
  });

  describe("for a link", () => {
    // biome-ignore lint/security/noSecrets: a made-up link.
    const Link = "https://www.example.com/auth/magic/Zx81QkLm20abCdEf";
    const LinkMail = { id: "l1", from: "no-reply@example.com", subject: "Your sign in link", text: `Click to sign in: ${Link}`, authentication: SpamAuth };
    const Open = { outcome: "done", text: JSON.stringify({ opened: true, url: "https://www.example.com" }) } as const;

    async function linkRequest(): Promise<{ h: Harness; mail: MailStandIn }> {
      const mail = new MailStandIn();
      const h = harness({ open_signin_link: Open }, mail, {});
      h.signins.acted("run-1", START);
      h.pass(2 * 60_000);
      await h.signins.askLink("run-1", "https://www.example.com/check-your-email", "cloud");
      const opened = h.told[0]?.frame;
      if (opened === undefined) {
        throw new Error("no request opened");
      }
      clearedBy(h, opened);
      return { h, mail };
    }

    it("opens a link that arrives after 4 minutes", async () => {
      const { h, mail } = await linkRequest();
      await runFor(h, 4 * 60_000);
      mail.messages.push({ ...LinkMail, received: START + 2 * 60_000 + 4 * 60_000 });
      await runFor(h, 60_000);
      expect(h.calls.filter((call) => call.op === "open_signin_link").length).toBe(1);
      expect(h.outcomes.map((each) => each.text).includes(noLinkLine("example.com"))).toBe(false);
    });

    it("says plainly after 6 minutes that no link came, and whether mail from the site came with none that could be used", async () => {
      const none = await linkRequest();
      await runFor(none.h, MAIL_LOOK_MS + 10_000);
      expect(none.h.outcomes).toEqual([{ runId: "run-1", text: noLinkLine("example.com", 6) }]);
      expect(none.h.signins.mailWindow("run-1")).toEqual({ minutes: 6, link: true, came: false });
      // mail from the site came, with a code and no link
      const code = await linkRequest();
      code.mail.messages.push({ ...SITE_MAIL, authentication: SpamAuth, received: START + 2 * 60_000 + 20_000 });
      await runFor(code.h, MAIL_LOOK_MS + 10_000);
      expect(code.h.signins.mailWindow("run-1")).toEqual({ minutes: 6, link: true, came: true });
    });
  });
});

// Sylo typed the person's own email itself (lab at Transcendence): with no device connected nothing says the site is not one it never fills, so the request's look in the mail
// begins at its opening, and a site that emails a link where its page shows a code field is read for it (`ownTyped`).
describe("the look in the mail that begins from Sylo's own act", () => {
  const SpamAuth = "mx.google.com; dkim=pass header.d=example.com; dmarc=pass header.from=example.com";
  // biome-ignore lint/security/noSecrets: a made-up link.
  const Link = "https://www.example.com/auth/magic/Zx81QkLm20abCdEf";
  const LinkMail = { id: "l1", from: "no-reply@example.com", subject: "Your sign in link", text: `Click to sign in: ${Link}`, authentication: SpamAuth };
  const Open = { outcome: "done", text: JSON.stringify({ opened: true, url: "https://www.example.com" }) } as const;
  const answers = { ...CODE_ANSWERS, open_signin_link: Open } as const;
  const Sent = START + 2 * 60_000;

  /** The code field of a page where the attempt typed the person's own email, or (`ownTyped` false) any other way a code request opens. */
  async function opened(ownTyped: boolean, extra: Partial<SignInsParts> = {}): Promise<{ h: Harness; mail: MailStandIn }> {
    const mail = new MailStandIn();
    const h = harness(answers, mail, extra);
    h.signins.acted("run-1", START);
    h.pass(2 * 60_000);
    await h.signins.ask("run-1", { ref: "e4", role: "textbox", name: "Verification code" }, "https://www.example.com/login", undefined, false, ownTyped);
    return { h, mail };
  }

  it("starts the look at the request's opening with no device's word, and takes the code", async () => {
    const { h, mail } = await opened(true);
    mail.messages.push({ ...SITE_MAIL, received: Sent + 5_000 });
    await runFor(h, AUTO_GRACE_MS + 2_000);
    expect(h.logged).toContain(`box.signin {"step":"look_start","run":"${RUN_TAG}","by":"own_email"}`);
    expect(h.logged.filter((line) => line.includes('"device_clear"'))).toEqual([]);
    expect(mail.sealed.map((each) => each.code)).toEqual(["482913"]);
  });

  it("starts no look for a request the attempt did not type its own email for", async () => {
    const not = await opened(false);
    not.mail.messages.push({ ...SITE_MAIL, received: Sent + 5_000 });
    await runFor(not.h, 30_000);
    expect(not.h.logged.filter((line) => line.includes('"look_start"'))).toEqual([]);
    expect(not.mail.sealed).toEqual([]);
  });

  it("is ended by a device's later word that the site is one it never fills, before any mail is read", async () => {
    const { h, mail } = await opened(true);
    const requestId = h.told[0]?.frame.requestId ?? "";
    h.signins.hold({ type: "signin_hold", requestId, state: "needs_you", why: "never_fill" });
    mail.messages.push({ ...SITE_MAIL, received: Sent + 5_000 });
    await runFor(h, AUTO_GRACE_MS + 5_000);
    expect(mail.sealed).toEqual([]);
    expect(mail.asked).toEqual([]);
  });

  it("opens the one sign-in link of the one message a code request's site emailed in place of a code", async () => {
    const { h, mail } = await opened(true);
    mail.messages.push({ ...LinkMail, received: Sent + 5_000 });
    await runFor(h, AUTO_GRACE_MS + LINK_SETTLE_MS + 15_000);
    expect(h.calls.filter((call) => call.op === "open_signin_link")).toEqual([{ op: "open_signin_link", args: { run: "run-1", url: Link } }]);
    expect(mail.sealed).toEqual([]);
    expect(JSON.stringify([h.logged, h.told, h.outcomes])).not.toContain(Link);
  });

  describe("a shared host's link", () => {
    const begun = (extra: Partial<SignInsParts>, open: BrowserAnswer = Open) => {
      const mail = new MailStandIn();
      const h = harness({ ...CODE_ANSWERS, open_signin_link: open }, mail, extra);
      h.signins.acted("run-1", START);
      h.pass(2 * 60_000);
      return h.signins
        .ask("run-1", { ref: "e4", role: "textbox", name: "Verification code" }, "https://www.example.com/login", undefined, false, true)
        .then(() => ({ h, mail }));
    };
    const opening = async (extra: Partial<SignInsParts>, open: BrowserAnswer = Open): Promise<Harness> => {
      const { h, mail } = await begun(extra, open);
      mail.messages.push({ ...LinkMail, received: Sent + 5_000 });
      await runFor(h, AUTO_GRACE_MS + LINK_SETTLE_MS + 15_000);
      return h;
    };

    it("says apex to a box of minor 41 or later, and to no other", async () => {
      const apex = await opening({ boxMinor: () => LINK_APEX_MINOR });
      expect(apex.calls.filter((call) => call.op === "open_signin_link")).toEqual([{ op: "open_signin_link", args: { run: "run-1", url: Link, apex: true } }]);
      // a box that has not updated, or no minor known: the call is as it was
      for (const extra of [{ boxMinor: () => LINK_APEX_MINOR - 1 }, {}]) {
        const h = await opening(extra);
        expect(h.calls.filter((call) => call.op === "open_signin_link")).toEqual([{ op: "open_signin_link", args: { run: "run-1", url: Link } }]);
      }
    });

    it("records where the link landed and, on a refusal, where it stood: fixed words, never the address", async () => {
      const landed = await opening(
        { boxMinor: () => LINK_APEX_MINOR },
        {
          outcome: "done",
          text: JSON.stringify({ opened: true, url: "https://www.example.com", landed: "site" }),
        },
      );
      expect(landed.logged.find((line) => line.includes('"step":"filled"'))).toContain('"landed":"site"');
      for (const [detail, fields] of [
        ["link_under_site", '"code":"unsafe_frame","link_host":"under_site"'],
        ["link_other", '"code":"unsafe_frame","link_host":"other"'],
        ["link_not_https", '"code":"unsafe_frame","link_host":"not_https"'],
        ["link_site_landed_other", '"code":"unsafe_frame","link_host":"site","landed":"other"'],
      ] as const) {
        const h = await opening({ boxMinor: () => LINK_APEX_MINOR }, { outcome: "refused", code: "unsafe_frame", detail });
        expect(
          h.logged.find((line) => line.includes('"step":"failed"')),
          detail,
        ).toContain(fields);
        expect(JSON.stringify(h.logged)).not.toContain(Link);
      }
      // a word the edge does not know is written as nothing, and an answer of an older box (no detail) as it was
      const unknown = await opening({ boxMinor: () => LINK_APEX_MINOR }, { outcome: "refused", code: "unsafe_frame", detail: "link_made_up" });
      expect(unknown.logged.find((line) => line.includes('"step":"failed"'))).not.toContain("link_host");
    });
  });

  it("opens nothing for two links in the message, a second message, or a link off the site, and a code in a later message still wins", async () => {
    const two = await opened(true);
    two.mail.messages.push({ ...LinkMail, text: `${LinkMail.text} or ${Link}2`, received: Sent + 5_000 });
    await runFor(two.h, AUTO_GRACE_MS + LINK_SETTLE_MS + 30_000);
    expect(two.h.calls.filter((call) => call.op === "open_signin_link")).toEqual([]);
    const second = await opened(true);
    second.mail.messages.push({ ...LinkMail, received: Sent + 5_000 }, { ...LinkMail, id: "l2", text: `Click to sign in: ${Link}2`, received: Sent + 6_000 });
    await runFor(second.h, AUTO_GRACE_MS + LINK_SETTLE_MS + 30_000);
    expect(second.h.calls.filter((call) => call.op === "open_signin_link")).toEqual([]);
    const off = await opened(true);
    // biome-ignore lint/security/noSecrets: a made-up link.
    off.mail.messages.push({ ...LinkMail, text: "Click to sign in: https://tracker.example.net/auth/magic/Zx81QkLm20abCdEf", received: Sent + 5_000 });
    await runFor(off.h, AUTO_GRACE_MS + LINK_SETTLE_MS + 30_000);
    expect(off.h.calls.filter((call) => call.op === "open_signin_link")).toEqual([]);
    expect(off.mail.judged).toEqual([]);
    // the look went on to its end and said the plain line: no link was taken, and the person is told no code came
    for (const each of [two, second, off]) {
      await runFor(each.h, MAIL_LOOK_MS + 10_000);
      expect(each.h.calls.filter((call) => call.op === "open_signin_link")).toEqual([]);
      expect(each.h.outcomes.map((line) => line.text)).toEqual([noCodeLine("example.com", 6)]);
    }
    // the record says in whole numbers how far the look got, so a look that read a message and took no link cannot pass for one that read none
    expect(two.h.logged.find((line) => line.includes('"step":"mail_none"'))).toContain('"why":"no_code","seen":1,"refused":1,"links":2');
    expect(off.h.logged.find((line) => line.includes('"step":"mail_none"'))).toContain('"seen":0,"refused":0,"links":0');
    // and what the checks did to the links of the mail it read, in whole numbers (never a link): the two links stood, and the one off the site was refused for being off it
    expect(two.h.logged.find((line) => line.includes('"step":"mail_links"'))).toContain(
      '"links":2,"off_site":0,"refused_word":0,"callback":0,"over_cap":0,"html_only":0',
    );
    expect(off.h.logged.find((line) => line.includes('"step":"mail_links"'))).toContain(
      '"links":1,"off_site":1,"refused_word":0,"callback":0,"over_cap":0,"html_only":0',
    );
    expect(JSON.stringify([two.h.logged, off.h.logged])).not.toContain(Link);
    // a code that comes later is still taken
    const later = await opened(true);
    later.mail.messages.push({ ...LinkMail, text: `${LinkMail.text} or ${Link}2`, received: Sent + 5_000 });
    await runFor(later.h, AUTO_GRACE_MS + 5_000);
    later.mail.messages.push({ ...SITE_MAIL, received: Sent + 40_000 });
    await runFor(later.h, 40_000);
    expect(later.mail.sealed.map((each) => each.code)).toEqual(["482913"]);
  });

  it("goes on for a code when the model cannot judge the one link: the look is not ended as ambiguous", async () => {
    for (const verdict of [() => undefined, () => 7] as const) {
      const { h, mail } = await opened(true);
      mail.verdict = verdict;
      mail.messages.push({ ...LinkMail, received: Sent + 5_000 });
      await runFor(h, AUTO_GRACE_MS + LINK_SETTLE_MS + 30_000);
      expect(h.calls.filter((call) => call.op === "open_signin_link")).toEqual([]);
      expect(h.outcomes).toEqual([]);
      mail.messages.push({ ...SITE_MAIL, received: Sent + 100_000 });
      await runFor(h, 60_000);
      expect(mail.sealed.map((each) => each.code)).toEqual(["482913"]);
    }
  });
});

// No list of ours: a sign-in on a bank's, a payment provider's, an exchange's, a password manager's or an identity provider's page is asked for like any other site's,
// at every level and in every mode. The person's own never-fill sites are kept by their devices.
describe("the sites that were once on a list of ours", () => {
  const Pages = [
    "https://accounts.google.com/v3/signin/identifier",
    "https://appleid.apple.com/auth/authorize",
    "https://login.microsoftonline.com/common/oauth2/v2.0/authorize",
    "https://www.chase.com/login",
    "https://secure.chase.com/web/auth",
    "https://www.schwab.com/login",
    "https://www.paypal.com/signin",
    "https://www.coinbase.com/signin",
    "https://vault.bitwarden.com/#/login",
    "https://pay.google.com/gp/w/u/0/home",
    "https://passwords.google.com/",
  ];
  const offering = (origin: string, top = origin) => ({ fill_offer: { outcome: "done", text: JSON.stringify({ ...OFFER, origin, top }) } }) as const;

  it("opens a request on each page", async () => {
    for (const page of Pages) {
      const h = harness(offering(new URL(page).origin));
      expect(await h.signins.offer("run-1", PASSWORD, page), page).toBe(true);
      expect(h.told.length, page).toBe(1);
    }
  });

  it("opens a request for a frame of such a site under a page of another site", async () => {
    for (const frame of ["https://accounts.google.com", "https://www.bankofamerica.com", "https://checkout.stripe.com", "https://www.coinbase.com"]) {
      const h = harness(offering(frame, "https://www.example.com"));
      expect(await h.signins.offer("run-1", PASSWORD, "https://www.example.com/login"), frame).toBe(true);
      expect(h.told, frame).toHaveLength(1);
    }
  });

  it("asks for an emailed link on each page like on any other", async () => {
    for (const page of Pages) {
      const mail = new MailStandIn();
      const h = harness({ open_signin_link: { outcome: "done", text: JSON.stringify({ opened: 1 }) } }, mail);
      h.signins.acted("run-1", START);
      h.pass(2 * 60_000);
      expect(await h.signins.askLink("run-1", page, "cloud"), page).not.toBe("none");
    }
  });
});

describe("a sign-in request the pod answers (client protocol, rule 1093)", () => {
  /** A pod that answers with `sealed`, or declines with undefined, and what it was asked. */
  function pod(
    sealed: string | undefined,
    forgot: string[] = [],
  ): { readonly part: PodFill; readonly asked: { readonly runId: string; readonly field: string; readonly expires: number }[] } {
    const asked: { readonly runId: string; readonly field: string; readonly expires: number }[] = [];
    const part = {
      answer: async (ask: { readonly runId: string; readonly offer: { readonly field: string }; readonly expires: number; readonly open: () => boolean }) => {
        asked.push({ runId: ask.runId, field: ask.offer.field, expires: ask.expires });
        return ask.open() ? sealed : undefined;
      },
      forget: (runId: string) => void forgot.push(runId),
    } as unknown as PodFill;
    return { part, asked };
  }

  it("is filled with the pod's seal and told to the task with the site, no username, and ends filled", async () => {
    const answer = pod("c2VhbA");
    const h = harness({}, undefined, { pod: answer.part });
    expect(await h.signins.offer("run-1", PASSWORD, "https://www.example.com/login")).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(answer.asked).toEqual([{ runId: "run-1", field: "password", expires: START + SIGNIN_MAX_MS }]);
    expect(h.calls.find((call) => call.op === "fill")?.args).toEqual({ fill: OFFER.fill, sealed: "c2VhbA" });
    expect(states(h)).toEqual(["AQ:open", "AQ:filling", "AQ:filled"]);
    const said = h.outcomes.map((each) => each.text).join("\n");
    expect(said).toContain("saved login for login.example.com");
    expect(said).not.toContain("Their device typed it in");
    expect(h.audited.map((event) => `${event.action}:${event.outcome}`)).toEqual(["vault.use:done"]);
  });

  it("leaves a request it cannot answer open for a device, as it was, and a device's answer after is taken", async () => {
    const answer = pod(undefined);
    const h = harness({}, undefined, { pod: answer.part });
    await h.signins.offer("run-1", PASSWORD, "https://www.example.com/login");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(states(h)).toEqual(["AQ:open"]);
    expect(h.calls.some((call) => call.op === "fill")).toBe(false);
    await h.signins.answer(phone, { type: "signin_answer", requestId: h.told[0]?.frame.requestId ?? "", sealed: "AAAA" });
    expect(states(h)).toEqual(["AQ:open", "AQ:filling", "AQ:filled"]);
  });

  describe("a new password's request is the pod's alone", () => {
    const NewOffer = { outcome: "done", text: JSON.stringify({ ...OFFER, new: true }) } as const;
    /** A pod of a mode that makes logins (`on`), that makes nothing here so a device's answer would be the only one that could land. */
    const makingPod = (on: boolean): PodFill => ({ on: () => on, answer: async () => undefined, forget: () => undefined }) as unknown as PodFill;
    // The twin run's request id: the harness draws the same one for the same call.
    const idOf = async (answers: Parameters<typeof harness>[0]): Promise<string> => {
      const twin = harness(answers);
      await twin.signins.offer("run-1", PASSWORD, "https://www.example.com/signup");
      return twin.told[0]?.frame.requestId ?? "";
    };

    it("is shown to no device, refuses a device's seal for it, and fills nothing", async () => {
      const h = harness({ fill_offer: NewOffer }, undefined, { pod: makingPod(true) });
      await h.signins.offer("run-1", PASSWORD, "https://www.example.com/signup");
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(h.told).toEqual([]);
      expect(h.signins.syncFrames()).toEqual([]);
      await h.signins.answer(phone, { type: "signin_answer", requestId: await idOf({ fill_offer: NewOffer }), sealed: "AAAA" });
      expect(h.refused).toEqual([phone]);
      expect(h.calls.some((call) => call.op === "fill")).toBe(false);
    });

    it("takes the pod's made fill, and a device's seal after it is still refused", async () => {
      const made = { on: () => true, answer: async () => "bWFkZQ", forget: () => undefined } as unknown as PodFill;
      const h = harness({ fill_offer: NewOffer }, undefined, { pod: made });
      await h.signins.offer("run-1", PASSWORD, "https://www.example.com/signup");
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(h.calls.filter((call) => call.op === "fill").map((call) => call.args)).toEqual([{ fill: OFFER.fill, sealed: "bWFkZQ" }]);
      expect(h.told).toEqual([]);
      await h.signins.answer(phone, { type: "signin_answer", requestId: await idOf({ fill_offer: NewOffer }), sealed: "AAAA" });
      expect(h.refused).toEqual([phone]);
      expect(h.calls.filter((call) => call.op === "fill")).toHaveLength(1);
    });

    it("is as it was for a current password's request, which every device is shown and one answers", async () => {
      const h = harness({}, undefined, { pod: makingPod(true) });
      await h.signins.offer("run-1", PASSWORD, "https://www.example.com/login");
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(states(h)).toEqual(["AQ:open"]);
      await h.signins.answer(phone, { type: "signin_answer", requestId: h.told[0]?.frame.requestId ?? "", sealed: "AAAA" });
      expect(h.refused).toEqual([]);
      expect(states(h)).toEqual(["AQ:open", "AQ:filling", "AQ:filled"]);
    });

    it("is as it was for a new password's request where the mode keeps no pod copies (no pod, or a pod that is off)", async () => {
      for (const kept of [undefined, makingPod(false)]) {
        const h = harness({ fill_offer: NewOffer }, undefined, kept === undefined ? {} : { pod: kept });
        await h.signins.offer("run-1", PASSWORD, "https://www.example.com/signup");
        expect(states(h)).toEqual(["AQ:open"]);
        await h.signins.answer(phone, { type: "signin_answer", requestId: h.told[0]?.frame.requestId ?? "", sealed: "AAAA" });
        expect(h.refused).toEqual([]);
        expect(states(h)).toEqual(["AQ:open", "AQ:filling", "AQ:filled"]);
      }
    });
  });

  it("tells the attempt whether the pod took the request (podTry): true when it answered, false when it declined, with no pod, or for a request not held", async () => {
    const requestOf = (h: ReturnType<typeof harness>): string => h.told[0]?.frame.requestId ?? "";
    const took = harness({}, undefined, { pod: pod("c2VhbA").part });
    await took.signins.offer("run-1", PASSWORD, "https://www.example.com/login");
    expect(await took.signins.podTry(requestOf(took))).toBe(true);
    const declined = harness({}, undefined, { pod: pod(undefined).part });
    await declined.signins.offer("run-1", PASSWORD, "https://www.example.com/login");
    expect(await declined.signins.podTry(requestOf(declined))).toBe(false);
    const none = harness({});
    await none.signins.offer("run-1", PASSWORD, "https://www.example.com/login");
    expect(await none.signins.podTry(requestOf(none))).toBe(false);
    expect(await took.signins.podTry("not-a-request")).toBe(false);
  });

  it("hands the pod the request's veto, and uses no seal the pod made after a device said never_fill or vault_unreadable", async () => {
    for (const why of ["never_fill", "vault_unreadable"] as const) {
      let release: (sealed: string) => void = () => undefined;
      let vetoedAtAsk: boolean | undefined;
      let vetoedAfter: boolean | undefined;
      const part = {
        answer: async (ask: { readonly open: () => boolean; readonly vetoed: () => boolean }) => {
          vetoedAtAsk = ask.vetoed();
          const sealed = await new Promise<string>((resolve) => {
            release = resolve;
          });
          vetoedAfter = ask.vetoed();
          return sealed;
        },
        forget: () => undefined,
      } as unknown as PodFill;
      const h = harness({}, undefined, { pod: part });
      await h.signins.offer("run-1", PASSWORD, "https://www.example.com/login");
      await new Promise((resolve) => setTimeout(resolve, 0));
      h.signins.hold({ type: "signin_hold", requestId: h.told[0]?.frame.requestId ?? "", state: "needs_you", why });
      release("c2VhbA");
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(vetoedAtAsk).toBe(false);
      expect(vetoedAfter).toBe(true);
      expect(
        h.calls.some((call) => call.op === "fill"),
        why,
      ).toBe(false);
      expect(states(h)).not.toContain("AQ:filling");
    }
  });

  describe("while a device asks the person for a login (`level`), another of theirs kept on its own for the site is not filled in its place", () => {
    const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));
    /** The pod itself with a copy filed for the site: a device is connected, so it first waits, and `waited` ends that wait as its 20 seconds would. */
    function ownLogin(over: Partial<PodFillParts> = {}): { readonly part: PodFill; readonly waited: () => Promise<void>; readonly why: string[] } {
      const waits: (() => void)[] = [];
      const why: string[] = [];
      const copy = { item: "login-b", version: 1, sealed: new Uint8Array(8) };
      const part = new PodFill({
        on: () => true,
        logins: { candidates: () => [copy], stored: () => copy },
        seal: () => ({ ok: true, sealed: new Uint8Array([7, 7, 7]) }),
        registrableDomain: () => "example.com",
        sameSite: () => true,
        holder: () => ({ release: null }),
        deviceOnline: () => true,
        holds: () => true,
        spend: async () => "ok",
        now: () => START,
        wait: (_ms: number, open: () => boolean) => new Promise<boolean>((resolve) => waits.push(() => resolve(open()))),
        log: (_event: string, fields: { readonly why?: unknown }) => void why.push(String(fields.why ?? "filled")),
        ...over,
      } as unknown as PodFillParts);
      const waited = async (): Promise<void> => {
        for (const end of waits.splice(0)) {
          end();
        }
        await tick();
      };
      return { part, waited, why };
    }
    const opened = async (part: PodFill): Promise<{ readonly h: Harness; readonly says: (word: Omit<SigninHoldFrame, "type" | "requestId">) => void }> => {
      const h = harness({}, undefined, { pod: part });
      await h.signins.offer("run-1", PASSWORD, "https://www.example.com/login");
      await tick();
      const requestId = h.told[0]?.frame.requestId ?? "";
      return { h, says: (word) => h.signins.hold({ type: "signin_hold", requestId, ...word }) };
    };
    const fills = (h: Harness): number => h.calls.filter((call) => call.op === "fill").length;
    const level = { state: "needs_you", why: "level" } as const;

    it("stands down when the device asked during the pod's wait, and their yes then fills the login they were asked for", async () => {
      const own = ownLogin();
      const { h, says } = await opened(own.part);
      says(level);
      await own.waited();
      expect(own.why).toEqual(["device_answered"]);
      expect(fills(h)).toBe(0);
      expect(states(h)).toEqual(["AQ:open"]);
      await h.signins.answer(phone, { type: "signin_answer", requestId: h.told[0]?.frame.requestId ?? "", sealed: "AAAA" });
      expect(h.calls.find((call) => call.op === "fill")?.args).toMatchObject({ sealed: "AAAA" });
    });

    it("stands down when the device asked after the pod began, at its count and right before the fill", async () => {
      const asked: { now?: () => void } = {};
      const counting = ownLogin({
        spend: async () => {
          asked.now?.();
          return "ok";
        },
      });
      const first = await opened(counting.part);
      asked.now = () => first.says(level);
      await counting.waited();
      expect(counting.why).toEqual(["device_answered"]);
      expect(fills(first.h)).toBe(0);
      // (the seal is made, and the word lands before the fill goes to the box)
      let release: (sealed: string) => void = () => undefined;
      const sealed = { on: () => true, answer: () => new Promise<string>((resolve) => (release = resolve)), forget: () => undefined } as unknown as PodFill;
      const second = await opened(sealed);
      second.says(level);
      release("c2VhbA");
      await tick();
      expect(fills(second.h)).toBe(0);
      expect(states(second.h)).toEqual(["AQ:open"]);
    });

    it("whatever another device says before or after the one that asked", async () => {
      for (const words of [
        [level, { state: "answering" }],
        [{ state: "answering" }, level],
        [level, { state: "needs_you", why: "no_password" }],
      ] as const) {
        const own = ownLogin();
        const { h, says } = await opened(own.part);
        for (const word of words) {
          says(word);
        }
        await own.waited();
        expect(fills(h), JSON.stringify(words)).toBe(0);
      }
    });

    it("fills as it did where no device asked: none said a word, one is answering, or one has no login for it", async () => {
      for (const word of [undefined, { state: "answering" }, { state: "needs_you", why: "no_password" }] as const) {
        const own = ownLogin();
        const { h, says } = await opened(own.part);
        if (word !== undefined) {
          says(word);
        }
        await own.waited();
        expect(own.why, JSON.stringify(word)).toEqual(["filled"]);
        expect(states(h), JSON.stringify(word)).toEqual(["AQ:open", "AQ:filling", "AQ:filled"]);
      }
    });
  });

  it("is never asked for a request that is not a password's, and a request with no pod is as it always was", async () => {
    const answer = pod("c2VhbA");
    const code = harness({ fill_offer: { outcome: "done", text: JSON.stringify({ ...OFFER, field: "code" }) } }, undefined, { pod: answer.part });
    await code.signins.offer("run-1", PASSWORD, "https://www.example.com/login");
    await new Promise((resolve) => setTimeout(resolve, 0));
    // The pod decides for itself what it answers (`PodFill`); here it was asked and declined by field, so nothing was filled.
    expect(code.calls.some((call) => call.op === "fill" && call.args.sealed === "c2VhbA")).toBe(code.told.some(({ frame }) => frame.state === "filled"));
    const without = harness();
    await without.signins.offer("run-1", PASSWORD, "https://www.example.com/login");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(states(without)).toEqual(["AQ:open"]);
  });

  it("tells the pod when the run ends, so it forgets its counts", async () => {
    const forgot: string[] = [];
    const answer = pod(undefined, forgot);
    const h = harness({}, undefined, { pod: answer.part });
    h.signins.taskEnded("run-1", true);
    expect(forgot).toEqual(["run-1"]);
  });
});
