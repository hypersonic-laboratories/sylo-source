/**
 * Messaging channels (Settings → Messaging channels): text Sylo from the apps you already use
 * (research: "a messaging bridge, text it like a person"). Sylo answers
 * there; anything that needs your yes still comes to this app.
 *
 *   useChannels.getState().begin('whatsapp')    // the setup sheet opens: Sylo's number and a code
 *   useChannels.getState().sent()               // "I sent it": the pod looks for the code ("Connecting…")
 *   useChannels.getState().unlink('whatsapp')   // Disconnect: at once, with Undo (the page's toast)
 *
 * Prototype: there's no number to text yet. The sheet says so, and "I sent it" connects a sample chat,
 * the way the connect step's stand-in sheet connects a sample account.
 */
import { t } from "@lingui/core/macro";
import { create } from "zustand";

import { announce, haptic } from "@/design";
import { clockNow } from "@/features/things/time";

import type { ChannelId, ChannelLink } from "./types";

export type { ChannelId };

export type Channel = {
  id: ChannelId;
  name: string;
  /** What it covers, under the name. */
  covers: string;
  /** The plate: a letter in the app's ink on a white tile (type, never a logo image: as ProviderPlate). */
  letter: string;
  /** The app's ink, darkened where its own green or blue would fall under 3:1 on white. */
  ink: string;
};

// why getters: the words are read when a screen draws, so a change of language shows at once (a constant would be read once at import)
export const CHANNELS: readonly Channel[] = [
  {
    id: "messages",
    get name() {
      return t`Messages`;
    },
    get covers() {
      return t`iMessage and texts, from your number`;
    },
    letter: "M",
    ink: "#1E7F3A",
  },
  {
    id: "whatsapp",
    name: "WhatsApp",
    get covers() {
      return t`Chats on WhatsApp`;
    },
    letter: "W",
    ink: "#0B7A55",
  },
  {
    id: "telegram",
    name: "Telegram",
    get covers() {
      return t`Chats on Telegram`;
    },
    letter: "T",
    ink: "#1F6FA8",
  },
];

export const CHANNEL: Record<ChannelId, Channel> = Object.fromEntries(CHANNELS.map((c) => [c.id, c])) as Record<ChannelId, Channel>;

/** Sylo's number in this preview: a 555-01xx number, set aside for fiction, so nobody real gets a text. */
export const SYLO_NUMBER = "+1 (555) 010‑0174";
/** The sample code that links a chat to your pod. */
export const LINK_CODE = "4821";
/** Your number, masked, as a linked chat shows it. */
const SAMPLE_HANDLE = "+1 ···0132";

/** The pod watching for the code (honest timing: "Connecting…" holds until it's done). */
const LINK_MS = 1100;

export type ChannelsSeed = "none" | "whatsapp" | "linking";

type ChannelsStore = {
  links: Partial<Record<ChannelId, ChannelLink>>;
  /** The setup sheet's channel, and whether the pod is looking for the code. */
  pending: { channel: ChannelId; phase: "open" | "linking" } | null;
  undoable: { link: ChannelLink; message: string } | null;
  begin: (id: ChannelId) => void;
  sent: () => void;
  cancel: () => void;
  unlink: (id: ChannelId) => void;
  undo: () => void;
  dismissUndo: () => void;
  seed: (s: ChannelsSeed) => void;
};

const link = (channel: ChannelId, at: number): ChannelLink => ({ channel, handle: SAMPLE_HANDLE, linkedAt: at });

export const useChannels = create<ChannelsStore>()((set, get) => ({
  links: {},
  pending: null,
  undoable: null,
  begin: (id) => set({ pending: { channel: id, phase: "open" } }),
  sent: () => {
    const p = get().pending;
    if (!p || p.phase !== "open") return;
    set({ pending: { ...p, phase: "linking" } });
    setTimeout(() => {
      const now = get().pending;
      // closed or replaced meanwhile: this answer is stale
      if (now?.channel !== p.channel || now.phase !== "linking") return;
      set({ pending: null, links: { ...get().links, [p.channel]: link(p.channel, clockNow()) } });
      // the causal frame: the row turns to the link now
      haptic("success");
      const channelName = CHANNEL[p.channel].name;
      announce(t`${channelName} connected.`);
    }, LINK_MS);
  },
  cancel: () => {
    if (get().pending?.phase === "open") set({ pending: null });
  },
  unlink: (id) => {
    const l = get().links[id];
    if (!l) return;
    const rest = { ...get().links };
    delete rest[id];
    const channelName = CHANNEL[id].name;
    set({ links: rest, undoable: { link: l, message: t`Disconnected ${channelName}` } });
  },
  undo: () => {
    const u = get().undoable;
    if (u) set({ links: { ...get().links, [u.link.channel]: u.link }, undoable: null });
  },
  dismissUndo: () => set({ undoable: null }),
  seed: (s) => {
    const base = { pending: null, undoable: null, links: {} };
    if (s === "whatsapp") set({ ...base, links: { whatsapp: link("whatsapp", clockNow()) } });
    else if (s === "linking") set({ ...base, pending: { channel: "whatsapp", phase: "linking" } });
    else set(base);
  },
}));

/** The linked channels, in the list's order. */
export function linkedChannels(links: Partial<Record<ChannelId, ChannelLink>>): Channel[] {
  return CHANNELS.filter((c) => !!links[c.id]);
}
