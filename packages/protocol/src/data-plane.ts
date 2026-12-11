// The data plane (client protocol, capability `data_plane`, rules 1084 to 1086; device-host change `host-data-plane`, rules 120 and 121): channels of structured JSON
// and raw binary parts, on the sockets that already join a device, the server and a host, beside and never through the tool plane (`host_call`, `host_result`, the op table).
// This module holds what both links share: the schemas of the data frames, the blocks a session stream carries, and the binary part's 12-byte header. It imports only zod.

import * as z from "zod";

/** The most UTF-8 bytes of a `data_blocks` or `data_sessions` frame: under the 1 MiB a socket message may hold, with room for the envelope. Every other data frame is small. */
export const MAX_DATA_FRAME_BYTES = 983_040;
/** The most blocks in one `data_blocks`, and in a stream's backfill. */
export const MAX_DATA_BLOCKS = 2_500;
/** The most blocks one page asks for. */
export const MAX_DATA_PAGE = 600;
/** The most blocks of a session's tail-first open, and its default. */
export const MAX_DATA_TAIL = 200;
export const DEFAULT_DATA_TAIL = 40;
/** The most channels open at once on a host link: `session` and `list` channels, and `page` and `blob` channels together. A channel past them is refused `busy`. */
export const MAX_HOST_SESSION_CHANNELS = 64;
export const MAX_HOST_TRANSIENT_CHANNELS = 16;
/** The most channels one client connection holds open. */
export const MAX_CLIENT_CHANNELS = 64;
/** A channel's byte credit when `data_open` names none, and the most one `data_open` or `data_credit` grants. */
export const DEFAULT_DATA_CREDIT = 4_194_304;
export const MAX_DATA_CREDIT = 67_108_864;
/** The most bytes in one binary part, and so the longest binary message less its header. */
export const MAX_DATA_PART_BYTES = 921_600;
/** The most bytes of one blob. */
export const MAX_DATA_BLOB_BYTES = 268_435_456;
/** The longest `dataUrl` a block carries inline: 512 KiB of bytes in base64 and the `data:` prefix. A larger picture is a `ref`. */
export const MAX_DATA_URL_CHARS = 699_200;
/** The most upserts and removes of one `data_sessions`. */
export const MAX_DATA_SESSIONS = 500;
/** The most channels a `host_hello` re-announces: the host's session channels. */
export const MAX_ANNOUNCED_CHANNELS = MAX_HOST_SESSION_CHANNELS;
/** A channel number is chosen by the one that opens the channel, from 1 up to this, and is unique on its socket while the channel is open. */
export const MAX_CHANNEL = 4_294_967_295;

/**
 * What a block's `dataUrl` and `mediaType` may be: a picture a view draws, a PDF, or (capability `data_text_files`) plain text a view shows as text; never `text/html`,
 * `image/svg+xml` or anything a view might run.
 */
export const dataMediaTypes = ["image/png", "image/jpeg", "image/gif", "image/webp", "image/heic", "application/pdf", "text/plain"] as const;
/** The kinds of channel a host link carries: tonight's four, then the ones reserved for later work, which a host refuses `unsupported` and never answers with a close. */
export const hostChannelKinds = ["session", "page", "blob", "list", "file", "picture", "box", "attach_put"] as const;
export const hostChannelKindsTonight = ["session", "page", "blob", "list"] as const;
/** The most bytes one `attach_put` channel carries (the commands' limit for the files of one send), and the files' kinds it names. */
export const MAX_ATTACH_PUT_BYTES = 8_388_608;
export const attachPutKinds = ["image", "pdf", "text"] as const;
/** The members only an `attach_put` open carries, all of them required there: where a file goes on the computer (the `code_session_attach` arguments) and what it is. */
const ONE_LINE = /^[^\p{Cc}]+$/u;
const attachPutMembers = {
  folder: z.string().min(1).max(1024).exactOptional(),
  attach: z
    .string()
    .regex(/^[A-Za-z0-9_-]{1,64}$/)
    .exactOptional(),
  what: z.enum(attachPutKinds).exactOptional(),
  name: z.string().min(1).max(480).regex(ONE_LINE).exactOptional(),
  total: z.int().min(1).max(MAX_ATTACH_PUT_BYTES).exactOptional(),
};
const attachPutNames = ["folder", "attach", "what", "name", "total"] as const;
/** An `attach_put` open names a session and all five members; no other kind carries any of them, and an `attach_put` carries none of a stream's. */
function attachPutFits(frame: OpenMembers & { readonly kind: string; readonly [name: string]: unknown }): boolean {
  const named = attachPutNames.filter((name) => frame[name] !== undefined).length;
  if (frame.kind !== "attach_put") {
    return named === 0;
  }
  return named === attachPutNames.length && given(frame, "session") && none(frame, "task", "since", "tail", "before", "after", "around", "limit", "ref");
}

