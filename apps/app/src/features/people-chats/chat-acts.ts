/** What a chat offers from the list and from its own ⋯, what a press on it does, and what is said when nobody answered and everything stays as it was. */
import { t } from "@lingui/core/macro";
import type { SymbolViewProps } from "expo-symbols";

import type { Chats } from "@/core/chats/face";
import { PEOPLE_WORDS } from "../people/people-words";

export interface ChatActs {
  readonly mute: (on: boolean) => void;
  readonly hide: (on: boolean) => void;
}

export const didNotGo = (): string => t`That didn’t go through. Try again in a moment.`;

export function chatActs(chats: Pick<Chats, "setMuted" | "setHidden">, account: string, say: (words: string) => void): ChatActs {
  const answered = (done: Promise<boolean>) =>
    void done.then(
      (isDone) => {
        if (!isDone) say(didNotGo());
      },
      () => say(didNotGo()),
    );
  return {
    mute: (on) => answered(chats.setMuted(account, on)),
    hide: (on) => answered(chats.setHidden(account, on)),
  };
}

export interface ChatMenuItem {
  readonly key: "mute" | "list" | "page" | "report" | "block";
  readonly label: string;
  readonly icon: SymbolViewProps["name"];
  run(): void;
}

const sym = (ios: string, material: string) => ({ ios, android: material, web: material }) as SymbolViewProps["name"];

/**
 * The menu's items, each named for what a press does now. Report and Block come last, from the chat's own ⋯ alone: Report where a report can be made from
 * here, Block where the other person is a contact this device can block.
 */
export function chatMenuItems(
  chat: { readonly isListed: boolean; readonly muted: boolean; readonly isHidden: boolean },
  acts: {
    readonly mute: (on: boolean) => void;
    readonly hide: (on: boolean) => void;
    readonly page?: (() => void) | undefined;
    readonly report?: (() => void) | undefined;
    readonly block?: (() => void) | undefined;
  },
): ChatMenuItem[] {
  const { page, report, block } = acts;
  return [
    ...(page === undefined ? [] : [{ key: "page" as const, label: t`Contact page`, icon: sym("person.crop.circle", "account_circle"), run: page }]),
    // a chat with nothing in it is on no list, so there is nothing to mute or to take off
    ...(chat.isListed
      ? [
          chat.muted
            ? { key: "mute" as const, label: t`Unmute`, icon: sym("bell", "notifications"), run: () => acts.mute(false) }
            : { key: "mute" as const, label: t`Mute`, icon: sym("bell.slash", "notifications_off"), run: () => acts.mute(true) },
          chat.isHidden
            ? {
                key: "list" as const,
                label: t({ message: "Put back", context: "a chat taken off the list" }),
                icon: sym("tray.and.arrow.up", "unarchive"),
                run: () => acts.hide(false),
              }
            : { key: "list" as const, label: t`Hide chat`, icon: sym("eye.slash", "visibility_off"), run: () => acts.hide(true) },
        ]
      : []),
    ...(report === undefined ? [] : [{ key: "report" as const, label: PEOPLE_WORDS.report(), icon: sym("flag", "flag"), run: report }]),
    ...(block === undefined ? [] : [{ key: "block" as const, label: PEOPLE_WORDS.block(), icon: sym("nosign", "block"), run: block }]),
  ];
}
