/**
 * The app's one paste desk over the live chat and the import engine, and the look every send from the composer goes through first.
 *
 *   const unlink = linkPaste(chat);   // features/chat/link.ts, for as long as the chat is linked
 *   pasteDesk                         // the strip over the composer and the import bubble read and press it (./PasteStrip, ./ImportBubble)
 *   importDesk, importReadings        // a paste going to your Sylo as a source, and how the reading of each stands (./import-desk, ./import-readings)
 */

import type { ChatStore as CoreChat } from "@/core/chat/store";
import { appLog } from "@/core/diagnostics/app-log";
import { newId } from "@/core/platform/random";

import { assistantOpened } from "../../mepedia/assistant-apps";
import { ASSISTANTS, type ImportFrom } from "../../mepedia/assistants";
import { liveNoted } from "../../mepedia/noted/live-link";
import { liveChat, screenSends, sendLive } from "../live-chat";
import { useRunAim } from "../run-aim";
import { useChat } from "../store";
import { importCardShown } from "./context";
import { ImportDesk } from "./import-desk";
import { ImportReadings } from "./import-readings";
import { originOf } from "./import-words";
import { PasteDesk } from "./paste-desk";

/** Dev states of the sample-data build stand in for what a phone would say (`?paste=…`): never set in a build with a backend. `imports` stands in for the session that sends a paste as a source (./dev-source). */
export const pasteDev: {
  context?: { importCardShown?: boolean; assistantOpenedAt?: number; assistant?: ImportFrom };
  imports?: (importId: string, paste: { text: string }) => boolean;
  /** Whether the pretend connection says `history_import`: "yes" or "no" (the full history held until the Sylo is updated). Unset: it does. */
  history?: "yes" | "no";
} = {};

/** A paste on its way to your Sylo as a source, from the chat's composer or the Import screen. */
export const importDesk = new ImportDesk({
  step: (step, counts) => appLog.record("import.step", { step, ...counts }),
  now: () => Date.now(),
  newId,
  thread: () => liveChat()?.thread ?? null,
  takes: () => (__DEV__ && pasteDev.imports !== undefined) || liveChat()?.chat.takesImports === true,
  holding: () => importReadings.holding(),
  takesHistory: () => (__DEV__ && pasteDev.imports !== undefined && pasteDev.history !== "no") || liveChat()?.chat.takesHistoryImport === true,
  takesHistoryReplies: () => liveChat()?.chat.takesHistoryReplies === true,
  connecting: () => {
    const chat = liveChat()?.chat;
    return chat !== undefined && !chat.getSnapshot().isOpen;
  },
  wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  send: (importId, paste) =>
    __DEV__ && pasteDev.imports !== undefined ? pasteDev.imports(importId, paste) : liveChat()?.chat.importPaste(importId, paste) === true,
});

/** How the reading of each import source stands. */
export const importReadings = new ImportReadings({
  store: () => liveChat()?.chat.sources.store,
  listed: () => liveChat()?.chat.sources.sources ?? [],
  ask: (requestId, source, store) => {
    const chat = liveChat()?.chat;
    if (chat === undefined || !chat.takesSources) return false;
    chat.getSource(requestId, source, store);
    return true;
  },
  newId,
});

export const pasteDesk = new PasteDesk({
  now: () => Date.now(),
  thread: () => liveChat()?.thread ?? null,
  bringIn: (reading, from) => liveNoted.bringInPasted(reading, ASSISTANTS[from].word),
  undoImport: (batch, done) => liveNoted.undoImport(batch, done),
  send: (text) => sendLive(text),
  asSource: {
    takes: () => importDesk.takes(),
    start: (text, from, recognised) => importDesk.start(text, originOf(from), recognised, "chat"),
  },
  context: () => {
    const opened = assistantOpened();
    return {
      importCardShown: importCardShown(useChat.getState().items),
      ...(opened === undefined ? {} : { assistantOpenedAt: opened.at, assistant: opened.from }),
      ...(__DEV__ ? pasteDev.context : null),
    };
  },
});

export function linkPaste(chat: CoreChat): () => void {
  pasteDesk.reset();
  importDesk.reset();
  importReadings.reset();
  const unhear = chat.onSources((event) => {
    if (event.kind === "source_import_result") importDesk.hear(event);
    else importReadings.hear(event);
  });
  const unscreen = screenSends((text) => {
    // a message aimed at a run is that run's, whatever it holds
    if (useRunAim.getState().aim !== null) return "send";
    const taken = pasteDesk.take(text);
    return taken.kind === "message" ? "send" : taken.kind;
  });
  return () => {
    unscreen();
    unhear();
    pasteDesk.reset();
    importDesk.reset();
    importReadings.reset();
  };
}
