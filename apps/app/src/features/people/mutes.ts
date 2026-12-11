/**
 * The person's mutes (design 3.4): the accounts whose alerts they turned off, by account id and when, and nothing else: no name, no words. A
 * mute hides nothing (their messages still arrive) and the other person is never told. Kept on this device until the person's own Sylo keeps
 * the list beside its block mirror (the `people` capability, which checks it where it asks for a notification); then this store is that list's
 * copy here. Its switches come with the screens that name a person (phase 1) and a group (phase 3); this version builds the list and its check.
 * Cleared at sign-out with everything else of the person's (auth/endSession.ts). The same in lab and in the default mode: a mute is the
 * receiver's own setting, which lab never changes.
 */
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { zustandStorage } from "@/state/storage";

/** An account id as the backend names one: b64u of 32 bytes. */
const ACCOUNT = /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;
/** The most mutes kept, as many as blocks (backend API spec, rule 178): a list that can't grow without end. */
export const MAX_MUTES = 5000;

export interface MutesState {
  /** Muted account ids, each with when it was muted (ms epoch). */
  readonly muted: Readonly<Record<string, number>>;
  /** Mutes `account`; a second mute keeps the first time. False for a malformed id or a full list. */
  mute(account: string, at?: number): boolean;
  unmute(account: string): void;
  reset(): void;
}

export const useMutes = create<MutesState>()(
  persist(
    (set, get) => ({
      muted: {},
      mute: (account, at = Date.now()) => {
        const { muted } = get();
        if (!ACCOUNT.test(account)) return false;
        if (account in muted) return true;
        if (Object.keys(muted).length >= MAX_MUTES) return false;
        set({ muted: { ...muted, [account]: at } });
        return true;
      },
      unmute: (account) => {
        const { muted } = get();
        if (!(account in muted)) return;
        const { [account]: _gone, ...rest } = muted;
        set({ muted: rest });
      },
      reset: () => set({ muted: {} }),
    }),
    {
      name: "sylo.people.mutes",
      storage: zustandStorage,
      version: 1,
      partialize: ({ muted }) => ({ muted }),
    },
  ),
);

/** The check: whether alerts from `account` are off. */
export function isMuted(account: string, muted: Readonly<Record<string, number>> = useMutes.getState().muted): boolean {
  return Object.hasOwn(muted, account);
}

/** Every mute goes with the session (auth/endSession.ts): the next person on this device starts with none. */
export function forgetMutes(): void {
  useMutes.getState().reset();
}
