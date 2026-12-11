/** The documents in a chat's transcript, apart from the hooks that read the chat so it is tested without the app. See ./documents.ts. */
import type { ChatItem } from "@/features/chat/store";
import type { DocumentArtifact } from "@/mock/cards/types";

export type DocumentEntry = { turn: string; at: number; doc: DocumentArtifact };

/** The documents in a transcript, the one nearest the end first, one per id: a re-write of a document is the same card, its newest version. */
export function documentsIn(items: readonly ChatItem[]): DocumentEntry[] {
  const byId = new Map<string, DocumentEntry>();
  for (const it of items) {
    if (it.kind !== "assistant") continue;
    for (const { artifact, at } of it.artifacts ?? []) {
      if (artifact.kind !== "document") continue;
      const held = byId.get(artifact.id);
      if (held && (artifact.version ?? 0) < (held.doc.version ?? 0)) continue;
      // a re-write moves the card to where it was written last
      byId.delete(artifact.id);
      byId.set(artifact.id, { turn: it.id, at, doc: artifact });
    }
  }
  return [...byId.values()].reverse();
}
