/**
 * A signed-in build's Soul: Sylo's personality, read and changed over the chat's own connection (client protocol, rules 615 to 617). Your Sylo
 * keeps it, sealed, with its profile, and reads it before every reply; this turns what the chat's session reads into what the screen draws, and
 * carries each save. It opens no connection and keeps nothing on the device (an unsaved draft is held in memory, until the session ends).
 *
 *   const soul = new LiveSoul();
 *   soul.link(chat);        // for as long as that chat is the session's
 *
 * WHAT IT WILL NOT DO
 * - Show a text as kept that your Sylo hasn't shown: a saved text is drawn at once and marked `waiting`, and goes on being sent (the session
 *   keeps it and sends it again after each sync) until the profile shows it.
 * - Take a change where personalities don't exist: a Sylo from before them has none, and an unread profile is nothing to edit.
 */
import type { ChatSnapshot, ChatStore } from "@/core/chat/store";

import type { SoulSource, SoulState, SoulStatus } from "./source";

/** What this file needs of the chat: src/core's chat store has it. */
export type SoulLink = Pick<ChatStore, "personality" | "setPersonality" | "subscribe"> & {
  getSnapshot(): Pick<ChatSnapshot, "isOpen" | "status" | "profile">;
};

/** Lost, and not just between a restart's quick reconnects. */
function isOffline(snapshot: Pick<ChatSnapshot, "isOpen" | "status">): boolean {
  if (snapshot.isOpen) return false;
  const status = snapshot.status;
  switch (status.kind) {
    case "no_credentials":
    case "wrong_protocol":
      return true;
    case "retrying":
      return status.attempt >= 2;
    case "connecting":
      return status.attempt >= 3;
    default:
      return false;
  }
}

const LOADING: SoulState = { status: "loading", text: "", defaultText: "", edited: false, waiting: false, editable: false };

export class LiveSoul implements SoulSource {
  readonly #listeners = new Set<() => void>();
  #chat: SoulLink | undefined;
  #unwatch: (() => void) | undefined;
  /** What was last saved here, until the profile shows it: a text, or `null` for the default. */
  #pending: string | null | undefined;
  /** What this device last saved, kept after the profile shows it; gone when the session ends. */
  #savedHere: string | null | undefined;
  #state: SoulState = LOADING;
  #draft: string | undefined;

  link(chat: SoulLink): void {
    if (this.#chat === chat) return;
    this.unlink();
    this.#chat = chat;
    this.#unwatch = chat.subscribe(() => this.#update());
    this.#update();
  }

  unlink(chat?: SoulLink): void {
    if (this.#chat === undefined || (chat !== undefined && chat !== this.#chat)) return;
    this.#unwatch?.();
    this.#unwatch = undefined;
    this.#chat = undefined;
    this.#pending = undefined;
    this.#savedHere = undefined;
    this.#draft = undefined;
    this.#update();
  }

  readonly keptDraft = (): string | undefined => this.#draft;

  readonly keepDraft = (text: string | undefined): void => {
    this.#draft = text;
  };

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  readonly getState = (): SoulState => this.#state;

  readonly save = (text: string | null): boolean => {
    const chat = this.#chat;
    if (chat === undefined || !this.#state.editable) return false;
    if (!chat.setPersonality(text)) return false;
    this.#pending = text;
    this.#savedHere = text;
    this.#update();
    return true;
  };

  readonly savedHere = (): string | null | undefined => this.#savedHere;

  #update(): void {
    const next = this.#compute();
    const was = this.#state;
    if (
      was.status === next.status &&
      was.text === next.text &&
      was.defaultText === next.defaultText &&
      was.edited === next.edited &&
      was.waiting === next.waiting &&
      was.editable === next.editable
    ) {
      return;
    }
    this.#state = next;
    for (const listener of [...this.#listeners]) listener();
  }

  #compute(): SoulState {
    const chat = this.#chat;
    if (chat === undefined) return LOADING;
    const snapshot = chat.getSnapshot();
    const told = chat.personality;
    const offline = isOffline(snapshot);
    if (told === undefined) {
      // a profile without one, on a connection that is up: the Sylo reached is from before personalities
      const status: SoulStatus = snapshot.profile !== undefined && snapshot.isOpen ? "older" : offline ? "offline" : "loading";
      return { ...LOADING, status };
    }
    const pending = this.#pending;
    if (pending !== undefined && (pending === null ? !told.edited : told.text === pending)) this.#pending = undefined;
    const waiting = this.#pending !== undefined;
    const text = this.#pending === undefined ? told.text : (this.#pending ?? told.default);
    const edited = this.#pending === undefined ? told.edited : this.#pending !== null;
    return { status: offline ? "offline" : "ready", text, defaultText: told.default, edited, waiting, editable: true };
  }
}

export const liveSoul = new LiveSoul();

/** Reads `chat`'s personality for as long as it is the session's (session/SessionBridge.tsx). Returns the unlink. */
export function linkSoul(chat: SoulLink): () => void {
  liveSoul.link(chat);
  return () => liveSoul.unlink(chat);
}
