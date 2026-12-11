/**
 * The words of the pages that are only a promise for now: Wallet and Logins in the store cut (the real ones are staging's),
 * Connectors' Calendar row, and Phone calls while they are tested. One sentence each, in plain words: what it will be, and that nothing is asked of you yet. Pure.
 */
import { t } from "@lingui/core/macro";

export type SoonPart = "cards" | "logins";

/** Getters, so each line reads the language when a screen draws it, never at import. */
export const SOON_PAGES: Record<SoonPart, { readonly title: string; readonly lede: string; readonly note: string }> = {
  cards: {
    get title() {
      return t`Wallet`;
    },
    get lede() {
      return t`Your cards, for paying on sites when an errand needs to.`;
    },
    get note() {
      return t`Coming soon. Your Sylo can’t keep a card yet, so there is nothing to add here.`;
    },
  },
  logins: {
    get title() {
      return t`Logins`;
    },
    get lede() {
      return t`Your logins, for signing in to sites during an errand.`;
    },
    get note() {
      return t`Coming soon. Your Sylo can’t keep a login yet, so there is nothing to add here.`;
    },
  },
};

/** Connectors' Calendar row. */
export const CALENDAR_SOON = {
  get heading() {
    return t`Coming soon`;
  },
  get title() {
    return t`Calendar`;
  },
  get line() {
    return t`Your events, once your Sylo can read them`;
  },
  get label() {
    return t`Calendar, coming soon`;
  },
};

/** Phone calls while they are tested: their greyed rows and the sheet a tap opens (features/calls/CallsSoonSheet). */
export const CALLS_SOON = {
  get detail() {
    return t`Coming soon`;
  },
  /** What a press does (the label already ends in Coming soon). */
  get hint() {
    return t`Opens a note about phone calls`;
  },
  /** A greyed way in, to a screen reader: its name, then that it is coming soon. */
  label(title: string) {
    return t`${title}, coming soon`;
  },
  get title() {
    return t`Phone calls are coming soon`;
  },
  line(name: string) {
    return t`${name} will call places for you. We’re still testing it, so there’s nothing to set up yet.`;
  },
  get ok() {
    return t`OK`;
  },
};
