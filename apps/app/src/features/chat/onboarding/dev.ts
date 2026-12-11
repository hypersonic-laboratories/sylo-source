/**
 * DEV ONLY. A pretend session for the guided start in the conversation (`/chat?onboarding=<state>`, the sample-data build only): src/core's real
 * chat store over a socket that never touches the network, linked exactly as a session links it, so every frame, card, tap and beat goes
 * through the code a signed-in person's does. The pretend Sylo plays the server's part of client protocol rules 284 to 296: it sends the
 * `onboarding` marker, the opening as `message` frames committed back to back (beat 3 carrying `Connect("email")`), answers
 * `onboarding_answer` with `onboarding_result`, and says the beats that follow.
 *
 * The words are the specification's table (rule 287), kept here for looking at the screens only: the real ones come from the edge, and
 * nothing in the app reads them.
 *
 *   opening     a new person: the marker and the three opening beats arrive live, a beat apart. Not now and Connect work
 *   asked       the opening is history (a sync): the Connect card with its taps
 *   skipped     email skipped, the Import card with its taps (history)
 *   connected   email connected (the sample account stands in), the Import card with its taps (history)
 *   imported    both done: the Connect card connected, the Import card imported
 *   importing   a paste sent as a source after the Import card, beat 8, and the marker at imported: the card says the import is going
 *   import-ended    the same, and your Sylo's end message of the import: the card says done
 *   finished    both skipped
 *   none        no marker, though a message carries both cards: the primary taps alone
 *   companion   a browser's companion: the Connect card's tap opens the connect sheet, which offers Read there
 *   companion-skipped   a companion, email skipped: the card says "Email skipped", as the marker does (rule 294)
 *   place       the place step in a phone: beat 10, the PlaceAsk card and the notifications card beneath it
 *   companion-place   a companion at the place step: the card says to tell your Sylo from the phone's app, with Not now (rule 994: no field)
 *   allow       a draft and a send refused for want of the level (rule 291's allow- cards): Gmail at Read draws their taps, Outlook unconnected its Connect card
 *   allow-done  the same cards with Gmail at Send: the outcome
 *   companion-allow   the same cards on a companion: where to turn it on, no tap
 *   refused     Not now is refused once (unavailable): the taps come back; the second goes through
 *   slow        Not now is never answered: the card stays spent
 *
 * Its frames are written with this build's own speech (every capability it says), so a member a capability adds, such as the source an import's end message
 * names, reaches the app as it does from a Sylo that speaks it.
 *
 * The pretend Sylo also keeps the person's notes (features/mepedia/noted/pretend), so what is pasted into Chat under the Import card is brought in
 * as on a signed-in build (the paste desk's strip or bubble, the import), and the marker moves to `imported` with the beat that follows.
 *
 * A real session always wins: with one, nothing here runs (and a shipped app has no sample-data switch at all, api/config.ts).
 */
import { decodeClientFrame, encodeServerFrame, OWN_SPEECH } from "@sylo/protocol/client/codec";
import { type ClientFrame, ONBOARDING_MINOR, type OnboardingFrame, type ServerFrame } from "@sylo/protocol/client/frames";

import { MOCK } from "@/api";
import type { SocketLike } from "@/core/chat/connection";
import { ChatStore } from "@/core/chat/store";
import { linkNotes } from "@/features/mepedia/noted/live-link";
import { useConnectors } from "@/features/onboarding/connect/connectors";
import { useSession } from "@/session/session";
import { greetingDue, greetingSettled, useOnboarding } from "@/state/onboarding";

import { type PretendSocket as NotesSocket, PretendSylo } from "../../mepedia/noted/pretend";
import { linkChat } from "../link";
import { fenced } from "../ui/samples";
import { linkOnboarding } from "./live";

export const ONBOARDING_DEV_STATES = [
  "opening",
  "asked",
  "skipped",
  "connected",
  "imported",
  "importing",
  "import-ended",
  "finished",
  "none",
  "companion",
  "companion-skipped",
  "place",
  "companion-place",
  "allow",
  "allow-done",
  "companion-allow",
  "refused",
  "slow",
] as const;
export type OnboardingDevState = (typeof ONBOARDING_DEV_STATES)[number];

