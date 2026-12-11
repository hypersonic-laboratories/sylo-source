// Deleting a message from the long-press menu (./MessageMenu.tsx): the person's own or their Sylo's, for good (client protocol, rules 643 to
// 648). The menu offers it, a confirm asks once (./DeleteMessageDialog.tsx), and the chat hides the message at once and tells your Sylo,
// which removes it from its memory and every device. Pure where it can be, so the gating and the words are tested without a screen.

import { t } from "@lingui/core/macro";
import type { SymbolViewProps } from "expo-symbols";
import { create } from "zustand";
import { rememberedWords, useDeletedMessages } from "./deleted-quote";

export const DELETE_TITLE = (): string => t`Delete message?`;
export const DELETE_BODY = (): string => t`This removes it from your Sylo's memory and from all your devices. This can't be undone.`;
/** The same for a message that carries pictures or files: they were kept in your Drive, and go with it unless another message or a task also keeps them. */
export const DELETE_BODY_WITH_FILES = (): string =>
  t`This removes it from your Sylo's memory and from all your devices. The pictures and files it carries leave your Drive too, unless something else keeps them. This can't be undone.`;

/** What the confirm says: the Library is named only when the message carries something kept there. */
export function deleteBody(attached: number | undefined): string {
  return attached !== undefined && attached > 0 ? DELETE_BODY_WITH_FILES() : DELETE_BODY();
}

/** The part of a held message that decides whether it can be deleted: only one your Sylo keeps has a seq to name it by. */
export type Deletable = {
  readonly id: string;
  readonly text: string;
  readonly quoteAs?: string | undefined;
  readonly seq?: number | undefined;
  /** Every message a joined old reply is made of (./legacy-split), `seq` the first of them: Delete takes them all. */
  readonly seqs?: readonly number[] | undefined;
  /** How many pictures and files it carries: they are in the Library, and the confirm says they go. */
  readonly attached?: number | undefined;
};

/** Whether Delete is offered: the message is in your Sylo's record (a seq: not one still being sent or written, not a card), on a connection that takes it. */
export function canDelete(message: Pick<Deletable, "seq">, connected: boolean): boolean {
  return connected && message.seq !== undefined && Number.isSafeInteger(message.seq) && message.seq >= 1;
}

/** What the menu is asked to be asked: nothing, or the message to confirm deleting. */
type Ask = { readonly seq: number; readonly seqs?: readonly number[]; readonly words: ReturnType<typeof rememberedWords>; readonly attached?: number };

export const useDeleteAsk = create<{ ask: Ask | null }>(() => ({ ask: null }));

/** Delete was chosen: the confirm opens for this message. */
export function askDelete(message: Deletable): void {
  if (message.seq === undefined) return;
  useDeleteAsk.setState({
    ask: {
      seq: message.seq,
      ...(message.seqs && message.seqs.length > 1 ? { seqs: message.seqs } : {}),
      words: rememberedWords(message),
      ...(message.attached ? { attached: message.attached } : {}),
    },
  });
}

export function cancelDelete(): void {
  useDeleteAsk.setState({ ask: null });
}

/** Confirmed: the message is hidden here at once, remembered as deleted for the replies that quote it, and your Sylo is told (of every message a joined reply is made of). */
export function confirmDelete(send: (seq: number) => void, ask: Ask | null = useDeleteAsk.getState().ask): void {
  useDeleteAsk.setState({ ask: null });
  if (ask === null) return;
  useDeletedMessages.getState().remember(ask.words);
  for (const seq of ask.seqs ?? [ask.seq]) send(seq);
}

const ICON = { ios: "trash", android: "delete", web: "delete" } as SymbolViewProps["name"];

/** The menu's Delete: one red item, or none when the message can't be deleted. */
export function deleteItems(
  message: Deletable,
  connected: boolean,
): { readonly key: "delete"; readonly label: string; readonly icon: SymbolViewProps["name"]; readonly danger: true; readonly run: () => void }[] {
  if (!canDelete(message, connected)) return [];
  return [{ key: "delete" as const, label: t`Delete`, icon: ICON, danger: true as const, run: () => askDelete(message) }];
}
