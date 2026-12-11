/**
 * The Vault's cards in a signed-in build: the card store on this device (core/vault/card-store.ts) linked into the Vault's store, so the
 * Wallet, a card's page, Add a card and Settings' counts show the real ones. Keeping, showing and deleting go to the core: a delete waits
 * out its Undo window here, then deletes on every device. Nothing here holds a card's number but for the call that shows one, and nothing
 * anywhere takes its security code.
 *
 *   const unlink = linkCards(cards);   // session/SessionBridge.tsx, while the card store is up
 */

import { t } from "@lingui/core/macro";
import { deviceStore } from "@/core/platform/storage";
import type { CardRefusal, CardStore } from "@/core/vault/card-store";
import { addressText, noBilling } from "./billing";
import { vaultCardOf } from "./card-view";
import { parseExpiry } from "./format";
import { pendingDeletes } from "./pending";
import { type KeepCardResult, type Revealed, useVault } from "./store";

/** What a refused keep says, under the field it's about. */
function keepRefusal(code: CardRefusal): KeepCardResult {
  switch (code) {
    case "number":
      return { ok: false, field: "number", message: t`That number doesn’t look right. Check it and try again.` };
    case "expiry":
      return { ok: false, field: "expires", message: t`Type the month and year, like 08/28.` };
    case "name":
      return { ok: false, field: "name", message: t`Type the name as it’s printed on the card.` };
    case "address":
      return { ok: false, field: "address", message: t`Check the billing address: it needs a street, a city and a country.` };
    case "offline":
      return { ok: false, field: "form", message: t`You’re offline. Try again once you’re back.` };
    case "gone":
      return { ok: false, field: "form", message: t`That card isn’t in your Vault any more.` };
    case "update":
      return { ok: false, field: "form", message: t`Update the app to keep cards in your Vault.` };
    default:
      return { ok: false, field: "form", message: t`Your Vault couldn’t keep it. Try again.` };
  }
}

/** Why a card's number wasn't shown, in useSecret's terms. */
function revealRefusal(code: CardRefusal): Revealed {
  if (code === "cancelled") return { ok: false, reason: "cancelled" };
  if (code === "failed") return { ok: false, reason: "failed" };
  if (code === "passcode" || code === "no_check") return { ok: false, reason: "passcode" };
  return { ok: false, reason: code === "gone" ? "gone" : "offline" };
}

export function linkCards(core: CardStore): () => void {
  const before = useVault.getState();
  // deleted here and waiting out their Undo window: hidden from the screens, still in the store
  const hidden = new Set<string>();
  // the ids of those, kept on this device: a reload or a relaunch inside the window finishes the delete instead of bringing the card back
  const pending = pendingDeletes("cards", deviceStore());
  let loaded = false;
  // those an earlier run left waiting: finished once the store is read, never offered Undo
  const leftover = new Set<string>();
  const finishing = new Set<string>();
  const mirror = () => {
    const snapshot = core.getSnapshot();
    useVault.setState({
      // until the waiting deletes are read, the cards are still being opened (a deleted one never shows for a moment)
      cardSource: loaded ? snapshot.status : "loading",
      cards: loaded
        ? snapshot.cards.flatMap((card) => {
            const view = hidden.has(card.id) ? undefined : vaultCardOf(card);
            return view ? [view] : [];
          })
        : [],
    });
    if (!loaded || snapshot.status !== "ready") return;
    for (const id of [...leftover]) {
      if (finishing.has(id)) continue;
      if (snapshot.cards.some((card) => card.id === id)) void finalDelete(id);
      else {
        leftover.delete(id);
        hidden.delete(id);
        pending.drop(id);
      }
    }
  };
  /** The delete itself, on every device; one that didn't go shows the card again. */
  const finalDelete = async (id: string) => {
    finishing.add(id);
    await core.remove(id);
    finishing.delete(id);
    leftover.delete(id);
    hidden.delete(id);
    pending.drop(id);
    mirror();
  };
  void pending.load().then((ids) => {
    for (const id of ids) {
      hidden.add(id);
      leftover.add(id);
    }
    loaded = true;
    mirror();
  });
  const unsubscribe = core.subscribe(mirror);
  useVault.setState({
    keepCard: async ({ number, expires, name, nickname, address }) => {
      const exp = parseExpiry(expires);
      if (!exp) return keepRefusal("expiry");
      const kept = await core.addCard({
        number,
        month: exp.month,
        year: exp.year,
        name,
        ...(nickname?.trim() ? { title: nickname.trim() } : {}),
        ...(address ? { address } : {}),
      });
      if (!kept.ok) return keepRefusal(kept.code);
      const card = vaultCardOf(kept.card);
      return card ? { ok: true, card } : keepRefusal("number");
    },
    editCard: async (id, { number, expires, name, nickname, address }) => {
      const exp = parseExpiry(expires);
      if (!exp) return keepRefusal("expiry");
      // an address, a number or a name left out keeps the card's; an address of null removes it
      const kept = await core.editCard(id, {
        ...(number === undefined ? {} : { number }),
        month: exp.month,
        year: exp.year,
        ...(name === undefined ? {} : { name }),
        ...(nickname?.trim() ? { title: nickname.trim() } : {}),
        ...(address === undefined ? {} : { address }),
      });
      if (!kept.ok) return keepRefusal(kept.code);
      const card = vaultCardOf(kept.card);
      return card ? { ok: true, card } : keepRefusal("number");
    },
    revealCard: async (id, reason) => {
      const shown = await core.reveal(id, reason);
      return shown.ok ? { ok: true, secret: shown.card.number } : revealRefusal(shown.code);
    },
    // the card is opened whole for this one showing, as the number's is
    revealBilling: async (id, reason) => {
      const shown = await core.reveal(id, reason);
      return shown.ok ? { ok: true, secret: shown.card.address ? addressText(shown.card.address) : noBilling() } : revealRefusal(shown.code);
    },
    remove: (id) => {
      const state = useVault.getState();
      const index = state.cards.findIndex((card) => card.id === id);
      const card = state.cards[index];
      if (!card) return before.remove(id);
      const { brand, last4 } = card;
      // a second delete inside the first one's window makes the first one final
      if (state.undoable && hidden.has(state.undoable.entry.id)) void finalDelete(state.undoable.entry.id);
      hidden.add(id);
      pending.add(id);
      mirror();
      useVault.setState({ undoable: null });
      // the Undo toast a tick later, as the sample store does: its own animations need the list's change committed first
      setTimeout(() => useVault.setState({ undoable: { entry: card, index, message: t`Deleted ${brand} ···· ${last4}` } }), 0);
    },
    undo: () => {
      const undoable = useVault.getState().undoable;
      if (!undoable || !hidden.has(undoable.entry.id)) return before.undo();
      hidden.delete(undoable.entry.id);
      pending.drop(undoable.entry.id);
      useVault.setState({ undoable: null });
      mirror();
    },
    dismissUndo: () => {
      const undoable = useVault.getState().undoable;
      if (!undoable || !hidden.has(undoable.entry.id)) return before.dismissUndo();
      useVault.setState({ undoable: null });
      void finalDelete(undoable.entry.id);
    },
  });
  mirror();
  return () => {
    unsubscribe();
    const { keepCard, editCard, revealCard, revealBilling, remove, undo, dismissUndo } = before;
    useVault.setState({ keepCard, editCard, revealCard, revealBilling, remove, undo, dismissUndo, cards: [], cardSource: "unavailable" });
  };
}
