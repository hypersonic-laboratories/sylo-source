/**
 * What an ask showed when it was answered, kept with its receipt (./kept.ts) and opened from it, read only (./AskPreviewSheet.tsx): the receipt
 * opens a preview of what Sylo sent.
 *
 *   askPreview(ask)                  // an approval, a Vault or Locked request, a confirm card: its head, rows and words
 *   openPreview(preview, receipt)    // a tap on a receipt
 *
 * - Plain strings, so a preview is kept sealed as it was answered and opens the same after a restart; its clay picture is kept by name
 *   (./preview-art.ts, apart from this file so the tests that read it in node never load an image).
 * - It shows what was asked and what you answered, never a way to answer again: an answered ask is settled.
 */
import { create } from "zustand";
import { onCacheWipe } from "@/core/cache/cache";
import type { Ask } from "../approval/ask";
import type { ReceiptMark } from "../cards/Receipt";
import type { AskPreview } from "./kept";

/** What an ask shows, as a preview: its head, where it acts, every row, and its words in full (an email's message, a fact, a command). */
export function askPreview(ask: Pick<Ask, "title" | "glyph" | "surface" | "site" | "rows" | "detail" | "draft">, art: string = ask.glyph): AskPreview {
  const lead = ask.surface ?? ask.site?.domain;
  const body = ask.detail ?? ask.draft?.text;
  return {
    title: ask.title,
    art,
    ...(lead === undefined ? {} : { lead }),
    rows: ask.rows.map((row) => ({ label: row.label, value: row.note ? `${row.value} (${row.note})` : row.value })),
    ...(body === undefined || body.trim() === "" ? {} : { body }),
  };
}

/** An ask's head alone, for what is kept of an ask whose rows and words must not outlive it (a Locked ask names what Locked hides). */
export function askHead(ask: Parameters<typeof askPreview>[0]): AskPreview {
  const { title, art, lead } = askPreview(ask);
  return { title, rows: [], ...(art === undefined ? {} : { art }), ...(lead === undefined ? {} : { lead }) };
}

/** The preview on show, with the receipt it was opened from. */
export type OpenPreview = { readonly preview: AskPreview; readonly mark: Exclude<ReceiptMark, "working">; readonly text: string; readonly at?: number };

export const usePreviewSheet = create<{ readonly open: OpenPreview | null }>(() => ({ open: null }));

export function openPreview(open: OpenPreview): void {
  usePreviewSheet.setState({ open });
}

export function closePreview(): void {
  usePreviewSheet.setState({ open: null });
}

// a sign-out (or another account here) closes a preview left open: the next person never sees the last one's words
onCacheWipe(closePreview);
