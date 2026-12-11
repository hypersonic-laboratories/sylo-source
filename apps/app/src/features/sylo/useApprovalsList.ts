/**
 * Which approvals Your Sylo's list shows: your Sylo's real ones, from the chat (src/core's `useApprovalCards`), or, in the sample-data
 * build with no chat, the sample story's (./approvals.ts). The tab never asks which.
 *
 *   const list = useApprovalsList(now);   // { waiting, answered, state, note }
 */

import { t } from "@lingui/core/macro";
import { useMemo, useSyncExternalStore } from "react";
import { MOCK } from "@/api";
import { useApprovalCards } from "@/core/chat/approval-cards";
import { useApprovalsChat } from "@/features/chat/approval/source";
import { useChat } from "@/features/chat/store";
import { useSideChats } from "@/features/sidechats/store";
import { useThings } from "@/features/things/store";
import { short } from "@/features/things/time";
import { approvals } from "./approvals";
import { type ApprovalRow, type ApprovalsList, liveApprovalsList } from "./approvals-list";
import { kindFor } from "./kinds";
import { leaveTo } from "./parts";

const NO_STORE = (): (() => void) => () => undefined;

/** To the chat a card waits in: that side chat (or the main one) comes on screen, then Chat. One that isn't in your list waits wherever you are. */
function openChat(thread: string | null) {
  const chats = useSideChats.getState();
  if (thread === null || chats.threads.some((t) => t.id === thread)) chats.open(thread);
  leaveTo("/chat");
}

function metaWords(waits: boolean, status: string, when: string): string {
  if (waits) return t`Asked ${when}`;
  return status === "approved" ? t`Approved · ${when}` : t`Not now · ${when}`;
}

export function useApprovalsList(now: number): ApprovalsList {
  const chat = useApprovalsChat();
  const { approvals: open, receipts } = useApprovalCards(chat);
  const isOpen = useSyncExternalStore(chat?.subscribe ?? NO_STORE, () => chat?.getSnapshot().isOpen ?? false);
  const hasSynced = useSyncExternalStore(chat?.subscribe ?? NO_STORE, () => chat?.getSnapshot().hasSynced ?? false);
  const things = useThings((s) => s.things);
  const items = useChat((s) => s.items);
  const sample = MOCK && chat === undefined;
  return useMemo((): ApprovalsList => {
    if (!sample) return liveApprovalsList({ approvals: open, receipts, now, isOpen, hasSynced, open: openChat });
    const told = approvals(things, items, now);
    const row = (a: (typeof told.waiting)[number], waits: boolean): ApprovalRow => ({
      id: a.id,
      title: a.title,
      line: a.detail,
      meta: metaWords(waits, a.status, short(a.at, now)),
      // its kind's glyph (the thing it's for helps: "Move your cleaning" is the dentist's), else the site's letter
      leading: { kind: kindFor({ title: a.title, about: things.find((t) => t.id === a.thingId)?.title, site: a.site }), site: a.site, glyph: "other" },
      open: () => leaveTo(a.thingId ? `/things/${a.thingId}` : "/chat"),
      hint: a.thingId
        ? waits
          ? t`Opens it in Tasks, where you can answer`
          : t`Opens it in Tasks`
        : waits
          ? t`Opens Chat, where you can answer`
          : t`Opens Chat`,
    });
    return { waiting: told.waiting.map((a) => row(a, true)), answered: told.history.map((a) => row(a, false)), state: "ready" };
  }, [sample, open, receipts, now, isOpen, hasSynced, things, items]);
}
