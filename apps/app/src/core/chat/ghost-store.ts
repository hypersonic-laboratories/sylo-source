/**
 * The ghost chat's store (client protocol rules 1127 to 1134): the one place a ghost's words live in the app, in this process's memory and nowhere else. It has no
 * persistence adapter (no storage, no secure store, no file), no export mapping, no search or sync mapping and no tie to the chat's own transcript, the side-chat list
 * or the thread record: a ghost is not a thread, it is a transcript the app holds and re-sends (rule 1129) when your Sylo's object no longer holds it. Quitting
 * the app, switching to another chat or signing out ends it; moving between tabs does not. The connection is reached through a port the live chat fills (`bindGhostPort`), so this module imports nothing
 * that keeps (`ghost-store.test.ts` reads its imports).
 */
import type { GhostLine } from "@sylo/protocol/client/ghost";
import { GHOST_CONTEXT_CHARS, GHOST_CONTEXT_MESSAGES, GHOST_WORDS_MAX } from "@sylo/protocol/client/ghost";
import { create } from "zustand";

import { randomBytes } from "../platform/random.ts";

import type { GhostEvent } from "./store.ts";

/** What the ghost needs of the connection: whether it can speak, and the three frames. Set by the live chat; none while there is no chat. */
export interface GhostPort {
  readonly takes: () => boolean;
  readonly send: (ghost: string, id: string, text: string, before: number, memory: boolean, uncensored: boolean, context?: readonly GhostLine[]) => boolean;
  readonly sync: (ghost: string, id: string) => boolean;
  readonly close: (ghost: string) => void;
  /** Hears the connection's ghost events and whether it can speak changing; returns the stop. */
  readonly listen: (onEvent: (event: GhostEvent) => void, onLink: () => void) => () => void;
}

export type GhostSay = "sending" | "streaming" | "done" | "failed" | "gone";
export interface GhostMessage {
  readonly id: string;
  readonly from: "person" | "sylo";
  readonly text: string;
  readonly say: GhostSay;
}

interface GhostState {
  /** The temporary state of the chat on screen, kept while the person is on other tabs; null when none. */
  readonly id: string | null;
  readonly messages: readonly GhostMessage[];
  /** The first message was said: until then the ghost is only open for choosing Personalized or Unpersonalized. */
  readonly started: boolean;
  /** Personalized (true, the default) or Unpersonalized, chosen on the explainer and fixed once the ghost has started; it is the wire's `memory`. */
  readonly memory: boolean;
  readonly setMemory: (on: boolean) => void;
  /** The person turned Uncensored on for this ghost (the header's toggle): its replies come from that model. Chosen before the first message, fixed once the ghost has started; it is the wire's `uncensored`. */
  readonly uncensored: boolean;
  readonly setUncensored: (on: boolean) => void;
  /** A new ghost is open for choosing: no message yet, so it may still be left for a kept chat. */
  readonly begin: () => void;
  readonly say: (text: string) => boolean;
  /** Sends the last person's message again (after `failed` or `gone`), with the transcript. */
  readonly again: () => void;
  readonly close: () => void;
}

let port: GhostPort | null = null;
let stop: (() => void) | null = null;
let counter = 0;

// biome-ignore lint/security/noSecrets: the alphabet an id is drawn from, not a secret
const alphabet = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
/** An id of 8 to 40 characters the wire takes (rule 1127); from the platform's random source, never from the words. */
function newId(prefix: string): string {
  const bytes = randomBytes(12);
  counter += 1;
  return `${prefix}-${Array.from(bytes, (byte) => alphabet[byte % alphabet.length]).join("")}${counter.toString(36)}`;
}

/** The newest messages that fit one re-sent transcript (rule 1129): visible words only, newest last, none cut. */
export function contextOf(messages: readonly Pick<GhostMessage, "from" | "text" | "say">[]): GhostLine[] {
  const lines = messages.filter((message) => message.say === "done" && message.text !== "").map((message) => ({ from: message.from, text: message.text }));
  const kept: GhostLine[] = [];
  let chars = 0;
  for (const line of lines.reverse()) {
    const size = [...line.text].length;
    if (kept.length >= GHOST_CONTEXT_MESSAGES || chars + size > GHOST_CONTEXT_CHARS || size > GHOST_WORDS_MAX) {
      break;
    }
    kept.push(line);
    chars += size;
  }
  return kept.reverse();
}

const replyId = (id: string): string => `${id}~`;
/** The person's messages that were sent again with the transcript once: a second loss ends them as gone. */
const retried = new Set<string>();

function patch(id: string, change: (message: GhostMessage) => GhostMessage): void {
  useGhost.setState((state) => ({ messages: state.messages.map((message) => (message.id === id ? change(message) : message)) }));
}

function lastPerson(): GhostMessage | undefined {
  return [...useGhost.getState().messages].reverse().find((message) => message.from === "person");
}

