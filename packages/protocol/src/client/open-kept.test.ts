// What a client keeps of what is open (the session's `keepableOpen` and `restoreOpen`): the runs and the request cards on them, so a launch with no
// connection draws the cards the person was looking at, and the first sync settles them as it settles anything a client held before it (rule 39).
import { describe, expect, it } from "vitest";
import { decodeClientFrame, encodeServerFrame } from "./codec.ts";
import { CODEC_MINOR, type ServerFrame } from "./frames.ts";
import { ChatSession, SESSION_MINOR, type Step } from "./session.ts";

const AT = Date.UTC(2026, 9, 31, 20, 0, 0);

function session(now = () => AT): ChatSession {
  let next = 0;
  return new ChatSession({
    afterSeq: 0,
    now,
    newId: () => {
      next += 1;
      return `msg-${next}`;
    },
  });
}

function feed(chat: ChatSession, ...frames: ServerFrame[]): Step {
  const steps = frames.map((frame) => chat.received(encodeServerFrame(frame, CODEC_MINOR)));
  return { frames: steps.flatMap((step) => step.frames), events: steps.flatMap((step) => step.events), shouldReconnect: false };
}

function welcome(chat: ChatSession, ...synced: ServerFrame[]): void {
  chat.connected();
  feed(chat, { type: "welcome", minor: SESSION_MINOR, latestSeq: 0, serverMinor: SESSION_MINOR }, { type: "presence", state: "idle", since: AT }, ...synced, {
    type: "pong",
  });
}

const start: ServerFrame = { type: "run_start", runId: "run-7", title: "Sign in to the shop", at: AT - 60_000, thread: "side-1", kind: "browser" };
const waiting: ServerFrame = { type: "run_update", runId: "run-7", state: "waiting", handover: true, vault: true, site: "login.example.com" };
const signin: ServerFrame = {
  type: "signin",
  requestId: "req-1",
  state: "open",
  runId: "run-7",
  fill: "AAECAwQFBgcICQoLDA0ODw",
  key: "A".repeat(136),
  origin: "https://login.example.com",
  top: "https://www.example.com",
  field: "password",
  username: true,
  expires: AT + 540_000,
};
const choice: ServerFrame = { type: "card", cardId: "c-1", kind: "choice", state: "open", title: "Pick", options: [{ id: "a", label: "A" }], multiple: false };
const approval: ServerFrame = { type: "card", cardId: "card-1", kind: "approval", state: "open", action: "oWF2AQ", expires: AT + 300_000 };
const routine: ServerFrame = {
  type: "card",
  cardId: "card-7",
  kind: "routine",
  state: "open",
  schedule: { tz: "Europe/Lisbon", at: [420], days: [1, 2, 3, 4, 5] },
  scopes: ["connectors", "core"],
  expires: AT + 600_000,
};
const confirm: ServerFrame = {
  type: "confirm_card",
  cardId: "card-2",
  state: "open",
  what: "command",
  command: "note add",
  flags: { text: "Dentist on Friday" },
  expires: AT + 180_000,
};
const pay: ServerFrame = {
  type: "pay",
  requestId: "pay-1",
  state: "open",
  runId: "run-7",
  top: "https://shop.example.com",
  merchant: "shop.example.com",
  amount: 4599,
  currency: "USD",
  recogniser: "pay-example",
  host: "api.pay.example",
  expires: AT + 600_000,
};

/** A device that heard a browser task wait on a sign-in, with every kind of request card open, then kept what was open, through JSON as the cache does. */
function keptOpen(): unknown[] {
  const chat = session();
  welcome(chat, start, waiting, signin, choice, approval, routine, confirm, pay);
  return JSON.parse(JSON.stringify(chat.keepableOpen)) as unknown[];
}

