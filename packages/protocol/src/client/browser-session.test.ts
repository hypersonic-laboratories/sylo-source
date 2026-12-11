// The clients' session and a browser task (client protocol, rules 337 to 346 and 504): the site, a hand-over and control its runs carry, and
// the views a full device asks for, controls and closes; a companion watches from 1.70, an older Sylo's can't, and every view goes with its connection.
import { describe, expect, it } from "vitest";
import { decodeClientFrame, encodeServerFrame } from "./codec.ts";
import { BROWSER_VIEW_MINOR, type ClientFrame, COMPANION_VIEW_MINOR, OPEN_BROWSER_MINOR, type ServerFrame, type ViewOfferFrame } from "./frames.ts";
import { ChatSession, SESSION_MINOR, type Step } from "./session.ts";

const AT = Date.UTC(2026, 9, 17, 12, 0, 0);
const RELAY = { urls: ["turns:relay.example.com:443?transport=tcp"], username: "viewer", credential: "secret" };

function session(companion = false): ChatSession {
  let next = 0;
  return new ChatSession({
    afterSeq: 0,
    now: () => AT,
    newId: () => {
      next += 1;
      return `msg-${next}`;
    },
    ...(companion ? { companion: true } : {}),
  });
}

function sent(step: Step): ClientFrame[] {
  return step.frames.map((wire) => {
    const decoded = decodeClientFrame(wire);
    if (!decoded.ok) {
      throw new Error(`the client wrote a frame the server would refuse: ${decoded.code}`);
    }
    return decoded.frame;
  });
}

function feed(chat: ChatSession, ...frames: ServerFrame[]): Step {
  const steps = frames.map((frame) => chat.received(encodeServerFrame(frame)));
  return { frames: steps.flatMap((step) => step.frames), events: steps.flatMap((step) => step.events), shouldReconnect: false };
}

/** A device's connection of `minor`, its sync over. */
function opened(minor = SESSION_MINOR, chat = session()): ChatSession {
  chat.connected();
  feed(chat, { type: "welcome", minor, latestSeq: 0, serverMinor: minor }, { type: "presence", state: "idle", since: AT }, { type: "pong" });
  return chat;
}

const start: ServerFrame = { type: "run_start", runId: "run-1", title: "Filling the cart", at: AT, kind: "browser" };
const offer = (requestId: string, view = "view-1"): ViewOfferFrame => ({
  type: "view_offer",
  requestId,
  runId: "run-1",
  view,
  session: "s".repeat(43),
  expires: AT + 60_000,
  ice: [RELAY],
  iceExpires: AT + 7_200_000,
});

describe("a browser task in the session", () => {
  it("holds the host a run works on, as its last update names it, and a run without one has none", () => {
    const chat = opened();
    feed(chat, start, { type: "run_update", runId: "run-1", state: "running", hostId: "grant-1" });
    expect(chat.runs.get("run-1")).toMatchObject({ kind: "browser", hostId: "grant-1" });
    feed(chat, { type: "run_start", runId: "run-2", title: "In the cloud", at: AT, kind: "browser" }, { type: "run_update", runId: "run-2", state: "running" });
    expect(chat.runs.get("run-2")?.hostId).toBeUndefined();
  });

  it("holds a run's place as its updates said it, and an update with none never overwrites it nor the host (rule 766)", () => {
    const chat = opened();
    feed(chat, start, { type: "run_update", runId: "run-1", state: "running" });
    expect(chat.runs.get("run-1")?.place).toBeUndefined();
    feed(chat, { type: "run_update", runId: "run-1", state: "running", place: "chrome", hostId: "grant-1" });
    expect(chat.runs.get("run-1")).toMatchObject({ place: "chrome", hostId: "grant-1" });
    // an update that says nothing of where it is (a moved-on start, a hand-over) leaves the place and the host as held
    feed(chat, { type: "run_update", runId: "run-1", state: "waiting", handover: true });
    expect(chat.runs.get("run-1")).toMatchObject({ place: "chrome", hostId: "grant-1", handover: true });
    // a host the server cannot name for a moment does not turn the run into one of the cloud's
    feed(chat, { type: "run_update", runId: "run-1", state: "waiting", handover: true, place: "chrome" });
    expect(chat.runs.get("run-1")).toMatchObject({ place: "chrome", hostId: "grant-1" });
    // the run really moved: the place is as the update says it now, and a cloud run holds no host
    feed(chat, { type: "run_update", runId: "run-1", state: "running", place: "cloud" });
    expect(chat.runs.get("run-1")?.place).toBe("cloud");
    expect(chat.runs.get("run-1")?.hostId).toBeUndefined();
  });

  it("speaks the minor that marks an opened browser, and holds the site, a hand-over and control as each update says them", () => {
    expect(SESSION_MINOR).toBeGreaterThanOrEqual(OPEN_BROWSER_MINOR);
    const chat = opened();
    feed(chat, start, { type: "run_update", runId: "run-1", state: "running", label: "On example.com", site: "example.com" });
    expect(chat.runs.get("run-1")).toMatchObject({ kind: "browser", state: "running", site: "example.com" });
    const asked = feed(chat, { type: "run_update", runId: "run-1", state: "waiting", handover: true, site: "example.com" });
    expect(asked.events).toEqual([{ kind: "run_update", run: expect.objectContaining({ state: "waiting", handover: true, site: "example.com" }) }]);
    feed(chat, { type: "run_update", runId: "run-1", state: "waiting", label: "You're in control", control: "person", site: "example.com" });
    const held = chat.runs.get("run-1");
    expect(held).toMatchObject({ control: "person", site: "example.com" });
    expect(held?.handover).toBeUndefined();
    // Handed back, on a page with no site: neither control nor a site is held any more.
    feed(chat, { type: "run_update", runId: "run-1", state: "running", label: "Opening a new tab" });
    expect(chat.runs.get("run-1")).toEqual({
      runId: "run-1",
      title: "Filling the cart",
      state: "running",
      label: "Opening a new tab",
      startedAt: AT,
      kind: "browser",
    });
    // The same update again changes nothing, so nothing is told.
    expect(feed(chat, { type: "run_update", runId: "run-1", state: "running", label: "Opening a new tab" }).events).toEqual([]);
  });
});