/** The kinds a client asks for: namespaced, so a later kind is its own capability name. */
export const clientChannelKinds = ["remote_session", "remote_page", "remote_blob", "remote_list"] as const;
/** Why a channel was refused (`data_refused`), or ended without its end. */
export const dataRefusals = [
  "unsupported",
  "invalid_args",
  "busy",
  "not_found",
  "denied",
  "outside_folders",
  "locked",
  "stale_ref",
  "too_large",
  "offline",
  "unavailable",
  "failed",
] as const;
export const blockRoles = ["user", "assistant", "system"] as const;
export const blockKinds = ["text", "thinking", "tool_use", "tool_result", "queued", "notice", "image", "file", "envelope"] as const;
/** `starting` (capability `code_session_first`): the computer chose the session's id for a start and its transcript does not exist yet; a connection without the capability is told `working`. */
export const streamStates = ["working", "idle", "needs_you", "ended", "starting"] as const;
/** What a session row says of who writes it (capability `data_list_whole`): this computer holds its input, another program is live on it, or nothing is and it is resumable. */
export const sessionWriters = ["host", "peer", "none"] as const;
export const sessionPrograms = ["claude", "codex"] as const;
/** How far a user block of the person's own words has got (capability `data_receipts`), computed by the computer from the transcript. */
export const blockReceipts = ["sent", "delivered", "read"] as const;
const taskKinds = ["agent", "shell"] as const;
const taskStates = ["running", "finished", "failed", "stopped"] as const;

const DATA_URL = /^data:(?:image\/(?:png|jpeg|gif|webp|heic)|application\/pdf|text\/plain);base64,[A-Za-z0-9+/]*={0,2}$/;
// A block's `ref`, or `path:` and the absolute path of a file a session's words name, which the host judges as `code_file_read` does (device-host rule 116).
const BLOCK_REF = /^[A-Za-z0-9_.:-]{1,128}$/;
const PATH_REF = /^path:(?:~\/|\/)\P{Cc}{1,1020}$/u;
const BLOCK_ID = /^[\x21-\x7e]{1,254}$/;
const ISO_TIME = /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(?:\.[0-9]{1,9})?(?:Z|[+-][0-9]{2}:[0-9]{2})$/;
const SESSION_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const RUN_ID = /^r[0-9a-f]{16}$/;
const TASK_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const SEND_KEY = /^[A-Za-z0-9_-]{1,64}$/;
const MODEL = /^[A-Za-z0-9._:/[\]-]{1,64}$/u;
// A line the person sees: no control character, no Unicode line or paragraph separator, no bidirectional override or isolate.
// biome-ignore lint/suspicious/noControlCharactersInRegex: the control characters are what it refuses
const NOT_ONE_LINE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/u;

const channel = z.int().min(1).max(MAX_CHANNEL);
const counter = z.int().min(0);
const sessionUuid = z.string().regex(SESSION_UUID);
const taskId = z.string().regex(TASK_ID);
const blockId = z.string().regex(BLOCK_ID);
const blockRef = z
  .string()
  .regex(BLOCK_REF)
  .refine((value) => !value.startsWith("path:"), "a block's ref is not a path");
