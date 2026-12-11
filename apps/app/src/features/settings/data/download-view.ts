/**
 * What "Download your data" says on Data controls, worked out from where its export stands: the row's line, its one action, and whether
 * the action waits. Plain functions, so every sentence can be read here and checked without a screen.
 *
 *   const view = downloadView(state, { web });
 *   view.line      // "Packing your data… 1,240 of about 3,000 records"
 *   view.action    // { label: "Cancel", kind: "cancel" } while it packs; "Download" (web) or "Export" otherwise
 *
 * WHAT THESE WORDS MAY SAY: the file is everything in the account, made on this device, and not encrypted; how far packing has got; what
 * became of the file. Never that anything was sent anywhere but where the person put it, and never a number this device didn't count.
 */

import { t } from "@lingui/core/macro";
import type { ExportState } from "@/core/export/export-core";
import { count } from "@/i18n/format";

export type DownloadAction = { label: string; kind: "start" | "cancel"; hint: string; busy: boolean; disabled: boolean };

export type DownloadView = {
  title: string;
  line: string;
  action: DownloadAction;
  /** Once the desktop app has said where the file went: the one more action, which shows it in the file manager. */
  reveal?: { label: string; hint: string };
  /** Said to a screen reader as it changes: the progress and what became of the file. */
  live: boolean;
};

function progressWords(state: Extract<ExportState, { status: "packing" }>): string {
  const { progress, cancelling } = state;
  if (cancelling) return t`Stopping…`;
  if (progress.phase === "writing") {
    const written = count(progress.written);
    const kept = count(progress.kept);
    return t`Writing your conversation… ${written} of ${kept} messages`;
  }
  if (progress.records === 0) return t`Packing your data…`;
  const records = count(progress.records);
  if (progress.about !== undefined && progress.about >= progress.records) {
    const about = count(progress.about);
    return t`Packing your data… ${records} of about ${about} records`;
  }
  return t`Packing your data… ${records} records so far`;
}

function failedWords(state: Extract<ExportState, { status: "failed" }>): string {
  if (state.code === "no_device") return t`This device can’t read your account just now. Nothing was made.`;
  if (state.code === "AccountDeleted") return t`This account was deleted. There’s nothing left to download, and nothing was kept.`;
  if (state.code === "TokenRefused") return t`Your account’s sign-in was refused, so nothing was made. Sign in again, then try again.`;
  if (state.code === "HistoryLagging") return t`Your Sylo is still saving your history. Nothing was made. Try again in a few minutes.`;
  if (state.code === "HistoryUnknown") return t`Your Sylo isn’t connected yet. Nothing was made. Try again once it is.`;
  if (state.code === "ErasedWhilePacking") return t`A side chat was erased while your data was being packed. Nothing was kept. Try again.`;
  const reached = state.reached;
  if (reached === undefined || reached.records === 0) return t`Your data couldn’t be packed. Nothing was kept. Check your connection and try again.`;
  const records = count(reached.records);
  if (reached.about === undefined) return t`It stopped after ${records} records. Nothing was kept. Check your connection and try again.`;
  const about = count(reached.about);
  return t`It stopped after ${records} of about ${about} records. Nothing was kept. Check your connection and try again.`;
}

function doneWords(state: Extract<ExportState, { status: "done" }>, web: boolean): string {
  const { how, saved } = state;
  switch (how) {
    case "downloaded":
      if (saved !== undefined) {
        const file = saved.name;
        if (saved.folder === "") return t`Saved to your computer as ${file}. The file isn’t encrypted: keep it somewhere safe.`;
        const folder = saved.folder;
        return t`Saved to ${folder} as ${file}. The file isn’t encrypted: keep it somewhere safe.`;
      }
      return t`Downloaded. The file isn’t encrypted: keep it somewhere safe.`;
    case "shared":
      return web ? t`Shared. The file isn’t encrypted: keep it somewhere safe.` : t`Exported. The file isn’t encrypted: keep it somewhere safe.`;
    case "offered":
      return t`Handed to the app you picked. The file isn’t encrypted: keep it somewhere safe.`;
    case "dismissed":
      return t`Nothing was saved, and the file is gone from this device.`;
  }
}

function revealWords(saved: { readonly name: string; readonly manager: string }): { label: string; hint: string } {
  const { name, manager } = saved;
  return {
    label: t`Show in ${manager}`,
    hint: manager === "Finder" ? t`Shows ${name} in Finder` : t`Shows ${name} in its folder`,
  };
}

export function downloadView(state: ExportState, { web }: { web: boolean }): DownloadView {
  const start: DownloadAction = {
    label: web ? t`Download` : t`Export`,
    kind: "start",
    hint: web
      ? t`Packs everything in your account on this device and downloads it`
      : t`Packs everything in your account on this device and opens the share sheet`,
    busy: false,
    disabled: false,
  };
  const title = t`Download your data`;
  switch (state.status) {
    case "idle":
      return { title, line: t`Your whole account, as one file made on this device`, action: start, live: false };
    case "packing":
      return {
        title,
        line: progressWords(state),
        action: { label: t`Cancel`, kind: "cancel", hint: t`Stops packing. Nothing is kept`, busy: false, disabled: state.cancelling },
        live: true,
      };
    case "handing":
      return { title, line: web ? t`Downloading…` : t`Opening the share sheet…`, action: { ...start, busy: true, disabled: true }, live: true };
    case "done":
      return {
        title,
        line: doneWords(state, web),
        action: start,
        live: true,
        ...(state.saved === undefined ? {} : { reveal: revealWords(state.saved) }),
      };
    case "cancelled":
      return { title, line: t`Stopped. Nothing was kept.`, action: start, live: true };
    case "failed":
      return { title, line: failedWords(state), action: start, live: true };
  }
}