describe("a hand-over that waits on the Vault in the session", () => {
  it("holds vault while the hand-over's update says it, and drops it with the hand-over (rule 915)", () => {
    const chat = opened();
    feed(chat, start, { type: "run_update", runId: "run-1", state: "running" });
    const asked = feed(chat, { type: "run_update", runId: "run-1", state: "waiting", handover: true, vault: true });
    expect(asked.events).toEqual([{ kind: "run_update", run: expect.objectContaining({ handover: true, vault: true }) }]);
    // The same hand-over, its request gone: still a hand-over, no longer one the Vault answers.
    feed(chat, { type: "run_update", runId: "run-1", state: "waiting", handover: true });
    expect(chat.runs.get("run-1")?.handover).toBe(true);
    expect(chat.runs.get("run-1")?.vault).toBeUndefined();
  });
});

describe("whether a device can answer a Vault step, in the session (capability vault_holder)", () => {
  // a connection that said `vault_holder` in its hello is sent `holder`; the plain `feed` writes frames for a bare minor, which lowers it away
  const told = (chat: ChatSession, ...frames: ServerFrame[]): Step => {
    const steps = frames.map((frame) => chat.received(encodeServerFrame(frame, { minor: SESSION_MINOR, caps: new Set(["vault_holder"]) })));
    return { frames: steps.flatMap((step) => step.frames), events: steps.flatMap((step) => step.events), shouldReconnect: false };
  };
  it("holds holder as the last update said, follows a device coming and going, and drops it with the request", () => {
    const chat = opened();
    told(chat, start, { type: "run_update", runId: "run-1", state: "running" });
    told(chat, { type: "run_update", runId: "run-1", state: "waiting", handover: true, vault: true, holder: false });
    expect(chat.runs.get("run-1")?.holder).toBe(false);
    const came = told(chat, { type: "run_update", runId: "run-1", state: "waiting", handover: true, vault: true, holder: true });
    expect(came.events).toEqual([{ kind: "run_update", run: expect.objectContaining({ vault: true, holder: true }) }]);
    const went = told(chat, { type: "run_update", runId: "run-1", state: "waiting", handover: true, vault: true, holder: false });
    expect(went.events).toHaveLength(1);
    expect(chat.runs.get("run-1")?.holder).toBe(false);
    // the request is gone: the hand-over stands, and says nothing of a device
    told(chat, { type: "run_update", runId: "run-1", state: "waiting", handover: true });
    expect(chat.runs.get("run-1")?.holder).toBeUndefined();
  });
});

describe("a browser opened for the person in the session", () => {
  it("holds open while its updates say it, and hears why it ended", () => {
    const chat = opened();
    feed(chat, start, { type: "run_update", runId: "run-1", state: "running", open: true });
    expect(chat.runs.get("run-1")).toMatchObject({ state: "running", open: true });
    feed(chat, { type: "run_update", runId: "run-1", state: "waiting", handover: true, site: "example.com", open: true });
    expect(chat.runs.get("run-1")).toMatchObject({ handover: true, site: "example.com", open: true });
    // The same update but for open is news: a note made it a task of its own.
    const made = feed(chat, { type: "run_update", runId: "run-1", state: "waiting", handover: true, site: "example.com" });
    expect(made.events).toEqual([{ kind: "run_update", run: expect.not.objectContaining({ open: true }) }]);
    const ended = feed(chat, { type: "run_end", runId: "run-1", outcome: "done", at: AT + 1, reason: "unused" });
    expect(ended.events).toEqual([{ kind: "run_end", run: expect.objectContaining({ runId: "run-1" }), outcome: "done", at: AT + 1, reason: "unused" }]);
  });
});

