/**
 * Where a line your Sylo sent into a Remote session leads (capability `remote_by_sylo`): the message in the main chat that asked for it, or the task that did.
 * Only the work's own ids make a target: a chat message by its seq (and the side chat it is in), a task by its run. Nothing here reads the words, so no
 * words ever become an address.
 */
import { t } from "@lingui/core/macro";
import type { WorkSource } from "@sylo/protocol/client/work-source";
import type { Colors } from "@/design/tokens";

export type SyloSentTarget = { readonly kind: "message"; readonly seq: number; readonly thread?: string } | { readonly kind: "task"; readonly run: string };

/** What a tap on the bubble opens: the asking message when the work came from the chat, else the task when a task sent it, else nothing. */
export function syloSentTarget(from: WorkSource | undefined): SyloSentTarget | undefined {
  if (from === undefined) return undefined;
  if (from.app === "chat" && from.seq !== undefined) return { kind: "message", seq: from.seq, ...(from.thread === undefined ? {} : { thread: from.thread }) };
  if (from.run !== undefined) return { kind: "task", run: from.run };
  return undefined;
}

/** The line over the bubble: who sent it. `name` is what the person calls their Sylo, or "your Sylo". */
export function syloSentCaption(name: string): string {
  return t`From ${name}`;
}

/** What a screen reader says for the bubble: who sent it, then the words. */
export function syloSentLabel(name: string, words: string): string {
  return `${syloSentCaption(name)}: ${words}`;
}

/** Said after the label, only when the bubble opens something. */
export const SYLO_SENT_HINT = (): string => t`Opens the message that asked for it`;

/**
 * What the bubble is painted with, from the chat's own accent (so every chat colour follows): the wash for the fill, the faint line for its edge, and the accent's
 * text shade for the label (at least 4.5:1 on the wash over the surface, in light and dark, for every chat colour: ./SyloSentBubble.look.test).
 */
export function syloSentLook(colors: Colors): { readonly fill: string; readonly edge: string; readonly label: string } {
  return { fill: colors.accent.subtle, edge: colors.accent.border, label: colors.accent.text };
}
