/**
 * Contents in hand become a thumbnail with no read: a page shown in the reader (a chat card's document) or opened in the Library is made into its thumbnail
 * by this device's renderer, if the item has no current one, and put (./service.ts `offer`). The Library's own copy of the item is used when it has been
 * listed, so a reference it carries is known and a current one is not made again.
 */
import type { ArtifactRef } from "@sylo/protocol/client/artifacts";

import { useLibrary } from "../store";
import { documentItemId, itemFromDocument } from "../stored";
import { offerThumb } from "./thumbs";

/** A document of a chat's page, as the reader holds it. */
export type OfferedPage = { id: string; title: string; format: string; excerpt: string; bytes?: number; version?: number; changedAt?: number };

export function offerPage(doc: OfferedPage, html: string): void {
  if (doc.format !== "HTML" || html === "") return;
  const listed = useLibrary.getState().items.find((item) => item.id === documentItemId(doc.id));
  const item =
    listed ??
    itemFromDocument({
      id: doc.id,
      kind: "document",
      title: doc.title,
      format: "html",
      excerpt: doc.excerpt,
      bytes: doc.bytes ?? html.length,
      version: doc.version ?? 1,
      changedAt: new Date(doc.changedAt ?? Date.now()).toISOString(),
      kept: false,
    } as unknown as ArtifactRef);
  if (item.kind === "document") offerThumb(item, html);
}
