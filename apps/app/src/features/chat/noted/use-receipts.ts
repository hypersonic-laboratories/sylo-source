/**
 * The receipts under a reply, and what pressing one does: the one place that knows there are two kinds.
 *
 *   a reply of the live chat      `turn.noted`: what your Sylo noted, changed or forgot in it (./live), in the words ./words gives, with
 *                                 Remove, Undo and Put back carried out by the app's live holder (./live-link)
 *   a turn of the sample chat     `turn.kept`: the sample's "Added to Mepedia" (./sample), with Undo and View on the sample stores
 *
 *   const receipts = useReceipts(turn);   // [{ id, view, act, open }], in the order they came
 *
 * A live receipt's subject opens its page on the live globe: `/mepedia/<id>`, the id the pages source gives that subject (./subjects
 * `subjectHref`, keyed with this device's key as every page id is). A page no note makes any more (forgotten, renamed) is the page
 * route's to say: "This page isn't here anymore", with the way back to Mepedia.
 *
 * Which shows is the reply's own data, never the build: the live chat's mirror is the only thing that writes `noted`, and only the
 * sample chat's scripted turns write `kept`. The noted one has its switch in the release cut (`memoryReceipts`).
 */

import { useLingui } from "@lingui/react";
import { type Href, router } from "expo-router";
import { useMemo } from "react";

import { TASKS_ROUTE } from "@/core/notifications/notice-link";
import { livePageId, livePages } from "@/features/mepedia/noted/live-link";
import { useRevealed } from "@/features/mepedia/noted/use-revealed";
import { usePages } from "@/features/mepedia/pages/use-pages";
import { openYourSylo } from "@/features/sylo/open";
import { liveTodos } from "@/features/things/live-todos-link";
import { deviceZone } from "@/features/things/reminders";
import { RELEASE } from "@/release";
import { useAgentName } from "@/state/onboarding";
import { sampleTaskCardOps } from "../live-chat";
import { type AssistantItem, useChat } from "../store";
import { detailReceiptView } from "./detail-words";
import { liveReceipts } from "./live-link";
import { livePageReceipts } from "./page-receipts-link";
import { pageReceiptView } from "./page-words";
import { personNameNow } from "./person-name";
import type { ReceiptActs, ReceiptOpens, ReceiptView } from "./receipt";
import { sampleView } from "./sample";
import { subjectHref, subjectOpens } from "./subjects";
import { todoReceiptView } from "./todo-words";
import { receiptView } from "./words";

export type TurnReceipt = { id: string; view: ReceiptView; act: ReceiptActs; open: ReceiptOpens; show: () => void };

/** A subject's page, opened from a receipt: by the page's id alone, never its name. */
const openSubject: ReceiptOpens = (chip) => {
  if (chip.opens) router.navigate(subjectHref(chip.name, livePageId, personNameNow()) as Href);
};

/** The detail a receipt names, in the editor Personal Info opens on it (a detail deleted since says so there). */
const detailHref = (detail: string): Href => ({ pathname: "/settings/detail", params: { id: detail } }) as Href;

/** The sample chat's receipt names no subject: its line is on your own page, which is no subject's. */
const opensNothing: ReceiptOpens = () => undefined;
const nothing = () => undefined;

/** Whether a reply has a receipt to show in this build. */
export function hasReceipts(turn: AssistantItem): boolean {
  return (
    (RELEASE.chat.memoryReceipts && (!!turn.noted?.length || !!turn.paged?.length)) || !!turn.detailed?.length || !!turn.todoed?.length || !!turn.kept?.say
  );
}

export function useReceipts(turn: AssistantItem): TurnReceipt[] {
  const name = useAgentName();
  // the words are worked out here, so they are worked out again when the language changes
  const { locale } = useLingui().i18n;
  // a sensitive note is hidden in the thread as it is in Mepedia: the same shown set, emptied when the app leaves the foreground
  const { shown, reveal } = useRevealed();
  const { id, noted, paged, detailed, todoed, kept } = turn;
  // a chip opens only a page the derived pages list holds (undefined while that list is still being read)
  const { pages, loading } = usePages(livePages);
  // Undo is offered only where it is a silent op: a connection that does not speak `task_card_ops` has no way to take a to-do off that sends no message
  const canUndo = liveTodos.canRemove() || sampleTaskCardOps();
  const pageIds = useMemo(() => (loading ? undefined : new Set(pages.map((page) => page.id))), [pages, loading]);
  return useMemo(() => {
    const receipts: TurnReceipt[] = [];
    if (RELEASE.chat.memoryReceipts) {
      for (const receipt of noted ?? []) {
        receipts.push({
          id: receipt.id,
          view: receiptView(receipt, name, receipt.sensitive !== undefined && shown.has(receipt.sensitive.note), (subject) =>
            subjectOpens(subject, pageIds, livePageId, personNameNow()),
          ),
          act: (key) => {
            // the holder carries out each way back, and checks it against the receipt as it stands
            if (key !== "view") liveReceipts.act(receipt.id, key);
          },
          open: openSubject,
          show: () => {
            if (receipt.sensitive !== undefined) reveal(receipt.sensitive.note);
          },
        });
      }
    }
    if (RELEASE.chat.memoryReceipts) {
      // a page your Sylo made, wrote or forgot: Open goes to the page by its id alone, and Remove this article is the holder's to carry out
      for (const receipt of paged ?? []) {
        receipts.push({
          id: receipt.id,
          view: pageReceiptView(receipt, name),
          act: (key) => {
            if (key === "remove") livePageReceipts.act(receipt.id);
            else if (key === "view" && receipt.address === "person/you") router.navigate("/mepedia/you" as Href);
            else if (key === "view" && receipt.title !== undefined) router.navigate(subjectHref(receipt.title, livePageId) as Href);
          },
          open: opensNothing,
          show: nothing,
        });
      }
    }
    // a detail your Sylo kept: the only thing in the chat that says so, whatever the release cut says of the memory receipts; Open lands on it
    for (const receipt of detailed ?? []) {
      receipts.push({
        id: receipt.id,
        view: detailReceiptView(receipt),
        act: (key) => {
          if (key === "view") router.navigate(detailHref(receipt.detail));
        },
        open: opensNothing,
        show: nothing,
      });
    }
    // a to-do or reminder the server saved, and the list when it was shown: the only thing in the chat that says what was saved, whatever the reply says
    for (const receipt of todoed ?? []) {
      receipts.push({
        id: receipt.id,
        view: canUndo ? todoReceiptView(receipt, Date.now(), deviceZone()) : { ...todoReceiptView(receipt, Date.now(), deviceZone()), acts: [] },
        act: (key) => {
          if (key === "view") router.navigate(TASKS_ROUTE as Href);
          // Undo is a silent op naming the to-do (capability `task_card_ops`): no message is sent and no words are read
          else if (key === "undo" && receipt.kind === "todo") liveTodos.remove(receipt.target);
        },
        open: opensNothing,
        show: nothing,
      });
    }
    if (kept?.say) {
      receipts.push({
        id: `kept:${id}`,
        view: sampleView(kept, name),
        act: (key) => {
          if (key === "undo") useChat.getState().unkeep(id);
          // View lands on what was kept: the way in Your ways, the line opened on your page
          else if (key === "view" && kept.place === "ways") openYourSylo({ section: "ways", way: kept.id });
          else if (key === "view") router.navigate(`/mepedia/${kept.pageId}?open=${kept.id}`);
        },
        open: opensNothing,
        show: nothing,
      });
    }
    return receipts;
  }, [id, noted, paged, detailed, todoed, kept, name, shown, reveal, locale, pageIds, canUndo]);
}