// A channel's `ref` is a block's, or `path:` and a path of `~/` or `/` and segments none of which is empty, `.` or `..`.
const isRef = (value: string): boolean => {
  if (!value.startsWith("path:")) {
    return BLOCK_REF.test(value);
  }
  if (!PATH_REF.test(value)) {
    return false;
  }
  const path = value.slice("path:".length);
  return path
    .slice(path.startsWith("~/") ? 2 : 1)
    .split("/")
    .every((segment) => segment !== "" && segment !== "." && segment !== "..");
};
const ref = z.string().max(1030).refine(isRef, "a ref, or path: and an absolute path");
const line = (max: number) =>
  z
    .string()
    .min(1)
    .refine((value) => value.isWellFormed() && [...value].length <= max && !NOT_ONE_LINE.test(value), "one line");
const words = (max: number) =>
  z
    .string()
    .max(max)
    .refine((value) => value.isWellFormed(), "well formed");

// ---- Blocks (client protocol rule 1086): what the Mac's stream makes, a device merges by `id`. The JSON is camelCase.

const mediaType = z.enum(dataMediaTypes);
// A picture is never plain text: the text a block carries is a file's.
const pictureType = z.enum(dataMediaTypes.filter((type) => type !== "text/plain") as unknown as readonly [string, ...string[]]);
const dataUrlOf = z.string().max(MAX_DATA_URL_CHARS).regex(DATA_URL);
const refSize = z.int().min(1).max(MAX_DATA_BLOB_BYTES);
const inlineMedia = { mediaType, dataUrl: dataUrlOf };
const refMedia = { mediaType, ref: blockRef, bytes: refSize };
const namesItsType = (media: { readonly mediaType: string; readonly dataUrl: string }) => media.dataUrl.startsWith(`data:${media.mediaType};base64,`);
const picture = z.union([
  z.strictObject({ mediaType: pictureType, dataUrl: dataUrlOf }).refine(namesItsType, { message: "the data URL names the media type" }),
  z.strictObject({ mediaType: pictureType, ref: blockRef, bytes: refSize }),
]);
const file = z.union([
  z.strictObject({ title: line(200), ...inlineMedia }).refine(namesItsType, { message: "the data URL names the media type" }),
  z.strictObject({ title: line(200), ...refMedia }),
]);

/** One block of a session: `id` is stable across reads, so every merge is an upsert by id. `by`, `from` and `key` are Sylo's additions: whose words a user block is, who sent them when another session did (a user text block with a `from` is that session's message, never the person's), and the key the host wrote them under (device-host change `host-send-once`), which a device computes for its own send. */
export const blockSchema = z
  .strictObject({
    id: blockId,
    order: blockId,
    ts: z.string().regex(ISO_TIME),
    role: z.enum(blockRoles),
    kind: z.enum(blockKinds),
    text: words(MAX_DATA_FRAME_BYTES).exactOptional(),
    sidechain: z.literal(true).exactOptional(),
    agentId: blockId.exactOptional(),
    subtype: z
      .string()
      .regex(/^[A-Za-z0-9_.:-]{1,64}$/)
      .exactOptional(),
    tool: z.strictObject({ name: blockId, id: blockId, input: z.json() }).exactOptional(),
    result: z
      .strictObject({
        toolUseId: blockId,
        isError: z.literal(true).exactOptional(),
        summary: words(MAX_DATA_FRAME_BYTES).exactOptional(),
        stdout: words(MAX_DATA_FRAME_BYTES).exactOptional(),
        stderr: words(MAX_DATA_FRAME_BYTES).exactOptional(),
        diff: words(MAX_DATA_FRAME_BYTES).exactOptional(),
        images: z.array(picture).max(16).exactOptional(),
      })
      .exactOptional(),
    image: picture.exactOptional(),
    file: file.exactOptional(),
    attachments: z.array(file).max(32).exactOptional(),
    by: z.enum(["person", "sylo"]).exactOptional(),
    from: line(120).exactOptional(),
    key: z.string().regex(SEND_KEY).exactOptional(),
    // Capability `data_receipts`: only on a user block, as the transcript shows it: `sent`, then `delivered` when it holds the words, then `read` once the program took them up.
    receipt: z.enum(blockReceipts).exactOptional(),
  })
  .refine(
    (block) =>
      (block.receipt === undefined || block.role === "user") &&
      (block.kind === "tool_use") === (block.tool !== undefined) &&
      (block.kind === "tool_result") === (block.result !== undefined) &&
      (block.kind === "image") === (block.image !== undefined) &&
      (block.kind === "file") === (block.file !== undefined),
    { message: "the members match the kind" },
  );

