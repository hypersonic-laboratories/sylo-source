/**
 * sylo-notify (Android): draws a notification the phone opened itself. A push carries a sealed notice (backend API spec, rules 108 and 109) or a chat's
 * alert (rule 238); a headless task opens it with the crypto core and hands the words here, to be drawn as a conversation of the Sylo's messages, one per
 * chat, or as a person's message in the notification of their chat.
 * src/core/notifications reaches it through push-notice.ts, never directly.
 *
 * null on iOS and the web, and in a binary built before this module existed.
 */
import { type NativeModule, requireOptionalNativeModule } from "expo";

export interface NoticeMessage {
  readonly seq: number;
  readonly text: string;
}

export interface NoticeSpec {
  readonly kind: "message" | "card" | "task";
  /** The Sylo's name, which the notification's title is. */
  readonly agent: string;
  /** A side chat's id; absent for the main chat. */
  readonly thread?: string;
  /** A card's or a task's line: for a card, what waits for the person, which is the notification's title. */
  readonly text?: string;
  /** A card's ask id: the notification is its own, and a tap opens the chat at that card. Absent for a card sealed before it. */
  readonly ask?: string;
  /** The key of the coding session a card is about (notice member `session`): a tap opens that session. Absent when the notice named none. */
  readonly session?: string;
  /** The messages of a message notice, oldest first. */
  readonly messages: readonly NoticeMessage[];
  /** When the newest was written, in ms. */
  readonly at: number;
  /** The push's notice id, which tells the phone this notice was drawn (or its fixed words were), so it never draws the fixed words over it. */
  readonly nid: string;
}

/** A chat's alert once the background task opened it (crypto objects spec, rule 382), drawn under the sender's name and grouped by its chat. */
export interface ChatAlertSpec {
  /** The chat's name: one notification for each chat, which each new message is added to. */
  readonly chat: string;
  /** The sender's account, base64url: what a tap opens their chat with. Never shown. */
  readonly from: string;
  /**
   * The name this person's own device keeps for the sender, never one the alert brought. In a group, a member who is no contact by the name they gave
   * themselves, marked "~". Never empty: a group's alert with no sender's name is drawn as the fixed words.
   */
  readonly name: string;
  /** A group's name, from the phone's own alert keys (crypto objects rule 388), never from a push: the notification's title. Absent for a direct chat. */
  readonly group?: string;
  /** The message's first words. */
  readonly words: string;
  /** The message's id, base64url: one already in the notification isn't added again. */
  readonly id: string;
  /** When it was written, in ms, never later than when it came. */
  readonly at: number;
  /** The push's id that the module gave the task, which tells the phone the alert was drawn (or its fixed words were). */
  readonly nid: string;
}

declare class SyloNotifyModule extends NativeModule {
  /** Draws the notice: a message adds to the conversation already shown for its chat, other kinds replace theirs. */
  show(spec: NoticeSpec): Promise<void>;
  /**
   * Draws a chat's alert: the sender's name over the words, in the notification of its chat. Not in a binary built before it: a build without it is never
   * sent a chat's alert (core/notifications/push-module.native.ts).
   */
  showChat?(spec: ChatAlertSpec): Promise<void>;
  /** Draws the fixed words for `kind`, for a notice that couldn't be opened here (`nid`, the push's, tells the phone it was dealt with). */
  showGeneric(kind: string, nid?: string): Promise<void>;
  /** Tells the module a notice (by its push's id) was dealt with and nothing is to be drawn for it. */
  settle(nid: string): void;
  /** Takes away every notification the app shows, once the person is looking at it. */
  clear(): void;
  /** Takes the conversation shortcut (the Sylo's name and face) out of the system, once the person has signed out. Absent in a binary built before it. */
  forget?(): void;
  /** Whether this phone shows what a notice says (always on: core/notifications/previews.ts resets it); off, only the fixed words. */
  previews(): boolean;
  setPreviews(on: boolean): void;
  /** Tells the module which creature is the Sylo's face (its id), or "" when the look has no portrait on the phone: the circle a notification draws. Absent in a binary built before it. */
  setLook?(look: string): void;
}

export const SyloNotify = requireOptionalNativeModule<SyloNotifyModule>("SyloNotify");
