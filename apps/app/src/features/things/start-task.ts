/**
 * Starting a task is a message, not a form: Tasks' + puts the start of one in Chat's composer, focused, and sends nothing. The person
 * finishes it in their own words (./handoff.ts).
 */
import { t } from "@lingui/core/macro";
import type { TabAction } from "@/nav/TabAction";

import { openInChat } from "./handoff";

export const startTaskDraft = () => t`I want to start a task: `;

export const startTask = (): TabAction => ({
  label: t`Start a task`,
  hint: t`Opens Chat with the start of a message. Nothing is sent.`,
  onPress: () => openInChat(startTaskDraft()),
});
