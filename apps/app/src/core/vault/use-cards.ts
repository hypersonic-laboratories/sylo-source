// The hooks the card screens use: the card store on this device for the signed-in session, the payment requests your Sylo opens, each as a
// payment card's state, and the stop. The cores keep, seal, approve and send; a screen only calls them and shows the snapshot. What a screen
// holds of a card (its number shown, or typed on the Add a card form) or of a code stays in that screen's state and goes when it does.
import type { PayStopView } from "@sylo/protocol/client/pay-held";
import { useMemo, useSyncExternalStore } from "react";
import type { Hooks, Rest } from "../../session/host.ts";
import { reactHooks } from "../../session/react-hooks.ts";
import type { ChatStore } from "../chat/store.ts";
import type { DeviceStore } from "../platform/device-store.ts";
import { vaultAudit } from "./audit.ts";
import type { CardKeys } from "./card-keys.ts";
import { type CardSnapshot, CardStore } from "./card-store.ts";
import { pageCheck } from "./page-check.ts";
import { type PayCard, PayCore, type PayStop, stopOf } from "./pay-core.ts";
import type { VaultRecords } from "./records.ts";
import type { VaultInput } from "./use-vault.ts";
import type { VaultCore } from "./vault-core.ts";

/** What the card store needs of the device: its card keys for the session's account, the backend's vault records, where versions are kept. */
export interface CardInput {
  readonly keys: () => Promise<CardKeys | undefined>;
  readonly records: VaultRecords;
  readonly store: DeviceStore;
}

/** The card store for the signed-in session, read once the vault is; undefined where there is no vault (a companion, nobody signed in). */
export function cardStore(h: Hooks, vault: VaultCore | undefined, { device, sessions }: VaultInput): CardStore | undefined {
  const input = h.memo(() => (sessions === undefined ? undefined : device?.vault(() => sessions.backendToken())?.cards), [device, sessions]);
  const core = h.memo(
    () => (vault === undefined || input === undefined ? undefined : new CardStore({ ...input, vault, audit: vaultAudit, pageCheck })),
    [vault, input],
  );
  h.effect(() => {
    if (core === undefined) {
      return;
    }
    void core.refresh();
    return () => core.dispose();
  }, [core]);
  return core;
}

export const useCardStore = (...rest: Rest<typeof cardStore>): ReturnType<typeof cardStore> => cardStore(reactHooks, ...rest);

/** The payment requests of the chat, as payment cards, while the chat and the card store are up; a companion's chat gets none (rule 663). */
export function payCore(h: Hooks, chat: ChatStore | undefined, cards: CardStore | undefined): PayCore | undefined {
  const core = h.memo(() => (chat === undefined || cards === undefined ? undefined : new PayCore({ chat, cards })), [chat, cards]);
  h.effect(() => (core === undefined ? undefined : () => core.dispose()), [core]);
  return core;
}

export const usePayCore = (...rest: Rest<typeof payCore>): ReturnType<typeof payCore> => payCore(reactHooks, ...rest);

const NO_CARDS: CardSnapshot = Object.freeze({ status: "unavailable", cards: [], presence: "none", sends: false });
const NO_PAYS: readonly PayCard[] = Object.freeze([]);
const NOT_STOPPED: PayStop = Object.freeze({ on: false, pending: false, at: undefined });
const NO_CORE = (): (() => void) => () => undefined;

/**
 * What the Wallet shows: `status`, the cards (brand, last four, expiry, name and title, never a number), which check this device has, and
 * whether it can pay with one. Add with `core.addCard`, show one with `core.reveal` (the biometric check first), delete with `core.remove`.
 */
export function useCards(core: CardStore | undefined): CardSnapshot {
  const snapshot = () => core?.getSnapshot() ?? NO_CARDS;
  return useSyncExternalStore(core?.subscribe ?? NO_CORE, snapshot, snapshot);
}

/** Every payment card this device holds, in the order their requests opened. */
export function usePayCards(core: PayCore | undefined): readonly PayCard[] {
  const snapshot = () => core?.getSnapshot() ?? NO_PAYS;
  return useSyncExternalStore(core?.subscribe ?? NO_CORE, snapshot, snapshot);
}

/**
 * One payment card, re-drawn when it changes: what it offers (`cards`, or `withheld`; taking over always), `phase` and `problem`. Act with
 * `core.approve(requestId, cardId, code)`, the code going straight into the core, and `core.decline(requestId)`.
 */
export function usePayCard(core: PayCore | undefined, requestId: string): PayCard | undefined {
  const snapshot = () => core?.card(requestId);
  return useSyncExternalStore(core?.subscribe ?? NO_CORE, snapshot, snapshot);
}

/**
 * Whether payments are stopped (rule 662), from the chat itself, so a companion has the stop too: set it with `chat.setPayStop(on)`. A
 * companion may stop payments; letting your Sylo pay again is a full device's word.
 */
export function usePayStop(chat: ChatStore | undefined): PayStop {
  const read = useMemo(() => {
    let last: { readonly view: PayStopView; readonly stop: PayStop } | undefined;
    return () => {
      const view = chat?.payStop;
      if (view === undefined) {
        return NOT_STOPPED;
      }
      if (last === undefined || last.view.on !== view.on || last.view.at !== view.at || last.view.wanted !== view.wanted) {
        last = { view, stop: stopOf(view) };
      }
      return last.stop;
    };
  }, [chat]);
  const subscribe = useMemo(() => (chat === undefined ? NO_CORE : (listener: () => void) => chat.onPays(listener)), [chat]);
  return useSyncExternalStore(subscribe, read, read);
}
