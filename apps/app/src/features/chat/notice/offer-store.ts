// The offer card's state on this device (zustand + MMKV): that it was shown (kept, so it is shown once), and the card on screen (not kept).
import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { OfferPlace, OfferState } from "../../../core/notifications/offer.ts";
import type { Moment } from "../../../core/notifications/offer-moments.ts";
import { zustandStorage } from "../../../state/storage";

type Offer = OfferState & {
  readonly show: (moment: Moment) => void;
  /** The card goes: closed, or its button pressed. It was shown, so it does not come again. */
  readonly close: () => void;
};

export const useOffer = create<Offer>()(
  persist(
    (set) => ({
      offered: false,
      open: undefined,
      show: (moment) => set({ offered: true, open: moment }),
      close: () => set({ open: undefined }),
    }),
    {
      name: "sylo.notice-offer",
      storage: zustandStorage,
      version: 1,
      partialize: ({ offered }) => ({ offered }),
    },
  ),
);

/** The store as the link reads it. */
export const offerPlace: OfferPlace = {
  get: () => useOffer.getState(),
  show: (moment) => useOffer.getState().show(moment),
};
