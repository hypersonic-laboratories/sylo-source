/**
 * The data plane's frames and block, from the protocol package (`@sylo/protocol/data-plane`), and the few shapes the phone adds over them: the watch key, the
 * blocks a listener hears, and the blob reference the tiles ask by. A block is born once on the Mac and pushed; the phone merges by id and never reads prose.
 */
import {
  type Block,
  type DataBlocksFrame,
  type DataEndFrame,
  type DataOkFrame,
  type DataOpenFrame,
  type DataRefusedFrame,
  type DataSessionsFrame,
  decodeDataPart,
  encodeDataPart,
  type SessionEntry,
  type StreamState,
} from "@sylo/protocol/data-plane";

export type { Block, SessionEntry, StreamState };
export type TaskSummary = NonNullable<StreamState["tasks"]>[number];

/** Where a block lives: the Mac (`hostId`), the session, and a sub-agent task when one is open. */
export interface WatchKey {
  readonly hostId: string;
  readonly session: string;
  readonly task?: string | undefined;
}

/** What a tile asks a file by: the block's `ref` (a plain id), or `path:<absolute path>` for a file a link names. */
export interface BlobRef {
  readonly id: string;
}

/** The place a stream is at: the file's epoch and the count of changes in it. */
export interface Cursor {
  readonly epoch: number;
  readonly seq: number;
}

/** What a watch hears: a backfill, a delta (both `data_blocks` on a `remote_session` channel) or a page's blocks (a `remote_page` channel). */
export interface BlocksFrame {
  readonly epoch: number;
  readonly seq: number;
  /** The blocks replace what is held (a rotated or truncated file). */
  readonly reset?: true | undefined;
  readonly blocks: readonly Block[];
  readonly state?: StreamState | undefined;
  /** Whether blocks remain above the oldest one sent: a page's last frame says; a stream's opening does not. */
  readonly hasMoreBefore?: boolean | undefined;
  readonly hasMoreAfter?: boolean | undefined;
  /** The watch was refused (`not_found`, `offline`, `busy`, ...). */
  readonly refused?: { readonly code: string; readonly detail?: string | undefined } | undefined;
}

export type DataOpen = DataOpenFrame;
export type DataKind = DataOpenFrame["kind"];

/** The server's data-plane frames. */
export type DataFrame = DataOkFrame | DataRefusedFrame | DataBlocksFrame | DataSessionsFrame | DataEndFrame;

export interface BinaryPart {
  readonly chan: number;
  readonly part: number;
  readonly last: boolean;
  readonly bytes: Uint8Array;
}

export const decodePart = (data: Uint8Array): BinaryPart | undefined => {
  const got = decodeDataPart(data);
  return got.ok ? got.part : undefined;
};
export const encodePart = (chan: number, part: number, last: boolean, bytes: Uint8Array): Uint8Array => encodeDataPart({ chan, part, last, bytes });

export interface PageAsk {
  readonly before?: string | undefined;
  readonly after?: string | undefined;
  readonly around?: string | undefined;
  readonly limit: number;
}

/** Media types a block may draw from a `dataUrl`: anything else never reaches a view (PROPOSAL 4). */
const DRAWN_DATA = /^data:(image\/(png|jpeg|gif|webp|heic)|application\/pdf);base64,/i;
export const isDrawnDataUrl = (url: string | undefined): url is string => url !== undefined && DRAWN_DATA.test(url);