const taskSchema = z.strictObject({
  id: taskId,
  kind: z.enum(taskKinds),
  state: z.enum(taskStates),
  text: line(120),
  facts: z
    .strictObject({
      model: z.string().regex(MODEL).exactOptional(),
      startedMs: z.int().min(0).max(4_102_444_800_000).exactOptional(),
      endedMs: z.int().min(0).max(4_102_444_800_000).exactOptional(),
      tokens: z.int().min(0).max(1_000_000_000_000),
      uses: z.int().min(0).max(10_000_000),
    })
    .exactOptional(),
});
/** Where a session stands: carried by a frame that changes it, and by the first of a stream. */
export const streamStateSchema = z.strictObject({
  state: z.enum(streamStates),
  model: z.string().regex(MODEL).exactOptional(),
  mode: z
    .string()
    .regex(/^[A-Za-z0-9._-]{1,32}$/)
    .exactOptional(),
  title: words(400),
  tasks: z.array(taskSchema).max(24).exactOptional(),
});
/** One session of a computer's list as a `list` channel carries it: what `remote_sessions` lists, keyed by the session; the computer is the channel's. `lastActivityAt` is the last activity, in milliseconds since 1970. */
export const sessionEntrySchema = z.strictObject({
  // The computer the entry is of: the server fills it on the client link; a host does not know it and leaves it out.
  hostId: z
    .string()
    .regex(/^[A-Za-z0-9_-]{1,64}$/)
    .exactOptional(),
  session: sessionUuid,
  // A row has no run on a connection that speaks `data_list_whole`: the session is the key. Both stay for a computer that predates it, and are dropped for a device that speaks it.
  run: z.string().regex(RUN_ID).exactOptional(),
  resumes: sessionUuid.exactOptional(),
  // Capability `data_list_whole`, all optional: the program, who writes the session now, and when it began (milliseconds since 1970).
  program: z.enum(sessionPrograms).exactOptional(),
  writer: z.enum(sessionWriters).exactOptional(),
  startedMs: counter.exactOptional(),
  readable: z.literal(false).exactOptional(),
  folder: line(256),
  title: line(80),
  state: z.enum(streamStates),
  lastActivityAt: counter,
  attention: z.literal(true).exactOptional(),
});

const eachBlockOnce = (frame: { readonly blocks: readonly { readonly id: string }[] }) =>
  new Set(frame.blocks.map((block) => block.id)).size === frame.blocks.length;
const eachSessionOnce = (frame: { readonly upserts: readonly { readonly session: string }[]; readonly removes: readonly string[] }) =>
  new Set(frame.upserts.map((entry) => entry.session)).size === frame.upserts.length &&
  new Set(frame.removes).size === frame.removes.length &&
  frame.upserts.every((entry) => !frame.removes.includes(entry.session));

// ---- Opening a channel.

const position = z.strictObject({ epoch: counter, seq: counter });
const credit = z.int().min(0).max(MAX_DATA_CREDIT);
const onePlace = (frame: { readonly before?: string | undefined; readonly after?: string | undefined; readonly around?: string | undefined }) =>
  [frame.before, frame.after, frame.around].filter((member) => member !== undefined).length === 1;

interface OpenMembers {
  readonly session?: string | undefined;
  readonly task?: string | undefined;
  readonly since?: unknown;
  readonly tail?: number | undefined;
  readonly before?: string | undefined;
  readonly after?: string | undefined;
  readonly around?: string | undefined;
  readonly limit?: number | undefined;
  readonly ref?: string | undefined;
}
const given = (frame: OpenMembers, ...names: readonly (keyof OpenMembers)[]): boolean => names.every((name) => frame[name] !== undefined);
const none = (frame: OpenMembers, ...names: readonly (keyof OpenMembers)[]): boolean => names.every((name) => frame[name] === undefined);