describe("a view of a browser task", () => {
  it("is asked for once, offered to the request it names, controlled and closed, and ends with the server's word", () => {
    const chat = opened();
    feed(chat, start);
    expect(chat.takesViews).toBe(true);
    expect(sent(chat.openView("req-1", "run-1"))).toEqual([{ type: "view_open", requestId: "req-1", runId: "run-1" }]);
    // An offer for a request it never made, or one already answered, is dropped.
    expect(feed(chat, offer("req-9", "view-9")).events).toEqual([]);
    const offered = feed(chat, offer("req-1"));
    expect(offered.events).toEqual([
      {
        kind: "view",
        requestId: "req-1",
        outcome: "offered",
        offer: { view: "view-1", runId: "run-1", session: "s".repeat(43), expires: AT + 60_000, ice: [RELAY], iceExpires: AT + 7_200_000 },
      },
    ]);
    expect(feed(chat, offer("req-1")).events).toEqual([]);
    expect(sent(chat.controlView("view-1", true))).toEqual([{ type: "view_control", view: "view-1", take: true }]);
    expect(sent(chat.controlView("view-1", false))).toEqual([{ type: "view_control", view: "view-1", take: false }]);
    expect(sent(chat.closeView("view-1"))).toEqual([{ type: "view_close", view: "view-1" }]);
    expect(feed(chat, { type: "view_end", view: "view-1", reason: "closed" }).events).toEqual([{ kind: "view_end", view: "view-1", reason: "closed" }]);
    // Ended, it is no view of this connection's: nothing goes, and it is told as ended.
    const after = chat.controlView("view-1", true);
    expect(sent(after)).toEqual([]);
    expect(after.events).toEqual([{ kind: "view_end", view: "view-1", reason: "ended" }]);
    expect(feed(chat, { type: "view_end", view: "view-1", reason: "ended" }).events).toEqual([]);
  });

  it("tells a refusal to the request it answers", () => {
    const chat = opened();
    chat.openView("req-1", "run-9");
    expect(feed(chat, { type: "view_refused", requestId: "req-1", code: "not_found" }).events).toEqual([
      { kind: "view", requestId: "req-1", outcome: "refused", code: "not_found" },
    ]);
    expect(feed(chat, { type: "view_refused", requestId: "req-1", code: "unavailable" }).events).toEqual([]);
  });

  it("goes with its connection: a request waiting is offline, and every view it holds ends lost, never sent again", () => {
    const chat = opened();
    chat.openView("req-1", "run-1");
    feed(chat, offer("req-1"));
    chat.openView("req-2", "run-1");
    expect(chat.disconnected().events).toEqual(
      expect.arrayContaining([
        { kind: "view", requestId: "req-2", outcome: "offline" },
        { kind: "view_end", view: "view-1", reason: "lost" },
      ]),
    );
    expect(chat.openView("req-3", "run-1").events).toEqual([{ kind: "view", requestId: "req-3", outcome: "offline" }]);
    const again = opened(SESSION_MINOR, chat);
    expect(again.takesViews).toBe(true);
    expect(sent(again.closeView("view-1"))).toEqual([]);
    expect(feed(again, offer("req-2", "view-2")).events).toEqual([]);
  });

  it("is never asked for on an older Sylo's connection or a companion's below 1.70, and a malformed request sends nothing", () => {
    const older = opened(BROWSER_VIEW_MINOR - 1);
    expect(older.takesViews).toBe(false);
    const refused = older.openView("req-1", "run-1");
    expect(sent(refused)).toEqual([]);
    expect(refused.events).toEqual([{ kind: "view", requestId: "req-1", outcome: "unsupported" }]);
    expect(opened(BROWSER_VIEW_MINOR).takesViews).toBe(true);

    // A companion's connection, proven and open, watches from minor 70 (rule 345), and below it never does.
    const proven = (minor: number): ChatSession => {
      const companion = session(true);
      const key = "A".repeat(40);
      const challenge = "c".repeat(43);
      companion.connected();
      feed(companion, { type: "welcome", minor, serverMinor: minor, activationKey: key, challenge });
      companion.prove(challenge, { grant: "g".repeat(200), proof: "p".repeat(100) });
      feed(companion, { type: "welcome", minor, latestSeq: 0, serverMinor: minor, activationKey: key }, { type: "pong" });
      expect(companion.isOpen).toBe(true);
      return companion;
    };
    const before = proven(COMPANION_VIEW_MINOR - 1);
    expect(before.takesViews).toBe(false);
    expect(before.openView("req-1", "run-1").events).toEqual([{ kind: "view", requestId: "req-1", outcome: "unsupported" }]);
    const companion = proven(COMPANION_VIEW_MINOR);
    expect(companion.takesViews).toBe(true);
    expect(sent(companion.openView("req-1", "run-1"))).toEqual([{ type: "view_open", requestId: "req-1", runId: "run-1" }]);

    const chat = opened();
    for (const step of [chat.openView("not an id!", "run-1"), chat.openView("req-1", "not a run!"), chat.closeView("not a view!")]) {
      expect(sent(step)).toEqual([]);
      expect(step.events).toEqual([{ kind: "not_sent", problem: "malformed" }]);
    }
  });
});