const EMAIL_CARD = fenced('root = Stack([c])\nc = Connect("email")');
const IMPORT_CARD = fenced("root = Stack([i])\ni = Import()");
const PLACE_CARD = fenced("root = Stack([p])\np = PlaceAsk()");
const NOTIFY_CARD = fenced('root = Stack([n])\nn = PermissionAsk("notifications")');
const ALLOW_CARDS = fenced('root = Stack([d, s, o])\nd = Connect("allow-gmail-draft")\ns = Connect("allow-gmail-act")\no = Connect("allow-outlook-act")');
/** The import source of the paste the `importing` and `import-ended` states hold. */
const DEV_SOURCE = "devPasteSource00000001";

/** The specification's beats (rule 287), for looking at the screens: the edge's own words are the real ones. */
function beats(): Record<1 | 2 | 3 | 4 | 5 | 6 | 7 | 8, string> {
  // as the edge does: your Sylo's own name, and the person's where the walk gave one
  const { agentName, personName } = useOnboarding.getState();
  return {
    1: `${personName ? `Nice to meet you, ${personName}` : "Nice to meet you"}. I'm ${agentName || "Sylo"}, and I'm here to take care of everything.`,
    2: "The easiest way to start is to connect your email. I'll tell you about the mails that matter, like a bill that's due or a flight that changed, and keep the rest quiet.",
    3: `Don't worry, I never send anything unless you ask me to.\n${EMAIL_CARD}`,
    4: "You're connected, thank you! Your inbox stays quiet unless something needs you, like a reply, a bill or a trip. You can change what I tell you about in Your Sylo, under Routines.",
    5: "No problem, you can connect it anytime. Just ask me.",
    6: `It also helps if I know a bit about you. If you already use other AI apps, you can bring over what they remember about you.\n${IMPORT_CARD}`,
    7: "No worries, you can do it later from Mepedia. What's first on your plate?",
    8: "Great, I'm adding these to your Mepedia now. What's first on your plate?",
  };
}

const marker = (email: OnboardingFrame["email"], imported: OnboardingFrame["import"]): OnboardingFrame => ({ type: "onboarding", email, import: imported });

/**
 * What the pretend Sylo holds between connections, as the real one's history does: a connection that comes after the first (the app
 * reconnects after a drop or a restart of the store) is told it all again as a sync, and never has the story begin again.
 */
export class Story {
  seq = 0;
  email: OnboardingFrame["email"] = "open";
  import: OnboardingFrame["import"] = "open";
  /** Every message said, in order (a side chat's erased with it). */
  told: ServerFrame[] = [];
  /** What the person keeps of each side chat: its name, pin and archive. */
  readonly threads = new Map<string, { title?: string; pinned: boolean; archived: boolean }>();
  /** A connection has been opened already. */
  opened = false;
  /** The opening's three messages have been said. */
  played = false;
}

/** The pretend Sylo's end of the socket. */
export class PretendSocket implements SocketLike {
  readyState = 0;
  protocol = "";
  onopen: SocketLike["onopen"] = null;
  onmessage: SocketLike["onmessage"] = null;
  onclose: SocketLike["onclose"] = null;
  onerror: SocketLike["onerror"] = null;
  /** What the app sent, for a dev look at the frames (never logged). */
  readonly sent: ClientFrame[] = [];
  #refusedOnce = false;
  readonly #state: OnboardingDevState;
  readonly #story: Story;
  readonly #timers: ReturnType<typeof setTimeout>[] = [];
  /** The person's notes: the pretend Sylo that answers the notes frames (a paste under the Import card), and this connection's end of it. */
  readonly #notes: PretendSylo | undefined;
  #notesSocket: NotesSocket | undefined;
  /** The imports sent, by op: the one answered done is the import the guided start waits for. */
  readonly #imports = new Set<string>();

  constructor(state: OnboardingDevState, story: Story = new Story(), notes?: PretendSylo) {
    this.#state = state;
    this.#story = story;
    this.#notes = notes;
  }