/**
 * What one tonight's kind takes, and nothing else: a session stream a session (and a task, and where the viewer is or how many blocks to start with); a page a session (and a task),
 * one place and a limit; a blob a session and a `ref`; a list nothing. The reserved kinds are not checked: a host refuses them `unsupported`.
 */
function openFits(kind: "session" | "page" | "blob" | "list", frame: OpenMembers): boolean {
  switch (kind) {
    case "session":
      return given(frame, "session") && none(frame, "before", "after", "around", "limit", "ref") && (frame.since === undefined || frame.tail === undefined);
    case "page":
      return given(frame, "session", "limit") && onePlace(frame) && none(frame, "since", "tail", "ref");
    case "blob":
      return given(frame, "session", "ref") && none(frame, "task", "since", "tail", "before", "after", "around", "limit");
    case "list":
      return none(frame, "session", "task", "since", "tail", "before", "after", "around", "limit", "ref");
  }
}

const openMembers = {
  chan: channel,
  session: sessionUuid.exactOptional(),
  task: taskId.exactOptional(),
  tail: z.int().min(1).max(MAX_DATA_TAIL).exactOptional(),
  before: blockId.exactOptional(),
  after: blockId.exactOptional(),
  around: blockId.exactOptional(),
  limit: z.int().min(1).max(MAX_DATA_PAGE).exactOptional(),
  ref: ref.exactOptional(),
};

/** Server to host: opens a channel. `credit` is the bytes the host may send on it before it waits for a `data_credit`. */
export const hostDataOpenFrameSchema = z
  .strictObject({ type: z.literal("data_open"), kind: z.enum(hostChannelKinds), ...openMembers, ...attachPutMembers, since: position.exactOptional(), credit })
  .refine(attachPutFits, { message: "the members match the kind" })
  .refine(
    (frame) => !(hostChannelKindsTonight as readonly string[]).includes(frame.kind) || openFits(frame.kind as (typeof hostChannelKindsTonight)[number], frame),
    {
      message: "the members match the kind",
    },
  );
/** Device to server: opens a channel on one computer's host. `have` is the `epoch` and `seq` the device holds blocks up to. `credit` defaults to `DEFAULT_DATA_CREDIT`. */
export const dataOpenFrameSchema = z
  .strictObject({
    type: z.literal("data_open"),
    kind: z.enum(clientChannelKinds),
    hostId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
    ...openMembers,
    have: position.exactOptional(),
    credit: credit.exactOptional(),
  })
  .refine(
    (frame) => {
      const { have, ...rest } = frame;
      const kind = frame.kind.slice("remote_".length) as (typeof hostChannelKindsTonight)[number];
      return openFits(kind, { ...rest, since: have }) && (have === undefined || kind === "session");
    },
    { message: "the members match the kind" },
  );
/** Either way: the opener adds to a channel's credit, and, on a `session` or `list` channel, renews its lease with `bytes` 0. */
export const dataCreditFrameSchema = z.strictObject({ type: z.literal("data_credit"), chan: channel, bytes: z.int().min(0).max(MAX_DATA_CREDIT) });
/** Either way: closes a channel. Closing one that is not open is no error. */
export const dataCloseFrameSchema = z.strictObject({ type: z.literal("data_close"), chan: channel });

// ---- What answers and what is pushed, the same frames on the host link and the client link.

/** The channel was taken: a session stream's `epoch` and `seq` it will push from, or a blob's size and media type. */
export const dataOkFrameSchema = z.strictObject({
  type: z.literal("data_ok"),
  chan: channel,
  epoch: counter.exactOptional(),
  seq: counter.exactOptional(),
  bytes: z.int().min(0).max(MAX_DATA_BLOB_BYTES).exactOptional(),
  mediaType: mediaType.exactOptional(),
});
export const dataRefusedFrameSchema = z.strictObject({ type: z.literal("data_refused"), chan: channel, code: z.enum(dataRefusals) });
/** Blocks of a session stream or a page. `reset` says the file was cut, rotated or replaced: the blocks replace what a device holds. `more` says more frames of the same answer follow. */
export const dataBlocksFrameSchema = z
  .strictObject({
    type: z.literal("data_blocks"),
    chan: channel,
    epoch: counter,
    seq: counter,
    reset: z.literal(true).exactOptional(),
    state: streamStateSchema.exactOptional(),
    blocks: z.array(blockSchema).max(MAX_DATA_BLOCKS),
    more: z.literal(true).exactOptional(),
    // On a page's last frame: whether blocks remain before its first block and after its last.
    hasMoreBefore: z.boolean().exactOptional(),
    hasMoreAfter: z.boolean().exactOptional(),
  })
  .refine(eachBlockOnce, { message: "each block once" });
