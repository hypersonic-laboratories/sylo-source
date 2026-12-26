import { useMemo } from "react";

import { useShell } from "@/nav/accessory/store";

import { jumpToReplied } from "./jump-to-replied";
import type { MessageAction } from "./MessageMenu";
import type { ReferenceThread } from "./reference-actions";
import { type ThreadCan, type ThreadStore, useIsChat, useThreadScope } from "./thread-scope";

/**
 * The thread a message is in, as what is done with it reads it: the store its reference, its Select and its reactions live in, what it offers, where a
 * tap on a quote goes and what takes the composer's focus. Chat's own outside any scope (./thread-scope.ts); one hook for every row, so a message of a
 * coding session is held, replied to and selected by the same code as one of Chat's.
 */
export type MessageThread = {
  readonly store: ThreadStore;
  readonly can: ThreadCan;
  /** Where its reference is made; none in Chat, which makes it for the chat on screen. A thread of another kind always names its own, never Chat's. */
  readonly reference: () => ReferenceThread | undefined;
  readonly focus: () => void;
  readonly jump: (id: string) => void;
  /** A thread's own list of what its messages offer, in place of the chat's (./thread-scope `actions`). */
  readonly actions?: ((id: string) => readonly MessageAction[]) | undefined;
};

export const bumpComposerFocus = () => useShell.setState((s) => ({ composerFocus: s.composerFocus + 1 }));

const nothing = () => {};

export function useMessageThread(): MessageThread {
  const scope = useThreadScope();
  const isChat = useIsChat();
  return useMemo(
    () => ({
      store: scope.store,
      can: scope.can ?? { hold: true, report: true, remove: true },
      // a thread that is not Chat never falls back to Chat's store or Chat's composer, whatever its scope leaves out (a reply made there would land in Chat)
      reference: () => (isChat ? undefined : { store: scope.store, chat: scope.chat ?? "thread", ...(scope.draft ? { draft: scope.draft } : null) }),
      focus: scope.focusComposer ?? (isChat ? bumpComposerFocus : nothing),
      jump: scope.jump ?? ((id) => void jumpToReplied(id)),
      ...(scope.actions === undefined ? null : { actions: scope.actions }),
    }),
    [scope, isChat],
  );
}
