/** A fetched file held for a viewer: what the file preview reads, where a picture is drawn from, and the way to let it go. */

export interface Held {
  /** What the file preview reads (`PreviewFile.source`). */
  readonly source: unknown;
  /** Where a picture is drawn from. */
  readonly uri: string;
  /** Lets the copy go. */
  release(): void;
}
