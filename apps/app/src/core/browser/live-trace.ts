/**
 * One line per mark on the way back to a live view, for the phone harness and a person with logcat: `[live] <mark> run=<first six> t=<ms>`. Content-free: a mark
 * is a step's name (`view_open`, `view_refused:unavailable`, `first-frame`), never a page, a site or a task's words. Kept in release builds, as the peer
 * library's own lines are; the time is the phone's clock, which logcat's own timestamps agree with, so the native marks (`hostResume`, the video view's
 * first frame) and these lie on one line.
 */
export function liveTrace(mark: string, runId?: string, now: () => number = Date.now): void {
  // biome-ignore lint/suspicious/noConsole: the phone harness reads these from logcat
  console.info(`[live] ${mark}${runId === undefined ? "" : ` run=${runId.slice(0, 6)}`} t=${now()}`);
}

/** What the trace of the chat's connection needs of the chat. */
export interface TracedChat {
  getSnapshot(): { readonly status: { readonly kind: string }; readonly history: { readonly connection: number } };
  subscribe(listener: () => void): () => void;
}

/** Marks the chat's connection steps as they change: its status (`chat:connecting`, `chat:open` ...), and each `welcome` (the connection counter). Returns the way to stop. */
export function traceChat(chat: TracedChat, mark: (name: string) => void = liveTrace): () => void {
  let kind = chat.getSnapshot().status.kind;
  let welcomes = chat.getSnapshot().history.connection;
  return chat.subscribe(() => {
    const now = chat.getSnapshot();
    if (now.status.kind !== kind) {
      kind = now.status.kind;
      mark(`chat:${kind}`);
    }
    if (now.history.connection !== welcomes) {
      welcomes = now.history.connection;
      mark("welcome");
    }
  });
}
