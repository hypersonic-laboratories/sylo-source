/**
 * Dev states for the line under the conversation for a download just kept (/chat?state=saved-download), without signing in. A pretend chat
 * stands in for the live one and says one `file` frame a moment after the chat shows, as your Sylo does when a download is stored.
 *
 *   saved-download   one download   ·   saved-downloads   three at once (the newest three stand)   ·   saved-long   a name too long for the line
 */
import type { FileRef } from "@sylo/protocol/client/files";

import type { ChatStore, FilesEvent } from "@/core/chat/store";
import { ev, stream } from "@/mock/build";

import { useStandInChat } from "../approval/source";
import type { DevContext, DevStates } from "./types";

const SAID = "Done. I saved the invoice you asked for.";

const download = (id: string, name: string): FileRef => ({
  id,
  name,
  media: "application/pdf",
  size: 120_000,
  sha256: "A".repeat(43),
  source: { kind: "download", origin: "https://billing.example.com" },
  at: new Date().toISOString(),
  waiting: false,
  words: true,
});

function stage(ctx: DevContext, files: readonly FileRef[]) {
  const words = stream(300, SAID, 61);
  ctx.seed({
    id: "saved-dev",
    prompt: "Download my October invoice.",
    events: [ev(0, { type: "turn.started", trigger: "message" }), ...words.events, ev(words.end + 200, { type: "turn.completed" })],
  });
  const listeners = new Set<(event: FilesEvent) => void>();
  const snapshot = {
    approvals: [],
    approvalReceipts: [],
    routineCards: [],
    confirmCards: [],
    status: { kind: "connecting", attempt: 0 },
    isOpen: true,
    hasSynced: true,
  };
  const chat = {
    subscribe: () => () => undefined,
    getSnapshot: () => snapshot,
    confirmCards: new Map(),
    onFiles: (listener: (event: FilesEvent) => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  } as unknown as ChatStore;
  useStandInChat.setState({ chat });
  files.forEach((file, i) =>
    setTimeout(
      () => {
        for (const listener of listeners) listener({ kind: "file", file } as FilesEvent);
      },
      (900 + i * 400) / ctx.pace,
    ),
  );
}

export const DEV: DevStates = {
  "saved-download": (ctx) => stage(ctx, [download("fSavedAAAAAAAAAAAAAAA1", "October invoice.pdf")]),
  "saved-downloads": (ctx) =>
    stage(ctx, [
      download("fSavedAAAAAAAAAAAAAAA1", "October invoice.pdf"),
      download("fSavedAAAAAAAAAAAAAAA2", "Receipt 4821.pdf"),
      download("fSavedAAAAAAAAAAAAAAA3", "Boarding pass.pdf"),
    ]),
  "saved-long": (ctx) => stage(ctx, [download("fSavedAAAAAAAAAAAAAAA1", "Statement of account for the period ending October 2026, signed copy.pdf")]),
};
