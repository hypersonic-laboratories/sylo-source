/**
 * Where Data controls gets what it shows: one small interface, and whoever fills it.
 *
 *   live     a build with a backend: Mepedia's own live source (the notes your Sylo keeps), and "Download your data": the whole
 *            account, assembled and opened on this device (./live-download). No wipe: no backend makes one, so there is none to hand over.
 *   sample   the sample-data build: the sample pages' Mepedia (or one of its dev states), its own "Download your data" of the samples
 *            (./sample-download), and, where the release cut shows them, the designed page whole (`Designed`): the banner and "Wipe your
 *            pod", on sample stores.
 *
 * The page reads a `DataSource` and never asks which one it was handed (./use-data picks).
 *
 * What the page offers of Mepedia it works out from `mepedia` alone, by Mepedia's own rule for its routes (./view): a row is there only
 * where the page it opens is drawn. Nothing here says what a source can do a second time.
 */
import type { ComponentType, ReactNode } from "react";

import type { ExportState } from "@/core/export/export-core";
import type { MepediaSource } from "@/features/mepedia/noted/source";

/**
 * "Download your data": one export at a time, and where it stands. The live one packs the whole account on this device; the sample one
 * hands over the samples. The row draws `getState()` through ./download-view and never asks which it was handed.
 */
export interface DownloadSource {
  subscribe(listener: () => void): () => void;
  getState(): ExportState;
  /** Starts an export, unless one is on its way. */
  start(): void;
  /** Stops the one being packed: nothing of it is kept. */
  cancel(): void;
  /** Back to how the row read before, once an export is over. */
  settle(): void;
  /** Shows the file just downloaded in the system's file manager (the desktop app); whether it did. Absent where the build can't. */
  reveal?(): Promise<boolean>;
  /** A sentence under the row, where the source has one of its own to say. */
  readonly note?: string;
}

export interface DataSource {
  /** Mepedia's source in this build: the notes kept about you, and what can be asked of them. Absent where the build has no Mepedia tab, and then no row leads there. */
  readonly mepedia?: MepediaSource;
  /** "Download your data", where this build has it. */
  readonly download?: DownloadSource;
  /**
   * The designed page whole, drawn round the rows over Mepedia and the download: the banner about the pod and the wipe. Only
   * samples have one, and only in a build whose cut shows those parts. A build with a backend has none, whatever its release cut says.
   */
  readonly Designed?: ComponentType<{ children: ReactNode }>;
}