/** Changes to the list of sessions; `full` says `upserts` is the whole list and `removes` is empty. */
export const dataSessionsFrameSchema = z
  .strictObject({
    type: z.literal("data_sessions"),
    chan: channel,
    full: z.literal(true).exactOptional(),
    upserts: z.array(sessionEntrySchema).max(MAX_DATA_SESSIONS),
    removes: z.array(sessionUuid).max(MAX_DATA_SESSIONS),
  })
  .refine(eachSessionOnce, { message: "each session once" })
  .refine((frame) => frame.full === undefined || frame.removes.length === 0, { message: "a full list removes nothing" });
/** A page or a blob is complete; or the host ended a session or list channel whose lease ran out (device-host rule 120). */
export const dataEndFrameSchema = z.strictObject({ type: z.literal("data_end"), chan: channel });

/** The frame types a device sends, and the server sends it, for the data plane; a connection that did not say `data_plane` takes none of them. */
export const DATA_CLIENT_TYPES = ["data_open", "data_credit", "data_close"] as const;
export const DATA_SERVER_TYPES = ["data_ok", "data_refused", "data_blocks", "data_sessions", "data_end"] as const;
/** What a host sends for the data plane, and the server sends a host (the same frames, the host's `data_open` aside). */
export const DATA_HOST_TYPES = DATA_SERVER_TYPES;
export const DATA_TO_HOST_TYPES = DATA_CLIENT_TYPES;
/** The frame types that may reach `MAX_DATA_FRAME_BYTES`. */
export const DATA_LARGE_TYPES: ReadonlySet<string> = new Set(["data_blocks", "data_sessions"]);

// ---- `host_hello`: the data plane's advertisement, and the channels a host still holds after a link drop.

/** `host_hello.data`: the plane's version and the kinds the host serves. A host with no `data` is opened no channel. */
export const hostDataSchema = z.strictObject({
  v: z.literal(1),
  kinds: z
    .array(z.enum(hostChannelKinds))
    .min(1)
    .max(hostChannelKinds.length)
    .refine((kinds) => new Set(kinds).size === kinds.length, { message: "each kind once" }),
});
/** `host_hello.streams`: the session channels the host holds across a link drop, each at the `epoch` and `seq` it will push from. */
export const announcedChannelsSchema = z
  .array(z.strictObject({ chan: channel, session: sessionUuid, task: taskId.exactOptional(), epoch: counter, seq: counter }))
  .max(MAX_ANNOUNCED_CHANNELS)
  .refine((channels) => new Set(channels.map((each) => each.chan)).size === channels.length, { message: "each channel once" });

// ---- The binary part: one message of raw bytes on a channel.

/** The header of a binary part: u8 version, u8 flags, u16 zero, u32 `chan` (big-endian), u32 `part` (big-endian). */
export const DATA_HEADER_BYTES = 12;
export const DATA_PART_VERSION = 1;
/** Flag bit 0: this is the channel's last part. */
export const DATA_FLAG_LAST = 1;
/** The most parts of one blob that `part` can name before it wraps; a blob is far under it (`MAX_DATA_BLOB_BYTES` in `MAX_DATA_PART_BYTES` parts). */
export const MAX_DATA_PART = 4_294_967_295;

export interface DataPart {
  readonly chan: number;
  /** From 1, one more for each part of the channel. */
  readonly part: number;
  readonly last: boolean;
  readonly bytes: Uint8Array;
}

export type DataPartRefusal = "malformed" | "frame_too_large" | "unsupported_version";
export type DecodedDataPart = { readonly ok: true; readonly part: DataPart } | { readonly ok: false; readonly code: DataPartRefusal };

