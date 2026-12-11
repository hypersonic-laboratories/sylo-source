// "Forgotten later" under Sylo's end message of an import that was forgotten since (SPEC-4, C4): the message names its import (`message.source`), and the note is
// that import's own status word. Nothing reads a message id, a run id or a tag: the fixture's import resumed, so its run id is `import-<source>r1`, which no id
// parsing could map to the source.
import { CAPS_MINOR } from "@sylo/protocol/client/caps";
import { encodeServerFrame, OWN_SPEECH } from "@sylo/protocol/client/codec";
import type { ServerFrame } from "@sylo/protocol/client/frames";
import { ChatSession } from "@sylo/protocol/client/session";
import { describe, expect, test } from "vitest";

import type { ChatSnapshot } from "@/core/chat/store";
import { Thread } from "@/core/chat/thread";
import { FORGOTTEN, importSource, X25 } from "../../mepedia/imports/status.fixtures";
import { newMemo, threadItems } from "../thread-map";
import { forgottenLaterNote } from "./forgotten-later";
import { ImportReadings } from "./import-readings";

const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: string | URL, encoding: "utf8"): string };
const readFileSync = fs.readFileSync;

const SOURCE = "AAECAwQFBgcICQoLDA0ODw";
const RESUMED_RUN = `import-${SOURCE}r1`;
const AT = Date.UTC(2026, 10, 9, 12, 0, 0);

function snapshotOf(patch: Partial<ChatSnapshot> = {}): ChatSnapshot {
  return {
    items: [],
    documents: [],
    steps: [],
    deletedMessages: [],
    presence: undefined,
    runs: [],
    cards: [],
    settledCards: new Set(),
    answeredCards: new Map(),
    approvals: [],
    approvalReceipts: [],
    routineCards: [],
    confirmCards: [],
    signinAsks: [],
    routineReceipts: [],
    routines: undefined,
    routinesPausing: new Map(),
    routinesRenewing: new Set(),
    status: { kind: "connecting", attempt: 1 },
    isOpen: true,
    isOutdated: false,
    isReplying: false,
    notice: undefined,
    profile: undefined,
    appsRecord: undefined,
    hubStatus: undefined,
    prefsView: undefined,
    prefsHeld: undefined,
    erasing: [],
    erased: [],
    erasures: new Map(),
    historyLagging: false,
    history: {
      window: undefined,
      more: { before: false, after: false },
      exhausted: new Set(),
      opened: new Set(),
      holds: () => true,
      reading: false,
      connection: 1,
    },
    hasSynced: true,
    isRestored: false,
    isSynced: true,
    keepsThreads: true,
    isSyncHeld: false,
    threads: new Map(),
    threadChanges: new Map(),
    hosts: [],
    ...patch,
  };
}

/** Sylo's end message of an import, as the thread takes it from the wire: the message frame names the import it ends. */
function endMessage(frame: Record<string, unknown>) {
  const session = new ChatSession({ afterSeq: 0, now: () => AT, newId: () => "x" });
  const thread = new Thread(() => AT);
  const run = (sent: ServerFrame) => {
    const before = session.pending;
    thread.apply(session.received(encodeServerFrame(sent, OWN_SPEECH)).events, before);
  };
  run({ type: "welcome", minor: CAPS_MINOR, serverMinor: CAPS_MINOR, caps: ["import_status"], latestSeq: 0 } as ServerFrame);
  run({ type: "message", seq: 2, at: AT, from: "sylo", text: "All done!", messageId: "m-9", runId: RESUMED_RUN, ...frame } as ServerFrame);
  return thread.items(session.pending);
}

const rowOf = (items: ReturnType<typeof endMessage>) => {
  const snapshot = snapshotOf({ items });
  const row = threadItems(snapshot, newMemo(), AT + 10, null, undefined, undefined, false, undefined, undefined, {
    shown: null,
    canOpen: () => false,
  }).items.find((each) => each.kind === "assistant");
  return row?.kind === "assistant" ? row : undefined;
};

describe("the message names its import", () => {
  test("the row carries the source the message frame names, however the run that wrote it was called", () => {
    const row = rowOf(endMessage({ source: SOURCE }));
    expect(row?.importSource).toBe(SOURCE);
    // a run that resumed has an id no one could cut a source out of
    expect(RESUMED_RUN).not.toBe(`import-${SOURCE}`);
  });

  test("a message that ends no import carries none", () => {
    expect(rowOf(endMessage({}))?.importSource).toBeUndefined();
  });
});

describe("the note under it", () => {
  const readings = (statuses: Record<string, Parameters<typeof importSource>[0]>) => {
    const r = new ImportReadings({
      store: () => "s",
      listed: () => Object.keys(statuses).map((id) => importSource(statuses[id], { source: id })),
      ask: () => true,
      newId: () => "r",
    });
    r.hear({ kind: "sources" });
    return r;
  };

  test("is the forgotten import's own word, found by the message's source (F3b: a resumed run)", () => {
    const r = readings({ [SOURCE]: FORGOTTEN, OTHER: X25 });
    const row = rowOf(endMessage({ source: SOURCE }));
    expect(forgottenLaterNote(row?.importSource, r.later)).toBe(FORGOTTEN.later);
    expect(forgottenLaterNote(row?.importSource, r.later)).toBe("Forgotten later");
  });

  test("is under none of a kept import's, another import's, an unheld one's, or a message that ends no import", () => {
    const r = readings({ [SOURCE]: X25, OTHER: FORGOTTEN });
    expect(forgottenLaterNote(SOURCE, r.later)).toBeUndefined();
    expect(forgottenLaterNote("UNHELD", r.later)).toBeUndefined();
    expect(forgottenLaterNote(rowOf(endMessage({}))?.importSource, r.later)).toBeUndefined();
    // a message id or a run id is not a source: neither finds the note
    expect(forgottenLaterNote("m-9", r.later)).toBeUndefined();
    expect(forgottenLaterNote(RESUMED_RUN, r.later)).toBeUndefined();
    expect(forgottenLaterNote("import-OTHER", r.later)).toBeUndefined();
  });

  test("the chat row draws it from the message's source and from nothing else", () => {
    const row = readFileSync(new URL("../Messages.tsx", import.meta.url), "utf8");
    expect(row).toContain("useForgottenLater(turn?.importSource)");
    expect(row).toContain("<ForgottenLater note={forgottenLater} />");
    const note = readFileSync(new URL("./forgotten-later.ts", import.meta.url), "utf8");
    expect(note.replace(/^\/\/.*$/gmu, "")).not.toMatch(/import-|startsWith|slice|messageId|runId/u);
  });
});