/** Sends the person's message `id`: its words, and how many messages stand ahead of it; `context` on the second try. */
function transmit(id: string, withContext: boolean): void {
  const { id: ghost, messages } = useGhost.getState();
  const at = messages.findIndex((message) => message.id === id);
  const mine = messages[at];
  if (ghost === null || mine === undefined || port === null) {
    return;
  }
  const ahead = contextOf(messages.slice(0, at));
  // The words are held to what one frame carries before they leave: a message that is too long is not sent half.
  if (
    [...mine.text].length > GHOST_WORDS_MAX ||
    !port.send(ghost, id, mine.text, ahead.length, useGhost.getState().memory, useGhost.getState().uncensored, withContext ? ahead : undefined)
  ) {
    patch(id, (message) => ({ ...message, say: "failed" }));
  }
}

function replySay(reply: { readonly code?: string; readonly final: boolean }): GhostSay {
  if (reply.code !== undefined) {
    return "failed";
  }
  return reply.final ? "done" : "streaming";
}

/** Only a refusal of the ghost's own frames fails the waiting send: another frame's refusal says nothing of it. */
function refused(code: string): void {
  const waiting = lastPerson();
  if ((code === "device_required" || code === "invalid_frame") && waiting?.say === "sending") {
    patch(waiting.id, (message) => ({ ...message, say: "failed" }));
  }
}

function hear(event: GhostEvent): void {
  const { id: ghost, messages } = useGhost.getState();
  if (ghost === null) {
    return;
  }
  if (event.kind === "refused") {
    refused(event.code);
    return;
  }
  if (event.kind === "lost") {
    if (event.lost.ghost !== ghost) {
      return;
    }
    // A reply already drawn whole stands; otherwise the message goes again with the transcript this app holds, once (a second loss ends it).
    if (messages.find((message) => message.id === replyId(event.lost.id))?.say === "done") {
      return;
    }
    const mine = messages.find((message) => message.id === event.lost.id);
    if (mine?.say === "sending" && !retried.has(event.lost.id)) {
      retried.add(event.lost.id);
      transmit(event.lost.id, true);
    } else {
      patch(event.lost.id, (message) => ({ ...message, say: "gone" }));
    }
    return;
  }
  const { reply } = event;
  if (reply.ghost !== ghost) {
    return;
  }
  const rid = replyId(reply.id);
  const say = replySay(reply);
  useGhost.setState((state) => {
    const next: GhostMessage = { id: rid, from: "sylo", text: reply.text, say };
    const held = state.messages.some((message) => message.id === rid);
    const all = held ? state.messages.map((message) => (message.id === rid ? next : message)) : [...state.messages, next];
    // The person's message is delivered once its reply has begun, and failed when the reply could not be made.
    return {
      messages: all.map((message) =>
        message.id === reply.id ? { ...message, say: reply.code !== undefined ? ("failed" as const) : ("done" as const) } : message,
      ),
    };
  });
}

/** The connection came back: a message still waiting for its reply asks for it (rule 1130). */
function relinked(): void {
  const { id: ghost, messages } = useGhost.getState();
  const waiting = lastPerson();
  if (ghost !== null && waiting?.say === "sending" && port?.takes() === true && !messages.some((message) => message.id === replyId(waiting.id))) {
    port.sync(ghost, waiting.id);
  }
}

export const useGhost = create<GhostState>()((set, get) => ({
  id: null,
  messages: [],
  started: false,
  memory: true,
  setMemory: (on) => set((state) => (state.started ? state : { memory: on })),
  uncensored: false,
  setUncensored: (on) => set((state) => (state.started ? state : { uncensored: on })),
  begin: () => {
    // the connection is listened to only while a ghost exists, so a chat that never opens one is asked nothing of it
    stop ??= port?.listen(hear, relinked) ?? null;
    set({ id: newId("ghost"), messages: [], started: false, memory: true, uncensored: false });
  },
  say: (text) => {
    const words = text.trim();
    if (words === "" || get().id === null || port === null) {
      return false;
    }
    const id = newId("msg");
    // the first message starts the chat and fixes Personalized or not
    set((state) => ({ started: true, messages: [...state.messages, { id, from: "person", text: words, say: "sending" }] }));
    transmit(id, false);
    return true;
  },
  again: () => {
    const mine = lastPerson();
    if (mine === undefined) {
      return;
    }
    set((state) => ({
      messages: state.messages
        .filter((message) => message.id !== replyId(mine.id))
        .map((message) => (message.id === mine.id ? { ...message, say: "sending" as const } : message)),
    }));
    retried.delete(mine.id);
    transmit(mine.id, true);
  },
  close: () => {
    const ghost = get().id;
    if (ghost !== null) {
      port?.close(ghost);
    }
    retried.clear();
    set({ id: null, messages: [], started: false, memory: true, uncensored: false });
  },
}));

/** The live chat's connection, or none (sign-out): a ghost does not outlive the chat it was spoken through. */
export function bindGhostPort(next: GhostPort | null): void {
  stop?.();
  stop = null;
  port = next;
  if (next === null) {
    retried.clear();
    useGhost.setState({ id: null, messages: [], started: false, memory: true, uncensored: false });
    return;
  }
  // a ghost already open hears the new connection too
  if (useGhost.getState().id !== null) {
    stop = next.listen(hear, relinked);
  }
}