describe("what is open, kept across a restart of the app", () => {
  it("keeps each open run as its start and latest update, and each open request card as the frame it came in", () => {
    const kept = keptOpen();
    // in the order they were heard, oldest first: what a client that must keep fewer lets go first
    expect(kept).toEqual([start, waiting, signin, choice, approval, routine, confirm, pay]);
  });

  it("draws it all on a launch with no connection: the task waiting in its side chat, and every card on it, as last heard", () => {
    const chat = session();
    const step = chat.restoreOpen(keptOpen());
    expect(step.frames).toEqual([]);
    expect(chat.runs.get("run-7")).toMatchObject({ kind: "browser", thread: "side-1", state: "waiting", handover: true, site: "login.example.com" });
    expect(chat.signins.get("req-1")).toEqual(signin);
    expect([...chat.cards.keys()]).toEqual(["c-1"]);
    expect([...chat.approvals.keys()]).toEqual(["card-1"]);
    expect([...chat.routineCards.keys()]).toEqual(["card-7"]);
    expect([...chat.confirmCards.keys()]).toEqual(["card-2"]);
    expect([...chat.pays.keys()]).toEqual(["pay-1"]);
    expect(step.events.map((event) => event.kind)).toEqual(["run_start", "run_update", "signin", "card", "approval", "routine_card", "confirm_card", "pay"]);
  });

  it("keeps an answer given offline after the restart, and sends it once the first sync names the request open again", () => {
    const first = session();
    welcome(first, start, waiting, signin);
    first.disconnected();
    first.declineSignin("req-1");
    const kept = JSON.parse(JSON.stringify(first.keepableOpen)) as unknown[];
    const replies = first.signinReplies;
    const chat = session();
    chat.restoreOpen(kept);
    // a card drawn from what was open learns of the word kept apart for it, as one given offline
    expect(chat.restoreSigninReplies(replies).events).toEqual([{ kind: "signin_sent", requestId: "req-1", outcome: "queued" }]);
    expect(chat.signins.get("req-1")).toEqual(signin);
    expect(chat.signinReplyOf("req-1")).toBe("decline");
    chat.connected();
    const synced = feed(
      chat,
      { type: "welcome", minor: SESSION_MINOR, latestSeq: 0, serverMinor: SESSION_MINOR },
      { type: "presence", state: "idle", since: AT },
      start,
      waiting,
      signin,
      { type: "pong" },
    );
    expect(chat.runs.has("run-7")).toBe(true);
    expect(synced.frames.map((wire) => decodeClientFrame(wire)).flatMap((decoded) => (decoded.ok ? [decoded.frame.type] : []))).toContain("signin_decline");
  });

  describe("the one answer given with no tap, a Vault request's `unable`, is held like the rest", () => {
    const ask: ServerFrame = {
      type: "vault_request",
      requestId: "vault-request-01",
      state: "open",
      ask: { what: "autonomy", level: "proactive" },
      expires: AT + 300_000,
    };
    const types = (step: Step) => step.frames.map((wire) => decodeClientFrame(wire)).flatMap((decoded) => (decoded.ok ? [decoded.frame.type] : []));
    const restored = () => {
      const first = session();
      welcome(first, ask);
      const chat = session();
      chat.restoreOpen(JSON.parse(JSON.stringify(first.keepableOpen)) as unknown[]);
      return chat;
    };

    it("is not sent on a launch with no connection, and not named until a connection names the request", () => {
      const chat = restored();
      expect(chat.vaultRequests.has("vault-request-01")).toBe(true);
      expect(chat.isNamed("vault", "vault-request-01")).toBe(false);
      expect(types(chat.answerVaultRequest("vault-request-01", "unable"))).toEqual([]);
    });

    it("is sent after the sync, only if the sync still names the request", () => {
      const named = restored();
      named.answerVaultRequest("vault-request-01", "unable");
      named.connected();
      const during = feed(
        named,
        { type: "welcome", minor: SESSION_MINOR, latestSeq: 0, serverMinor: SESSION_MINOR },
        { type: "presence", state: "idle", since: AT },
        ask,
      );
      expect(types(during)).not.toContain("vault_answer");
      expect(types(feed(named, { type: "pong" }))).toContain("vault_answer");

      const gone = restored();
      gone.answerVaultRequest("vault-request-01", "unable");
      gone.connected();
      const after = feed(
        gone,
        { type: "welcome", minor: SESSION_MINOR, latestSeq: 0, serverMinor: SESSION_MINOR },
        { type: "presence", state: "idle", since: AT },
        { type: "pong" },
      );
      expect(types(after)).not.toContain("vault_answer");
      expect(gone.vaultRequests.size).toBe(0);
    });
  });

  it("keeps the computers the tasks run on, drawn offline without ending a sync's hold", () => {
    const first = session();
    const hosts: ServerFrame = { type: "hosts", hosts: [{ hostId: "host-1", platform: "chrome", state: "ready", since: AT, linkedAt: AT - 86_400_000 }] };
    welcome(first, hosts, start);
    expect(first.hosts).toHaveLength(1);
    const kept = JSON.parse(JSON.stringify(first.keepableOpen)) as unknown[];
    expect(kept[0]).toEqual(hosts);
    const chat = session();
    chat.restoreOpen(kept);
    expect(chat.hosts).toEqual(first.hosts);
  });

  it("ends what the first sync does not name, as anything held before a connection: the run, the sign-in and each card", () => {
    const chat = session();
    chat.restoreOpen(keptOpen());
    welcome(chat);
    expect(chat.runs.size).toBe(0);
    expect(chat.signins.size).toBe(0);
    expect(chat.cards.size).toBe(0);
    expect(chat.approvals.size).toBe(0);
    expect(chat.routineCards.size).toBe(0);
    expect(chat.confirmCards.size).toBe(0);
    expect(chat.pays.size).toBe(0);
  });

  it("draws no request whose time is up, takes nothing once a connection is open, and takes no other kind of frame", () => {
    const late = session(() => AT + 200_000);
    late.restoreOpen(keptOpen());
    // the confirm card lapsed at 180 s; the others still have time
    expect(late.confirmCards.size).toBe(0);
    expect(late.signins.size).toBe(1);
    const open = session();
    welcome(open);
    open.restoreOpen(keptOpen());
    expect(open.runs.size).toBe(0);
    const other = session();
    other.restoreOpen([{ type: "message", seq: 1, at: AT, from: "sylo", text: "hi", messageId: "m-1" }, { type: "welcome" }, null, "x", start]);
    expect(other.runs.size).toBe(1);
  });
});