/** The binary message for a part. Throws `RangeError` for a part the plane does not carry: a channel or part number out of range, or more than `MAX_DATA_PART_BYTES` bytes. */
export function encodeDataPart(part: DataPart): Uint8Array {
  if (!Number.isInteger(part.chan) || part.chan < 1 || part.chan > MAX_CHANNEL || !Number.isInteger(part.part) || part.part < 1 || part.part > MAX_DATA_PART) {
    throw new RangeError("a channel and part number are from 1 to 2^32 - 1");
  }
  if (part.bytes.byteLength > MAX_DATA_PART_BYTES) {
    throw new RangeError("a part is at most 900 KiB");
  }
  const out = new Uint8Array(DATA_HEADER_BYTES + part.bytes.byteLength);
  const view = new DataView(out.buffer);
  view.setUint8(0, DATA_PART_VERSION);
  view.setUint8(1, part.last ? DATA_FLAG_LAST : 0);
  view.setUint32(4, part.chan);
  view.setUint32(8, part.part);
  out.set(part.bytes, DATA_HEADER_BYTES);
  return out;
}

/**
 * The part a binary message is, or why it is none, the first check that fails being the one reported: shorter than the header is `malformed`; longer than the header and 900 KiB is
 * `frame_too_large`; a version other than 1 is `unsupported_version`; a flag bit but the first, a non-zero reserved field, or a channel or part of 0 is `malformed`.
 * `bytes` is a view on the message, not a copy.
 */
export function decodeDataPart(message: ArrayBuffer | ArrayBufferView): DecodedDataPart {
  const raw = ArrayBuffer.isView(message) ? new Uint8Array(message.buffer, message.byteOffset, message.byteLength) : new Uint8Array(message);
  if (raw.byteLength < DATA_HEADER_BYTES) {
    return { ok: false, code: "malformed" };
  }
  if (raw.byteLength > DATA_HEADER_BYTES + MAX_DATA_PART_BYTES) {
    return { ok: false, code: "frame_too_large" };
  }
  const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  if (view.getUint8(0) !== DATA_PART_VERSION) {
    return { ok: false, code: "unsupported_version" };
  }
  const flags = view.getUint8(1);
  const chan = view.getUint32(4);
  const part = view.getUint32(8);
  if ((flags & ~DATA_FLAG_LAST) !== 0 || view.getUint16(2) !== 0 || chan < 1 || part < 1) {
    return { ok: false, code: "malformed" };
  }
  return { ok: true, part: { chan, part, last: (flags & DATA_FLAG_LAST) !== 0, bytes: raw.subarray(DATA_HEADER_BYTES) } };
}

/** A block of a session stream (client protocol rule 1086). */
export type Block = z.infer<typeof blockSchema>;
/** Where a session stands (client protocol rule 1086). */
export type StreamState = z.infer<typeof streamStateSchema>;
/** One session of a `list` channel. */
export type SessionEntry = z.infer<typeof sessionEntrySchema>;
export type HostDataOpenFrame = z.infer<typeof hostDataOpenFrameSchema>;
export type DataOpenFrame = z.infer<typeof dataOpenFrameSchema>;
export type DataCreditFrame = z.infer<typeof dataCreditFrameSchema>;
export type DataCloseFrame = z.infer<typeof dataCloseFrameSchema>;
export type DataOkFrame = z.infer<typeof dataOkFrameSchema>;
export type DataRefusedFrame = z.infer<typeof dataRefusedFrameSchema>;
export type DataBlocksFrame = z.infer<typeof dataBlocksFrameSchema>;
export type DataSessionsFrame = z.infer<typeof dataSessionsFrameSchema>;
export type DataEndFrame = z.infer<typeof dataEndFrameSchema>;
export type DataRefusal = (typeof dataRefusals)[number];

// ---- What a connection is told: the capabilities that shape a data frame (client protocol, changes `data_receipts`, `data_list_whole` and `code_session_first`).

/** Which of the capabilities that shape a data frame a client connection speaks. */
export interface DataSpeech {
  readonly receipts: boolean;
  readonly whole: boolean;
  readonly first: boolean;
  /** Capability `data_text_files`: a file block may be plain text. Absent reads as spoken. */
  readonly text?: boolean;
}

