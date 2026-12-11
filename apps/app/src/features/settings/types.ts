/**
 * Settings' contract (the handoff: one clean type per new surface, so the server's job is plain from
 * it). Everything here runs on sample data in this build; each type is what the pod or the server
 * will send or receive.
 *
 *   ChannelLink / ChannelEvent          Messaging channels: texting Sylo from Messages, WhatsApp, Telegram
 *   FeedbackSubmission                  Help & support → Submit feedback
 *   IssueReport                         Report an issue (with or without logs and a screenshot)
 *   DataExport                          Data controls → Download your data (an encrypted file)
 *   PodWipeEvent                        Data controls → Wipe your pod (held, then Undo, then final)
 *   SignOutEvent                        Log out (this device), and signing other devices out
 *
 * Secrets never ride in these: no password, no card number, no token, no key material. A device is
 * named by what it reports, never by an IP address or a location.
 */

// ─────────────────────────────────────────── Messaging channels

export type ChannelId = "messages" | "whatsapp" | "telegram";

/**
 * A messaging app linked to your pod: you text Sylo there, Sylo answers there. Anything that needs
 * your yes (a payment, sending as you) still comes to the app, never to the chat.
 */
export type ChannelLink = {
  channel: ChannelId;
  /** Yours, masked: "+1 ···0132". */
  handle: string;
  linkedAt: number;
};

export type ChannelEvent =
  /** The pod saw the link code arrive from your number on that app. */
  { type: "channel.linked"; link: ChannelLink } | { type: "channel.unlinked"; channel: ChannelId };

// ─────────────────────────────────────────── Help & support

export type FeedbackTopic = "account" | "not-working" | "safety" | "idea" | "other";

/** Submit feedback: who to answer, what it's about, and the words. */
export type FeedbackSubmission = {
  name: string;
  email: string;
  topic: FeedbackTopic;
  text: string;
  /** The app's version and platform, so an answer can be specific ("1.0.0 · web"). */
  app: { version: string; platform: "ios" | "android" | "web" };
  at: number;
};

export type IssueCategory = "chat" | "errands" | "today-things" | "mepedia" | "vault" | "connectors" | "settings" | "other";

/**
 * Report an issue. `diagnostics` only when you ticked it: what the app recorded while it ran, and
 * this device's details (what goes in them is the backend's to define, within what we claim;
 * the box says only what's listed here).
 */
export type IssueReport = {
  text: string;
  category: IssueCategory;
  /** Screenshots or a recording you chose (their names and sizes here; the files go up alongside). */
  attachments: { name: string; kind: "image" | "video"; bytes?: number }[];
  diagnostics: boolean;
  /** Where you were when you reported it ("/today", "/settings/help"). */
  route: string;
  app: { version: string; platform: "ios" | "android" | "web" };
  at: number;
};

// ─────────────────────────────────────────── Data controls

/**
 * Download your data: the pod packs everything in it into one file, encrypted with a key only your
 * keys open. `contents` lists what's inside, so the page can say it.
 */
export type DataExport = {
  format: "sylo-export-1";
  createdAt: number;
  contents: ("memory" | "conversations" | "things" | "ways" | "vault-labels" | "connections" | "settings")[];
  /** False in this preview: the file is the sample, unencrypted (the page says so). */
  encrypted: boolean;
};

/** Wipe your pod: held, then an Undo window, then final. Your account, keys and plan stay. */
export type PodWipeEvent =
  | { type: "pod.wipeRequested"; at: number; finalAt: number }
  | { type: "pod.wipeUndone"; at: number }
  /** Final: memory, conversations, Things, your ways, the Vault and connections are erased from your pod. */
  | { type: "pod.wiped"; at: number };

// ─────────────────────────────────────────── Log out

/** Log out of this device: the session ends here; your keys and your pod stay as they are. */
export type SignOutEvent = { type: "session.loggedOut"; deviceId: string; at: number };