describe("what is drawn from the kept open items is not yet named by a connection", () => {
  it("says an item is named only once a connection of this launch has told it: the sync, or a live frame", () => {
    const chat = session();
    chat.restoreOpen(keptOpen());
    expect(chat.isNamed("routine", "card-7")).toBe(false);
    expect(chat.isNamed("signin", "req-1")).toBe(false);
    expect(chat.isNamed("run", "run-7")).toBe(false);
    // the sync names the routine card and the run again, and not the sign-in, which ended while the app was away
    chat.connected();
    feed(chat, { type: "welcome", minor: SESSION_MINOR, latestSeq: 0, serverMinor: SESSION_MINOR });
    expect(chat.isNamed("routine", "card-7")).toBe(false);
    feed(chat, start, routine, { type: "pong" });
    expect(chat.isNamed("routine", "card-7")).toBe(true);
    expect(chat.isNamed("run", "run-7")).toBe(true);
    expect(chat.isNamed("signin", "req-1")).toBe(false);
    expect(chat.signins.has("req-1")).toBe(false);
  });

  it("names a card at once when a connection sends it live", () => {
    const chat = session();
    welcome(chat);
    feed(chat, routine);
    expect(chat.isNamed("routine", "card-7")).toBe(true);
  });
});

describe("the session's own guards on what a previous launch kept", () => {
  it("takes nothing once a connection has opened, even after it dropped: a connection's word is newer than anything kept", () => {
    const chat = session();
    welcome(chat);
    chat.disconnected();
    chat.restoreOpen(keptOpen());
    expect(chat.runs.size).toBe(0);
    expect(chat.signins.size).toBe(0);
  });

  it("draws a run and a choice card (which have no time of their own) only while the keeping is recent, and a request on its own time as before", () => {
    const day = 24 * 60 * 60 * 1000;
    const fresh = session(() => AT + 60_000);
    fresh.restoreOpen(keptOpen(), AT);
    expect(fresh.runs.size).toBe(1);
    expect(fresh.cards.size).toBe(1);
    const old = session(() => AT + day + 1);
    old.restoreOpen(keptOpen(), AT);
    expect(old.runs.size).toBe(0);
    expect(old.cards.size).toBe(0);
    // an approval that has not lapsed is drawn whatever the age of the keeping: its own time says
    const longLived: ServerFrame = { ...approval, expires: AT + 2 * day } as ServerFrame;
    const later = session(() => AT + day + 1);
    later.restoreOpen([longLived], AT);
    expect(later.approvals.size).toBe(1);
  });

  it("lets go of the frames kept of a run with the run", () => {
    const chat = session();
    welcome(chat, start, waiting);
    expect(chat.keepableOpen).toEqual([start, waiting]);
    feed(chat, { type: "run_end", runId: "run-7", outcome: "done", at: AT });
    expect(chat.keepableOpen).toEqual([]);
  });
});
