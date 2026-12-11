/**
 * Dev states for a signed-in build's paste check (`/chat?paste=<name>`, the sample-data build only): the strip over the composer, the import
 * bubble and its undo, and a false positive recovered, on a pretend session. src/core's real chat store sits on a socket that never touches
 * the network, linked as a session links it (the chat's link and the notes' link), over the notes' pretend Sylo (features/mepedia/noted/pretend),
 * so what is pasted goes through the code a signed-in person's does: the composer's send, the check, the import engine, and the frames. The
 * pretend Sylo answers the way the real one does: it keeps an import by its batch and takes it out again by it, and answers a message.
 *
 *   ask       five facts pasted: the strip asks "Add 5 to your Mepedia?" (Add to Mepedia, Send as a message, or ×)
 *   import    fourteen facts pasted: the bubble "Pasted 14 facts from another app", with Not facts? Send it as a message
 *   card      the same five facts after an Import card was shown: they are brought in without asking
 *   message   an ordinary message, and the reply: nothing about the check shows
 *   list      a shopping list pasted: it goes as the message it is
 *   other     an import another device made: the bubble from the batch alone, with no way to undo it here
 *   source-prose  a paragraph from another app after an Import card: it is imported as a list is
 *   source-<name>  fourteen facts sent whole as a source (./dev-source says what each name shows: pasting, reading, found, nothing, cut, failed, busy, off, large)
 *
 * Press the screens' own buttons to play any of them on: the paste itself is sent for you, a moment after the page loads, through the
 * composer's own send. A real session always wins: with one, nothing here runs (and a shipped app has no sample-data switch, api/config.ts).
 * `globalThis.__syloPasteDev` holds the pretend Sylo and the frames the app has sent.
 */
import { RUN_PROGRESS_MINOR } from "@sylo/protocol/client/frames";

import { MOCK } from "@/api";
import { ChatStore } from "@/core/chat/store";
import { linkNotes } from "@/features/mepedia/noted/live-link";
import { PretendSylo } from "@/features/mepedia/noted/pretend";
import { useSession } from "@/session/session";
import { setDraft } from "../draft";
import { linkChat } from "../link";
import { PretendChat } from "../noted/pretend-chat";
import { useChat } from "../store";
import { SOURCE_DEV_PROSE, SOURCE_DEV_STATES, type SourceDevState, sourceDevText, standInSource } from "./dev-source";
import { pasteDev } from "./paste-link";

const SOURCE_STATES = [...SOURCE_DEV_STATES.map((name) => `source-${name}` as const), "source-prose" as const];
export const PASTE_DEV_STATES = ["ask", "import", "card", "message", "list", "other", ...SOURCE_STATES] as const;
export type PasteDevState = (typeof PASTE_DEV_STATES)[number];

const FIVE = `- Lives in Lisbon, in the Alfama neighbourhood
- Works as a product designer at a small studio
- Is married to Mira, who is a nurse
- Has a daughter named Maya who is seven
- Prefers concise answers with the recommendation first`;

const FOURTEEN = `${FIVE}
- Takes coffee black and tea with milk
- Plays the cello on Wednesday evenings
- Is allergic to penicillin
- Usually works from home on Fridays
- Dislikes long phone calls and prefers email
- Is planning a trip to Porto in March
- Drives an old green Volvo estate
- Has a dog called Pepper
- Prefers the aisle seat on long flights`;

const SHOPPING = `- Milk
- Eggs
- Sourdough loaf
- Bananas
- Cherry tomatoes
- Chicken thighs
- Basmati rice
- Greek yoghurt
- Olive oil
- Dishwasher tablets
- Oat milk
- Cheddar`;

let standing = false;

/**
 * Stands the pretend session up for `state`, once per load of the page. Nothing happens outside the sample-data build, or with a real
 * chat, or for a name that isn't a state.
 */
export function standInPaste(state: string | undefined): void {
  if (!__DEV__ || !MOCK || standing || useSession.getState().chat !== undefined) return;
  const which = PASTE_DEV_STATES.find((each) => each === state);
  if (which === undefined) return;
  standing = true;
  const sylo = new PretendSylo({ now: () => Date.now(), notes: [], minor: RUN_PROGRESS_MINOR, after: 400 });
  const talk = new PretendChat(sylo, () => Date.now());
  talk.onSaid = (text) => reply(talk, text.startsWith("Can you") ? "Yes. I’ll book it and tell you when it’s done." : "Got it.");
  let opens = 0;
  const chat = new ChatStore({
    url: "wss://stand-in.invalid/connect",
    token: () => Promise.resolve("stand-in"),
    socket: () => {
      const nth = opens++;
      const socket = sylo.socket();
      // after the store has taken it: a connection opens a moment later, as a real one does
      setTimeout(() => socket.open(), nth === 0 ? 30 : 300);
      if (nth === 0) setTimeout(() => begin(which, sylo), 700);
      return socket;
    },
  });
  if (which === "card") pasteDev.context = { importCardShown: true };
  // a paragraph after an Import card: imported like a list is, the reading told by the pretend server
  if (which === "source-prose") pasteDev.context = { importCardShown: true };
  if (which.startsWith("source-")) standInSource(which === "source-prose" ? "found" : which.slice("source-".length));
  (globalThis as { __syloPasteDev?: unknown }).__syloPasteDev = { sylo, asked: () => sylo.asked };
  // as a session links them (session/SessionBridge.tsx), in its order
  linkChat(chat, "stand-in");
  linkNotes(chat);
  chat.start();
}

/** The person pastes (or types) `text` and presses send: the composer's own path. */
function send(text: string): void {
  setDraft(text);
  useChat.getState().send();
}

function begin(state: PasteDevState, sylo: PretendSylo): void {
  if (state === "source-prose") {
    send(SOURCE_DEV_PROSE);
    return;
  }
  if (state.startsWith("source-")) {
    send(sourceDevText(state.slice("source-".length) as SourceDevState, FOURTEEN));
    return;
  }
  switch (state) {
    case "ask":
    case "card":
      send(FIVE);
      return;
    case "import":
      send(FOURTEEN);
      return;
    case "message":
      send("Can you book the dentist for Friday morning?");
      return;
    case "list":
      send(SHOPPING);
      return;
    case "other": {
      const at = Date.now();
      sylo.say(
        { type: "run_start", runId: "import-dev-elsewhere", title: "Adding memories from ChatGPT", at, kind: "import", progress: 0 },
        { type: "run_step", runId: "import-dev-elsewhere", stepId: "kept", state: "done", label: "Brought in 48 memories", at: at + 1 },
      );
    }
  }
}

/** A turn: your Sylo thinks for a moment, then writes `words` and rests. */
function reply(talk: PretendChat, words: string): void {
  talk.thinks();
  setTimeout(() => {
    const id = talk.writes(words);
    setTimeout(() => {
      talk.lands(id, words);
      talk.rests();
    }, 300);
  }, 700);
}
