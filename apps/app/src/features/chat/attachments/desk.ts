/**
 * What this device just sent: each attachment's reference and the local picture it came from, so the bubble draws the person's own photo at once
 * from the bytes they chose, and only a reload or another device asks your Sylo for a thumbnail. Held in memory, the oldest let go first.
 */
import type { AttachmentRef } from "@sylo/protocol/client/attachments";
import { create } from "zustand";

import type { Chip } from "./staging";

/**
 * `source` is a file's own bytes' handle, kept so the sender can open the real preview; a picture keeps its `preview` alone. `going`: still on its way up with
 * its message (../send-line.ts), so your Sylo holds nothing under its id yet and is not asked for it.
 */
export type Sent = { ref: AttachmentRef; preview?: string; source?: unknown; going?: true };

const KEEP = 120;

type Store = { held: Readonly<Record<string, Sent>>; order: readonly string[] };
export const useDesk = create<Store>()(() => ({ held: {}, order: [] }));

/** Remembers the chips of a message just sent. */
export function keepSent(chips: readonly (Pick<Chip, "ref" | "preview"> & Partial<Pick<Chip, "source" | "kind" | "phase">>)[]): void {
  useDesk.setState((s) => {
    const held = { ...s.held };
    const order = s.order.filter((id) => !chips.some((chip) => chip.ref?.id === id));
    for (const chip of chips) {
      if (chip.ref === undefined) continue;
      held[chip.ref.id] = {
        ref: chip.ref,
        ...(chip.preview === undefined ? {} : { preview: chip.preview }),
        ...(chip.kind === "file" ? { source: chip.source } : {}),
        ...(chip.phase === "queued" || chip.phase === "uploading" ? { going: true as const } : {}),
      };
      order.push(chip.ref.id);
    }
    for (const gone of order.splice(0, Math.max(0, order.length - KEEP))) delete held[gone];
    return { held, order };
  });
}

/** The references of the attachments a message not yet in your Sylo's record names, for those this device holds. */
export function refsOf(ids: readonly string[]): AttachmentRef[] {
  const { held } = useDesk.getState();
  return ids.flatMap((id) => (held[id] === undefined ? [] : [held[id].ref]));
}

/** The file an attachment was chosen as, if this device still holds it: what its preview reads. */
export function sourceOf(id: string): unknown {
  return useDesk.getState().held[id]?.source;
}

/** The local picture an attachment was chosen as, if this device holds one. */
export function previewOf(id: string): string | undefined {
  return useDesk.getState().held[id]?.preview;
}

/** Lets go of everything: another person signed in. */
export function resetDesk(): void {
  useDesk.setState({ held: {}, order: [] });
}
