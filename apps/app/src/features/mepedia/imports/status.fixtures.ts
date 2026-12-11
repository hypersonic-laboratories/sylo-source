// An import's status as the server says it, for the tests of the screens that draw it (SPEC-4). The words and numbers are what the edge's status desk writes
// for the shapes the owner measured: X (25 facts), X after Y archived two of its facts (23), a repeat, Y (an overlap with a quiet line), a forgotten import, an import
// whose messages were all in a forgotten one, a forget on its way, and a stop for want of the allowance with messages left. The tests never rebuild these words:
// a screen is right when it draws exactly what is here.
import type { ListedSource } from "@sylo/protocol/client/frames";

import type { WireStatus } from "./status-view";

export const NOW = Date.UTC(2026, 10, 9, 12, 0, 0);
export const BEGAN = NOW - 49 * 60_000;
export const ENDED = BEGAN + 36_000;

const TITLE = "Imported your ChatGPT history";
const reading = { began: BEGAN, ended: ENDED } as const;

/** X, 25 facts. */
export const X25: WireStatus = {
  phase: "brought",
  title: TITLE,
  line: "25 new facts",
  counts: { facts: 25, again: 0, messages: 40, read: 40, fresh: 40, known: 0, knownGone: 0 },
  reading,
};

/** X after Y archived two of its facts: the same import, 23. */
export const X23: WireStatus = { ...X25, line: "23 new facts", counts: { ...X25.counts, facts: 23 } };

/** Y, an overlap: 15 of its 23 messages were brought in before; 8 new, 8 facts. */
export const Y8: WireStatus = {
  phase: "brought",
  title: TITLE,
  line: "8 new facts",
  detail: "15 of these 23 messages you brought in on Nov 9 were not read again.",
  counts: { facts: 8, again: 2, messages: 23, read: 23, fresh: 8, known: 15, knownGone: 0 },
  reading: { began: ENDED + 60_000, ended: ENDED + 100_000 },
};

/** X as an older server still says it: the same facts, and the page members it sent before the record stopped counting pages. Nothing draws them. */
export const OLD_SERVER: WireStatus = { ...X25, counts: { ...X25.counts, pagesNew: 9, pagesUpdated: 3 } };

/** R, the same history again: nothing was read. */
export const REPEAT: WireStatus = {
  phase: "nothing_new",
  title: TITLE,
  line: "Nothing new. You brought in these 20 messages on Nov 8.",
  counts: { facts: 0, again: 0, messages: 20, read: 20, fresh: 0, known: 20, knownGone: 0 },
  reading,
};

/** Every message was in an import since forgotten. */
export const IN_FORGOTTEN: WireStatus = {
  phase: "in_forgotten",
  title: TITLE,
  line: "Nothing kept. These 20 messages were in an import you forgot.",
  counts: { facts: 0, again: 0, messages: 20, read: 20, fresh: 0, known: 20, knownGone: 20 },
  reading,
};

/** A forgotten import: the tombstone's words, no counts, hushed. */
export const FORGOTTEN: WireStatus = {
  phase: "forgotten",
  title: TITLE,
  line: "Forgotten. Nothing from it is kept.",
  later: "Forgotten later",
  quiet: true,
  reading,
};

/** A forget on its way: its words and nothing else. */
export const FORGETTING: WireStatus = { phase: "forgetting", title: "Forgetting…", line: "Forgetting…", quiet: true, reading };

/** Stopped for want of the allowance with messages left: Carry on. */
export const STOPPED_CARRY: WireStatus = {
  phase: "stopped",
  title: "Imported part of it",
  line: "Read as far as March 2024: this import used up its allowance",
  counts: { messages: 400, read: 150, fresh: 400, known: 0, knownGone: 0 },
  carryOn: true,
  reading: { began: BEGAN },
};

/** Reading, with the messages brought in before as its quiet line. */
export const READING: WireStatus = {
  phase: "reading",
  title: "Importing your ChatGPT history",
  line: "Reading October 2024 · 0 of 8 new messages",
  detail: "15 you brought in on Nov 9",
  counts: { messages: 23, read: 15, fresh: 8, known: 15, knownGone: 0 },
  reading: { began: BEGAN },
};

/** Stopped by the person: no Carry on. */
export const STOPPED_PERSON: WireStatus = { phase: "stopped", title: "Import stopped", line: "Stopped reading", reading };

export const NOT_ABOUT_YOU: WireStatus = {
  phase: "not_about_you",
  title: "Imported from ChatGPT",
  line: "Nothing here was about you",
  counts: { facts: 0, again: 0 },
  reading,
};

type History = NonNullable<NonNullable<ListedSource["extraction"]>["history"]>;
export const history = (over: Partial<History> = {}): History => ({ phase: "done", from: "2024-03-01", to: "2024-09-30", messages: 23, read: 23, ...over });

/** An import source, with the status the server says of it. */
export const importSource = (status: WireStatus | undefined, over: Partial<ListedSource> = {}): ListedSource =>
  ({
    source: "AAECAwQFBgcICQoLDA0ODw",
    kind: "import",
    at: NOW,
    version: 1,
    state: status?.phase === "forgotten" ? "forgotten" : "kept",
    ...(status?.phase === "forgotten" ? { deletedAt: NOW } : {}),
    from: "chatgpt",
    // the facts that cite it: what it made and what it only said again (the server's `source.facts`)
    facts: (status?.counts?.facts ?? 0) + (status?.counts?.again ?? 0),
    extraction: {
      state: status?.phase === "reading" || status?.phase === "paused" || status?.phase === "forgetting" ? "reading" : "done",
      chunks: 4,
      done: 4,
      facts: 0,
      same: 0,
      leftOut: 0,
      dropped: 0,
      skipped: { not_about_you: 0, instruction: 0, question: 0, chatter: 0 },
      history: history(),
    },
    ...(status === undefined ? {} : { status }),
    ...over,
  }) as ListedSource;