  send(data: string): void {
    const decoded = decodeClientFrame(data);
    if (!decoded.ok) return;
    const frame = decoded.frame;
    this.sent.push(frame);
    // a Sylo that never answered the app's ping would be taken for a dead connection after a minute, and the story told again
    if (frame.type === "ping") {
      this.say({ type: "pong" });
      return;
    }
    if (frame.type === "send") {
      const seq = ++this.#story.seq;
      const at = Date.now();
      // a side chat's words stay in its own thread (the one conversation's thread, rules 53 to 56): never the main chat's
      this.say(
        { type: "ack", clientMessageId: frame.clientMessageId, seq, at },
        {
          type: "message",
          seq,
          at,
          from: "person",
          text: frame.text,
          clientMessageId: frame.clientMessageId,
          ...(frame.thread === undefined ? null : { thread: frame.thread }),
        },
      );
      return;
    }
    // a side chat's name, pin and archive are kept as the real Sylo keeps them (rules 89 to 93), and shown back to every connection
    if (frame.type === "thread_set") {
      const held = this.#story.threads.get(frame.thread) ?? { pinned: false, archived: false };
      const next = {
        ...(frame.title === undefined ? (held.title === undefined ? null : { title: held.title }) : { title: frame.title }),
        pinned: frame.pinned ?? held.pinned,
        archived: frame.archived ?? held.archived,
      };
      this.#story.threads.set(frame.thread, next);
      this.say({ type: "thread", thread: frame.thread, at: Date.now(), ...next });
      return;
    }
    // a side chat erased: what was said in it goes, and the connection is told as the real Sylo does (rules 61 to 65)
    if (frame.type === "erase_thread") {
      this.#story.threads.delete(frame.thread);
      this.#story.told = this.#story.told.filter((said) => !(said.type === "message" && said.thread === frame.thread));
      this.say({ type: "thread_erased", seq: ++this.#story.seq, at: Date.now(), thread: frame.thread });
      return;
    }
    // the pretend Sylo's story has no place step
    if (frame.type === "onboarding_answer" && frame.step !== "place") this.#answer(frame.opId, frame.step);
    // the notes' own frames, and the hello their sync answers, go to the pretend Sylo that keeps them
    if (frame.type === "hello" || frame.type === "keeping_set" || frame.type.startsWith("note")) {
      if (frame.type === "notes_import") this.#imports.add(frame.opId);
      this.#notesSocket?.send(data);
    }
  }

  /** What the notes' pretend Sylo says: its welcome and presence are this one's already said, the rest goes on; an import done moves the story. */
  #fromNotes(data: string): void {
    const frame = JSON.parse(data) as { type?: string; opId?: string; outcome?: string };
    if (frame.type === "welcome" || frame.type === "presence" || frame.type === "pong") return;
    this.onmessage?.({ data });
    if (frame.type === "note_result" && frame.outcome === "done" && frame.opId !== undefined && this.#imports.delete(frame.opId)) this.#imported();
  }

  /** An import came in while the Import card was open (rule 302, on a connection that doesn't take it as a task): the marker moves, and the beat follows. */
  #imported(): void {
    if (this.#story.import !== "asked") return;
    this.#story.import = "imported";
    this.say(marker(this.#story.email, "imported"));
    this.beats(8);
  }

  #answer(opId: string, step: "email" | "import"): void {
    if (this.#state === "slow") return;
    if (this.#state === "refused" && !this.#refusedOnce) {
      this.#refusedOnce = true;
      this.later(300, () => this.say({ type: "onboarding_result", opId, outcome: "refused", code: "unavailable" }));
      return;
    }
    const open = step === "email" ? this.#story.email === "asked" : this.#story.import === "asked";
    if (!open) {
      this.later(300, () => this.say({ type: "onboarding_result", opId, outcome: "refused", code: "settled" }));
      return;
    }
    this.later(300, () => {
      if (step === "email") {
        this.#story.email = "skipped";
        this.#story.import = "asked";
        this.say(marker("skipped", "asked"), { type: "onboarding_result", opId, outcome: "done" });
        this.beats(5, 6);
      } else {
        this.#story.import = "skipped";
        this.say(marker(this.#story.email, "skipped"), { type: "onboarding_result", opId, outcome: "done" });
        this.beats(7);
      }
    });
  }

  /** The sample account stood in while the email was asked: the check runs, and the import is next. */
  connected(): void {
    if (this.#story.email !== "asked") return;
    this.#story.email = "checked";
    this.#story.import = "asked";
    this.say(marker("checked", "asked"));
    this.beats(4, 6);
  }

  /** The beats `which`, committed one right after another, as the server commits them (rule 287). */
  beats(...which: (keyof ReturnType<typeof beats>)[]): void {
    const words = beats();
    this.say(...which.map((beat) => this.#message(words[beat])));
  }

  #message(text: string, ago = 0): ServerFrame {
    return { type: "message", seq: ++this.#story.seq, at: Date.now() - ago, from: "sylo", messageId: `dev-beat-${this.#story.seq}`, text };
  }

  close(): void {
    this.readyState = 3;
    for (const timer of this.#timers) clearTimeout(timer);
    this.#notesSocket?.close();
  }

  /** The connection drops, as a network's does: the app closes it and connects again. */
  drop(): void {
    this.close();
    this.onclose?.({ code: 1006 });
  }

  later(ms: number, run: () => void): void {
    this.#timers.push(setTimeout(run, ms));
  }

  say(...frames: ServerFrame[]): void {
    if (this.readyState !== 1) return;
    for (const frame of frames) {
      if (frame.type === "message") this.#story.told.push(frame);
      this.onmessage?.({ data: encodeServerFrame(frame, OWN_SPEECH) });
    }
  }

  /** The connection opens and the pretend Sylo says what it holds: the history as a sync, then (for `opening`) the beats, live. */
  open(): void {
    this.readyState = 1;
    this.protocol = "sylo";
    this.onopen?.({});
    if (this.#notes) {
      const notes = this.#notes.socket();
      notes.onmessage = (event) => this.#fromNotes(String(event.data));
      notes.open();
      this.#notesSocket = notes;
    }
    const state = this.#state;
    const story = this.#story;
    if (story.opened) {
      // a connection after the first: everything said so far as a sync, in the state it reached, and nothing begins again
      const held = story.email !== "open" || story.import !== "open" ? [marker(story.email, story.import)] : [];
      this.say({ type: "welcome", minor: 24, latestSeq: story.seq, serverMinor: 24 }, { type: "presence", state: "idle", since: Date.now() });
      const kept = [...story.threads].map(([thread, keeping]): ServerFrame => ({ type: "thread", thread, at: Date.now(), ...keeping }));
      this.replay(...story.told, ...kept, ...held, { type: "pong" });
      if (state === "opening" && !story.played) this.#playOpening();
      return;
    }
    story.opened = true;
    const history: ServerFrame[] = [];
    const told = (text: string) => history.push(this.#message(text, 120_000 - 10_000 * history.length));
    let held: OnboardingFrame | undefined;
    if (state === "none") {
      told(`Here are both cards, with no marker behind them.\n${EMAIL_CARD}`);
      told(IMPORT_CARD);
    } else if (state === "allow" || state === "allow-done" || state === "companion-allow") {
      told(`I couldn't save that draft or send it: the accounts don't allow it yet.\n${ALLOW_CARDS}`);
      this.#story.email = "checked";
      this.#story.import = "skipped";
      held = marker("checked", "skipped");
    } else if (state === "place") {
      told(
        "One more thing: where are you based? I use it for local answers, like the weather in your morning plan, places nearby and your time zone. You can also turn on notifications, so I can tell you when something needs you. Both are optional, and you can change them later in Settings.",
      );
      told(PLACE_CARD);
      told(NOTIFY_CARD);
      this.#story.email = "skipped";
      this.#story.import = "skipped";
      held = { ...marker("skipped", "skipped"), place: "asked" };
    } else if (state === "companion-place") {
      told(PLACE_CARD);
      this.#story.email = "skipped";
      this.#story.import = "skipped";
      held = { ...marker("skipped", "skipped"), place: "asked" };
    } else if (state !== "opening") {
      const words = beats();
      told(words[1]);
      told(words[2]);
      told(words[3]);
      this.#story.email = "asked";
      const pasted = state === "importing" || state === "import-ended";
      if (state === "skipped" || state === "companion-skipped" || state === "imported" || state === "finished" || state === "connected" || pasted) {
        told(state === "connected" || state === "imported" || pasted ? words[4] : words[5]);
        told(words[6]);
        this.#story.email = state === "skipped" || state === "companion-skipped" || state === "finished" ? "skipped" : "checked";
        this.#story.import = "asked";
      }
      if (state === "imported") this.#story.import = "imported";
      if (pasted) {
        // your Sylo's message about the paste, with the source it made (rule 453), then beat 8; the end message names the same source
        history.push({
          type: "message",
          seq: ++this.#story.seq,
          at: Date.now() - (120_000 - 10_000 * history.length),
          from: "person",
          clientMessageId: "dev-paste-1",
          text: "Pasted 457 lines",
          kind: "import",
          source: DEV_SOURCE,
        });
        told(words[8]);
        if (state === "import-ended")
          history.push({ ...this.#message("Done: I brought in 48 facts about you.", 120_000 - 10_000 * history.length), source: DEV_SOURCE } as ServerFrame);
        this.#story.import = "imported";
      }
      if (state === "finished") {
        told(words[7]);
        this.#story.import = "skipped";
      }
      held = marker(this.#story.email, this.#story.import);
    }
    // the welcome of a Sylo of minor 24, the history, the marker once the person has one (rule 285), and the pong that ends the sync
    this.say({ type: "welcome", minor: 24, latestSeq: this.#story.seq, serverMinor: 24 }, { type: "presence", state: "idle", since: Date.now() }, ...history);
    if (held) this.say(held);
    this.say({ type: "pong" });
    if (state === "opening") this.#playOpening();
  }

  /** Live: the marker, then the opening's three messages committed together; the app shows them a beat apart. Once, however often it connects. */
  #playOpening(): void {
    this.later(500, () => {
      if (this.#story.played) return;
      this.#story.played = true;
      this.#story.email = "asked";
      this.say(marker("open", "open"));
      this.beats(1, 2, 3);
      this.say(marker("asked", "open"));
    });
  }

  /** Frames said again to a connection that comes later: they are history, not news, so they are not told a second time. */
  replay(...frames: ServerFrame[]): void {
    if (this.readyState !== 1) return;
    for (const frame of frames) this.onmessage?.({ data: encodeServerFrame(frame, OWN_SPEECH) });
  }
}

let lastSocket: PretendSocket | null = null;
let standing = false;

/**
 * Where a sample-data walk has just ended (the egg was left, so the greeting is due) and Chat is first on screen: the opening plays, once,
 * as the real greeting is asked once. Whether it started. Nothing happens beside a real session (the real greeting is asked there).
 */
export function standInOpening(): boolean {
  if (!__DEV__ || !MOCK || !greetingDue() || useSession.getState().chat !== undefined) return false;
  greetingSettled();
  standInOnboarding("opening");
  return true;
}

/**
 * Stands the pretend session up for `state` (`?onboarding=`), once per load of the page. Nothing happens outside the sample-data build, or
 * with a real chat, or for a name that isn't a state.
 */
export function standInOnboarding(state: string | undefined): void {
  if (!__DEV__ || !MOCK || standing || useSession.getState().chat !== undefined) return;
  const which = ONBOARDING_DEV_STATES.find((each) => each === state);
  if (!which) return;
  standing = true;
  let opens = 0;
  const story = new Story();
  // the notes' pretend Sylo speaks this connection's minor, so the import is a plain one (a task is from the next minor on)
  const notes = new PretendSylo({ now: () => Date.now(), notes: [], minor: ONBOARDING_MINOR, after: 400 });
  const store = new ChatStore({
    url: "wss://stand-in.invalid/connect",
    token: () => Promise.resolve("stand-in"),
    socket: () => {
      const nth = opens++;
      const socket = new PretendSocket(which, story, notes);
      lastSocket = socket;
      // after the store has taken it: a connection opens a moment later, as a real one does
      setTimeout(() => socket.open(), nth === 0 ? 30 : 300);
      return socket;
    },
  });
  (globalThis as { __syloOnboardingDev?: () => readonly ClientFrame[] }).__syloOnboardingDev = () => lastSocket?.sent ?? [];
  // dev: `__syloOnboardingDrop()` drops the connection, to see the app connect again and be told what it holds
  (globalThis as { __syloOnboardingDrop?: () => void }).__syloOnboardingDrop = () => lastSocket?.drop();
  // the sample account stands in the connect core's place while a sheet connects it, and the pretend Sylo sees it connect, as the real one does
  if (which === "connected" || which === "imported" || which === "importing" || which === "import-ended") useConnectors.getState().seed("gmail");
  else if (which === "allow" || which === "allow-done" || which === "companion-allow") {
    useConnectors.getState().seed("gmail");
    // Gmail at Read, so the cards draw their taps; at Send for the outcome
    if (which !== "allow-done")
      useConnectors.setState((s) => ({ connections: { gmail: s.connections.gmail && { ...s.connections.gmail, levels: ["read"] } } }));
  } else useConnectors.getState().seed("none");
  useConnectors.subscribe((connectors) => {
    if (connectors.connections.gmail) lastSocket?.connected();
  });
  linkChat(store, "stand-in");
  linkOnboarding(store, { companion: which === "companion" || which === "companion-skipped" || which === "companion-place" || which === "companion-allow" });
  linkNotes(store);
  store.start();
}
