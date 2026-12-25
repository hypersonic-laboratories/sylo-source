/**
 * Where the reader gets a document's words and what it can do to the document: one reader, two sources. A signed-in build asks your Sylo
 * (./live.ts); the sample-data build answers from samples (./sample.ts, speaking the same frames). The choice is made here, once, so no
 * component asks which build it is in. `MOCK` is never true in a shipped app (api/config.ts), so nothing sample is reachable there.
 *
 *   const answer = await artifactSource.body(id, have);   // artifact_get: the whole body, or "unchanged" when `have` is the latest
 *   await artifactSource.remove(id);                        // a Move to Trash (doc_trash), else artifact_delete: the Undo window is the app's, so call it after it
 *   await artifactSource.keep(id, true);                    // artifact_keep: Save to Library
 *   const stop = artifactSource.onOpen(retry);              // the connection is back: ask again for what couldn't be had
 */
import { MOCK } from "@/api";

import { liveSource } from "./live";
import type { ArtifactRef, BodyAnswer } from "./wire";

export type ArtifactSource = {
  /** The person's documents as last listed (artifacts_list), for opening one that no chat card holds (from a task, from the Library). */
  listed: () => ArtifactRef[];
  /** Reads the whole library (artifacts_list, following `next`), for a document no card in this chat holds. Empty when it cannot be read. */
  library: () => Promise<ArtifactRef[]>;
  body: (id: string, have?: number) => Promise<BodyAnswer>;
  remove: (id: string) => Promise<boolean>;
  keep: (id: string, kept: boolean) => Promise<boolean>;
  /** Calls `opened` each time the connection opens again to documents (rule 444: a body that couldn't be had then is asked for again). Returns the stop. */
  onOpen: (opened: () => void) => () => void;
};

// `__DEV__` first, so Metro drops the samples from what ships (samples-not-shipped.guard.test.ts)
const sample = __DEV__ && MOCK ? (require("./sample") as typeof import("./sample")) : undefined;
export const artifactSource: ArtifactSource = sample?.sampleSource ?? liveSource;
