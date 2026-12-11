/**
 * "Download your data" in the sample-data build: the same row, the same steps (packing with a count and Cancel, then the share sheet or a
 * download), over the preview's samples, which ../exportData.ts makes into one JSON file. Nothing is read from any backend, and the row
 * says so under itself.
 */
import type { ExportCounts, ExportProgress } from "@/core/export/assemble";
import type { ExportState } from "@/core/export/export-core";

import { downloadData, type ExportResult } from "../exportData";
import type { DownloadSource } from "./source";

/** How long each step of the pretend packing shows, and how many records it pretends to read. */
const STEP_MS = 350;
const RECORDS = 240;
const STEPS = 4;

const NO_COUNTS: ExportCounts = {
  messages: 0,
  sideChats: 0,
  earlierStarts: 0,
  notes: 0,
  earlierNotes: 0,
  pages: 0,
  earlierPages: 0,
  sources: 0,
  importBodies: 0,
  connections: 0,
  devices: 1,
  logEntries: 0,
  erasedLeftOut: 0,
  unreadErasures: 0,
  unopened: 0,
  documents: 0,
  unreadDocuments: 0,
  pictures: 0,
};

export class SampleDownload implements DownloadSource {
  readonly note = "Prototype: the file holds this preview’s samples, and it isn’t encrypted yet.";
  readonly #listeners = new Set<() => void>();
  readonly #hand: () => Promise<ExportResult>;
  #state: ExportState = { status: "idle" };
  #timer: ReturnType<typeof setTimeout> | undefined;

  constructor(hand: () => Promise<ExportResult> = downloadData) {
    this.#hand = hand;
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  readonly getState = (): ExportState => this.#state;

  start(): void {
    if (this.#state.status === "packing" || this.#state.status === "handing") return;
    this.#step(0);
  }

  cancel(): void {
    if (this.#state.status !== "packing") return;
    clearTimeout(this.#timer);
    this.#set({ status: "cancelled" });
  }

  settle(): void {
    if (this.#state.status !== "packing" && this.#state.status !== "handing") this.#set({ status: "idle" });
  }

  #step(step: number): void {
    const progress: ExportProgress = { phase: "reading", records: Math.round((RECORDS * step) / STEPS), about: RECORDS, written: 0, kept: 0 };
    this.#set({ status: "packing", progress, cancelling: false });
    this.#timer = setTimeout(() => (step < STEPS ? this.#step(step + 1) : void this.#handOver()), STEP_MS);
  }

  async #handOver(): Promise<void> {
    this.#set({ status: "handing" });
    try {
      const how = await this.#hand();
      this.#set({ status: "done", how, counts: NO_COUNTS });
    } catch {
      this.#set({ status: "failed", code: "sample" });
    }
  }

  #set(state: ExportState): void {
    this.#state = state;
    for (const listener of this.#listeners) listener();
  }
}

export const sampleDownload = new SampleDownload();
