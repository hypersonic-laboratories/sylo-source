/**
 * "Download your data" in a build with a backend: the whole account, assembled and opened on this device (src/core/export), as one
 * archive handed to the share sheet, or downloaded on the web. It outlives the page, as an export may take a while: leaving Data controls
 * doesn't stop it, and coming back shows how far it got.
 *
 *   liveDownload.start()     // reads the session as it is at the press: this device's source, the chat, the Unlock Log
 *   linkDownload()           // session/SessionBridge.tsx: empties what an export left, and stops one packing when the session ends
 *
 * What it reads at the press: the session's export source (this device, only on the session's account, with its backend token), what
 * your Sylo shows this device now (side chats' titles, reactions, routines, what it works on, the side chats being erased, the pictures of pages), and the
 * Unlock Log, read again and checked on this device first.
 */
import { t } from "@lingui/core/macro";
import { Platform } from "react-native";
import { exportDocumentsOf } from "@/core/export/documents";
import { type ExportAsk, ExportCore, type ExportSource, logLinesOf } from "@/core/export/export-core";
import { shownOf } from "@/core/export/shown";
import { deviceLabel } from "@/core/pairing/label";
import { useSession } from "@/session/session";
import { heldPictures } from "../../mepedia/pictures";
import { clearExports, exportFiles } from "./export-files";
import type { DownloadSource } from "./source";

export const liveExport = new ExportCore(exportFiles);

/** No session on the account: the export says this device can't read it, and makes nothing. */
const NO_SOURCE: ExportSource = { device: async () => undefined, target: { origin: "", backendToken: async () => "" } };

/** What one export reads, as the session is now. */
export function askNow(): ExportAsk {
  const { exports, chat, unlockLog, deletion } = useSession.getState();
  return {
    source: exports ?? NO_SOURCE,
    madeOn: { platform: Platform.OS, words: deviceLabel() },
    shown: () => (chat === undefined ? undefined : { ...shownOf(chat.getSnapshot()), pictures: heldPictures() }),
    documents: () => (chat === undefined ? undefined : exportDocumentsOf(chat)),
    // a pending deletion changes nothing (backend API, rule 117); once the purge is done there is nothing left to read
    deleted: () => deletion?.getSnapshot().status === "deleted",
    unlockLog: async () => {
      if (unlockLog === undefined) return t`This device couldn’t read your Unlock Log.`;
      await unlockLog.refresh();
      return logLinesOf(unlockLog.getSnapshot());
    },
  };
}

export const liveDownload: DownloadSource = {
  subscribe: liveExport.subscribe,
  getState: liveExport.getState,
  start: () => void liveExport.start(askNow()),
  cancel: () => liveExport.cancel(),
  settle: () => liveExport.settle(),
  reveal: () => liveExport.reveal(),
};

/**
 * For as long as a session's chat is linked: an export's file left in the cache (the app closed with the sheet up, or before Android's wait
 * was over) goes when a session starts and when it ends, and an export still packing at the end stops, so nothing outlasts the session
 * that made it by more than the app's next start. Returns the unlink.
 */
export function linkDownload(): () => void {
  clearExports();
  return () => {
    liveExport.cancel();
    clearExports();
  };
}
