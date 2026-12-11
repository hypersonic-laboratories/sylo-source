// The thumbnail kept beside a document (client protocol, rules 1002 to 1009): one sealed piece of `core` in this object's storage, as the document's body is,
// so the backend holds none. This is the store's shape; the sealed store holds it, and the documents' desk checks and sends it.
import type { ThumbMime } from "@sylo/protocol/client/library-thumbs";

/** A thumbnail as it is put: made of one version of a document, by one renderer, `bytes` of `mime` (rule 1004). */
export interface NewArtifactThumb {
  readonly of: string;
  readonly r: number;
  readonly mime: ThumbMime;
  readonly w: number;
  readonly h: number;
  readonly bytes: Uint8Array;
}

/** A thumbnail as it is read back (rule 1005). */
export interface HeldArtifactThumb {
  readonly of: string;
  readonly r: number;
  readonly mime: ThumbMime;
  readonly bytes: Uint8Array;
}

export interface ArtifactThumbStore {
  /**
   * Keeps the thumbnail of a document, in one step with the checks of rule 1004: `not_found` for a document that isn't held, `stale` when `of` is not the
   * document's version now, `same` (nothing changed) when the one held is of the same version and no older renderer, `unreachable` when no count of the Drive can be taken,
   * `full` when the Drive has no room for what it adds (the Drive's one room question), else `stored`, the one held replaced. Throws `SealedStoreLocked` without the `core` key.
   */
  put(id: string, thumb: NewArtifactThumb): Promise<"stored" | "same" | "not_found" | "stale" | "full" | "unreachable">;
  /** The thumbnail held for a document, even one made of an older version of it; none when there is none. */
  get(id: string): Promise<HeldArtifactThumb | undefined>;
}
