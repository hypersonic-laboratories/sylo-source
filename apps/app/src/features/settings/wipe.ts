/**
 * Wipe your pod (Data controls): what the pod holds is erased; your account, keys, plan and look stay.
 * A hold, never a tap (the founder; delete is a hold); then Undo for the toast's window (6 s,
 * 30 s with VoiceOver), and only then is it final (server effects wait for the Undo window).
 *
 *   wipeBlocked(name, chat)   // why not now ("{Name} is working on an errand…"), or null
 *   wipePod()            // everything goes at once; the page's toast offers Undo
 *   useWipe.getState().undo()       // everything back where it was
 *   useWipe.getState().finish()     // the window closed (or the page left): final
 *
 * What goes, on this preview's sample data (the lead's call): Mepedia's pages (Sylo's memory), the
 * conversation, Things, Your ways, the Vault (its labels at once; its secrets when it's final) and the
 * email and messaging connections. A wipe waits while a turn runs or anything waits on your answer,
 * as New chat does, and the row says why.
 *
 * Prototype: the samples come back when the app starts again (nothing here is stored for real).
 */

import { t } from "@lingui/core/macro";
import { create } from "zustand";
import { api, MOCK } from "@/api";
import { phoneDriver } from "@/auth/driver";
import { endSession } from "@/auth/endSession";
import { type ChatItem, turnNeedsYou, useChat } from "@/features/chat/store";
import { useMepedia } from "@/features/mepedia/store";
import { useConnectors } from "@/features/onboarding/connect/connectors";
import { useWays } from "@/features/sylo/ways";
import { useThings } from "@/features/things/store";
import { resetPod } from "@/features/vault/pod";
import { useVault } from "@/features/vault/store";
import { sentenceCase } from "@/state/onboarding";
import { useChannels } from "./messaging";

type Snapshot = {
  pages: ReturnType<typeof useMepedia.getState>["pages"];
  things: ReturnType<typeof useThings.getState>["things"];
  ways: ReturnType<typeof useWays.getState>["ways"];
  logins: ReturnType<typeof useVault.getState>["logins"];
  cards: ReturnType<typeof useVault.getState>["cards"];
  connections: ReturnType<typeof useConnectors.getState>["connections"];
  links: ReturnType<typeof useChannels.getState>["links"];
  items: ChatItem[];
};

type WipeStore = {
  /** The wipe held for Undo, with what it erased. */
  undoable: { snapshot: Snapshot; message: string } | null;
  /** When the last wipe became final. */
  wipedAt: number | null;
  /** Wipes so far: the page's hold is a fresh one after each (it's a one-shot control). */
  generation: number;
  undo: () => void;
  finish: () => void;
};

export const useWipe = create<WipeStore>()((set, get) => ({
  undoable: null,
  wipedAt: null,
  generation: 0,
  undo: () => {
    const u = get().undoable;
    if (!u) return;
    const s = u.snapshot;
    useMepedia.setState({ pages: s.pages, undoable: null });
    useThings.setState({ things: s.things, undoable: null });
    useWays.setState({ ways: s.ways, undoable: null });
    useVault.setState({ logins: s.logins, cards: s.cards, undoable: null });
    useConnectors.setState({ connections: s.connections });
    useChannels.setState({ links: s.links, undoable: null });
    useChat.setState({ items: s.items });
    set({ undoable: null });
  },
  finish: () => {
    if (!get().undoable) return;
    // final: the Vault's secrets go too (the pod forgets them; the labels already went)
    resetPod();
    set({ undoable: null, wipedAt: Date.now() });
  },
}));

/** Why a wipe can't happen now, in Sylo's words, or null. The same rule as New chat. */
export function wipeBlocked(name: string, chat: { activeTurnId: string | null; items: readonly ChatItem[] }): string | null {
  if (chat.activeTurnId) {
    const who = sentenceCase(name);
    return t`${who} is working on an errand. You can wipe your pod when it’s done.`;
  }
  if (chat.items.some((it) => it.kind === "assistant" && turnNeedsYou(it)))
    return t`Something in Chat is waiting on your answer. Answer it first, then you can wipe your pod.`;
  return null;
}

/**
 * Delete the account (Data controls → Delete account). The server removes the user, sessions, conversations,
 * messages and feedback (and the Firebase user); then this device signs out of Firebase and clears everything
 * local. It does not navigate: the screen sends you back to Arrival. Throws, touching nothing local, when the
 * server could not be reached, so the screen can say so and offer the hold again.
 *
 * (EXPO_PUBLIC_SYLO_MOCK=1, dev only: the prototype's sample wipe, held for Undo, synchronous.)
 */
export function wipePod(): void | Promise<void> {
  if (MOCK) return wipeSamples();
  return deleteAccount();
}

async function deleteAccount(): Promise<void> {
  try {
    await api.deleteMe();
  } catch (e) {
    // a 401 means the session was already gone, so there is nothing left on the server to delete; any other
    // failure (the backend can't delete accounts yet: "unavailable") leaves you signed in, with nothing changed
    if ((e as { code?: string }).code !== "unauthorized") throw e;
  }
  // only once the account is gone: Firebase's SDK would look the deleted user up (accounts:lookup) and get a 400
  await phoneDriver.signOut().catch(() => undefined);
  await endSession({ remote: false, navigate: false });
}

/** Prototype: everything in the sample pod goes at once, held for Undo. */
function wipeSamples() {
  const snapshot: Snapshot = {
    pages: useMepedia.getState().pages,
    things: useThings.getState().things,
    ways: useWays.getState().ways,
    logins: useVault.getState().logins,
    cards: useVault.getState().cards,
    connections: useConnectors.getState().connections,
    links: useChannels.getState().links,
    items: useChat.getState().items,
  };
  useMepedia.getState().load("empty");
  useThings.getState().load("empty");
  useWays.setState({ ways: [], undoable: null });
  // the labels go now; the secrets stay in the pod until the wipe is final, so Undo brings them back whole
  useVault.setState({ logins: [], cards: [], undoable: null });
  useConnectors.setState({ connections: {}, attempt: null });
  useChannels.setState({ links: {}, undoable: null, pending: null });
  useChat.getState().reset();
  useWipe.setState((w) => ({ undoable: { snapshot, message: t`Wiped your pod` }, wipedAt: null, generation: w.generation + 1 }));
}
