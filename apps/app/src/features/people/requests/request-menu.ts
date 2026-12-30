/**
 * What the ⋯ of a card does (the people spec, rule 70): the person's mute at their Sylo, a report, and a block. A block of a contact ends the contact too (rule 58);
 * of someone who isn't one any more it is the block alone (rule 1), which this device tells their Sylo of in the same step. Nobody is told of any of them. And which
 * card's sheet is up, by its id.
 */
import { create } from "zustand";
import { createStore, type StoreApi } from "zustand/vanilla";
import type { PeopleBackend } from "@/core/people/backend";
import type { People } from "@/core/people/people";
import { groupsFollowPeople } from "@/features/people-chats/groups-follow-people";
import { PEOPLE_WORDS } from "../people-words";
import type { RequestDeck } from "./request-deck";

/** The card whose menu is up, or whose reply waits for the updated Terms: one sheet at a time. */
export interface RequestSheet {
  readonly id: string;
  readonly kind: "menu" | "terms";
}

export const useRequestSheet = create<{ readonly sheet: RequestSheet | undefined }>(() => ({ sheet: undefined }));
export const openRequestSheet = (sheet: RequestSheet): void => useRequestSheet.setState({ sheet });
export const closeRequestSheet = (): void => useRequestSheet.setState({ sheet: undefined });

export interface MenuState {
  readonly muted: boolean;
  readonly confirming: boolean;
  readonly busy: "mute" | "block" | undefined;
  readonly error: string | undefined;
  start(): () => void;
  ask(ask: boolean): void;
  mute(mute: boolean): Promise<void>;
  /** True once the account is blocked. */
  block(): Promise<boolean>;
}

export interface MenuInput {
  readonly account: string;
  /** Their contact record's id, while they are a contact. */
  readonly contact: string | undefined;
  readonly syloLists: RequestDeck["syloLists"];
  readonly people: Pick<People, "place" | "block"> | undefined;
  readonly backend: Pick<PeopleBackend, "block"> | undefined;
}

/** Whether this device may block them: never a web device, which changes no link (rule 51). */
export function canBlock({ contact, people, backend }: Pick<MenuInput, "contact" | "people" | "backend">): boolean {
  return people !== undefined && people.place !== "web" && (contact !== undefined || backend !== undefined);
}

export function createRequestMenu(input: MenuInput): StoreApi<MenuState> {
  const { account, contact, syloLists, people, backend } = input;
  return createStore<MenuState>()((set, get) => ({
    muted: false,
    confirming: false,
    busy: undefined,
    error: undefined,
    start: () => {
      let live = true;
      void syloLists.list("muted").then(
        (read) => {
          if (live && read.ok && get().busy === undefined) {
            set({ muted: read.entries.some((entry) => entry.account === account) });
          }
        },
        () => undefined,
      );
      return () => {
        live = false;
      };
    },
    ask: (confirming) => set({ confirming, error: undefined }),
    mute: async (mute) => {
      if (get().busy !== undefined) return;
      set({ busy: "mute", error: undefined });
      const answer = await syloLists.set({ list: "muted", op: mute ? "add" : "remove", account }).catch(() => undefined);
      set(answer?.ok === true ? { busy: undefined, muted: mute } : { busy: undefined, error: PEOPLE_WORDS.failed() });
    },
    block: async () => {
      if (get().busy !== undefined || !canBlock(input)) return false;
      set({ busy: "block", error: undefined });
      const answer = await (contact === undefined ? backend?.block(account) : people?.block(contact))?.catch(() => undefined);
      const ok = answer?.ok === true;
      set(ok ? { busy: undefined, confirming: false } : { busy: undefined, error: PEOPLE_WORDS.failed() });
      if (ok) groupsFollowPeople();
      return ok;
    },
  }));
}
