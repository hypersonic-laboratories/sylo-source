/**
 * The documents of the sample-data build (EXPO_PUBLIC_SYLO_MOCK=1): the samples (mock/cards/documents.ts) answering the same asks a
 * signed-in build makes of your Sylo (./source.ts). Nothing here is reachable from a signed-in build.
 *
 * Dev (headless): `sampleDev` makes the next opens slow (the loading state) or fail once (the failed state with Try again).
 */
import { create } from "zustand";

import { useChat } from "@/features/chat/store";
import { GONE_ID, SAMPLE_BODIES, SAMPLE_REFS } from "@/mock/cards/documents";
import { SAMPLE_PICTURE_BODIES } from "@/mock/cards/pictures";

import type { ArtifactSource } from "./source";
import type { BodyAnswer } from "./wire";

type Sample = {
  /** Ids deleted here: they answer "not_found", as the backend does once it has forgotten them. */
  deleted: ReadonlySet<string>;
  /** Ms a body takes to arrive; 0 is the usual few hundred. */
  slow: number;
  /** Ids whose next ask is refused (and the one after it is not). */
  failOnce: ReadonlySet<string>;
  /** Ids kept (Save to Library) in the wire's sense. */
  kept: ReadonlySet<string>;
};

export const useSampleDocs = create<Sample>()(() => ({ deleted: new Set(), slow: 0, failOnce: new Set(), kept: new Set() }));

export const sampleDev = {
  slow: (ms: number) => useSampleDocs.setState({ slow: ms }),
  failOnce: (id: string) => useSampleDocs.setState((s) => ({ failOnce: new Set(s.failOnce).add(id) })),
};

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** A body a chat card carries inline (the letter), else the sample bodies. */
function bodyOf(id: string): string | undefined {
  for (const it of useChat.getState().items) {
    const found = it.kind === "assistant" ? it.artifacts?.find((a) => a.artifact.id === id) : undefined;
    if (found?.artifact.kind === "document" && found.artifact.body !== undefined) return found.artifact.body;
  }
  return SAMPLE_BODIES[id] ?? SAMPLE_PICTURE_BODIES[id];
}

export const sampleSource: ArtifactSource = {
  listed: () => Object.values(SAMPLE_REFS),
  library: () => Promise.resolve(Object.values(SAMPLE_REFS)),
  async body(id, have): Promise<BodyAnswer> {
    const s = useSampleDocs.getState();
    await wait(s.slow || 280);
    if (s.failOnce.has(id)) {
      const next = new Set(s.failOnce);
      next.delete(id);
      useSampleDocs.setState({ failOnce: next });
      return { kind: "refused", code: "unavailable" };
    }
    const text = bodyOf(id);
    if (s.deleted.has(id) || id === GONE_ID || text === undefined) return { kind: "refused", code: "not_found" };
    const version = Object.values(SAMPLE_REFS).find((r) => r.id === id)?.version ?? 1;
    return have === version ? { kind: "unchanged", version } : { kind: "text", version, text };
  },
  remove(id) {
    useSampleDocs.setState((s) => ({ deleted: new Set(s.deleted).add(id) }));
    return Promise.resolve(true);
  },
  keep(id, kept) {
    useSampleDocs.setState((s) => {
      const next = new Set(s.kept);
      if (kept) next.add(id);
      else next.delete(id);
      return { kept: next };
    });
    return Promise.resolve(true);
  },
  // the samples have no connection to come back
  onOpen: () => () => undefined,
};