const DATA_BLOCKS_HEAD = '{"v":1,"type":"data_blocks"';
const DATA_SESSIONS_HEAD = '{"v":1,"type":"data_sessions"';

const DROPPED_IF_WHOLE = ["run", "resumes"] as const;
const DROPPED_IF_NOT_WHOLE = ["program", "writer", "startedMs"] as const;

/** Whether a `data_blocks` text has anything this speech must not be sent: a receipt without `data_receipts`, `starting` without `code_session_first`, or a text file without `data_text_files`. */
const blocksNeedLowering = (text: string, speech: DataSpeech): boolean =>
  (!speech.receipts && text.includes('"receipt"')) ||
  (!speech.first && text.includes('"starting"')) ||
  (speech.text === false && text.includes('"text/plain"'));

/** The same for a `data_sessions` text: a run on a whole list, the members of one on a list that is not, or `starting` without `code_session_first`. */
const rowsNeedLowering = (text: string, speech: DataSpeech): boolean =>
  (speech.whole ? text.includes('"run":') || text.includes('"resumes":') : /"(?:program|writer|startedMs)":/u.test(text)) ||
  (!speech.first && text.includes('"starting"'));

function asWorking(holder: unknown): void {
  if (typeof holder === "object" && holder !== null && Reflect.get(holder, "state") === "starting") {
    Reflect.set(holder, "state", "working");
  }
}

const isTextFile = (media: unknown): media is { title: string } =>
  typeof media === "object" && media !== null && Reflect.get(media, "mediaType") === "text/plain";

/** A text file chip a device cannot draw, as a notice that names the file: never the file's words. */
function asNotice(block: Record<string, unknown>): void {
  const chip = block.file;
  if (block.kind === "file" && isTextFile(chip)) {
    block.kind = "notice";
    block.text = `${chip.title}, a text file`;
    Reflect.deleteProperty(block, "file");
  }
  if (Array.isArray(block.attachments) && block.attachments.some(isTextFile)) {
    const kept = block.attachments.filter((each) => !isTextFile(each));
    if (kept.length === 0) {
      Reflect.deleteProperty(block, "attachments");
    } else {
      block.attachments = kept;
    }
  }
}

function lowerBlocks(frame: Record<string, unknown>, speech: DataSpeech): void {
  if (!speech.first) {
    asWorking(frame.state);
  }
  if (!speech.receipts && Array.isArray(frame.blocks)) {
    for (const block of frame.blocks) {
      Reflect.deleteProperty(block as object, "receipt");
    }
  }
  if (speech.text === false && Array.isArray(frame.blocks)) {
    for (const block of frame.blocks) {
      asNotice(block as Record<string, unknown>);
    }
  }
}

function lowerRows(frame: Record<string, unknown>, speech: DataSpeech): void {
  for (const row of Array.isArray(frame.upserts) ? (frame.upserts as object[]) : []) {
    if (!speech.first) {
      asWorking(row);
    }
    for (const member of speech.whole ? DROPPED_IF_WHOLE : DROPPED_IF_NOT_WHOLE) {
      Reflect.deleteProperty(row, member);
    }
  }
}

/**
 * A `data_blocks` or `data_sessions` frame as a connection with this speech reads it, or the text itself when nothing in it needs lowering (the common case: no parse).
 * Without `data_receipts` a block carries no `receipt`; without `data_list_whole` a row carries no `program`, `writer` or `startedMs`, and with it a row never names a run
 * (`run`, `resumes`); without `code_session_first` the state `starting` reads `working`. Other frames pass as they are.
 */
export function lowerDataFrame(text: string, speech: DataSpeech): string {
  const blocks = text.startsWith(DATA_BLOCKS_HEAD);
  if (!blocks && !text.startsWith(DATA_SESSIONS_HEAD)) {
    return text;
  }
  if (!(blocks ? blocksNeedLowering(text, speech) : rowsNeedLowering(text, speech))) {
    return text;
  }
  const frame = JSON.parse(text) as Record<string, unknown>;
  if (blocks) {
    lowerBlocks(frame, speech);
  } else {
    lowerRows(frame, speech);
  }
  return JSON.stringify(frame);
}
