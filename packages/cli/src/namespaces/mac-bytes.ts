// A file of the person's Mac, whole, in the parts the Mac hands out (docs/specs/device-host/v1.md, rules 97 to 99): the one reading `sylo browser upload
// --mac-file` and `sylo mac files-share` both use. Each part is a call of its own with its own idempotency key, since the Mac gives a call repeated
// with its key the answer it kept (client protocol, rule 81). Nothing of a file's bytes is ever shown to the model.
import { decodeBase64url } from "@sylo/protocol/base64url";
import { MAX_UPLOAD_BYTES } from "@sylo/protocol/box/ops";
import { type ComputerWord, computerWord } from "@sylo/protocol/client/frames";
import { checkArgs, FILE_PART_BYTES } from "@sylo/protocol/host/ops";
import { type Call, CommandError } from "../command.ts";
import type { HostArg, HostNotDone, SyloContext } from "../context.ts";
import type { ModelError } from "../output.ts";

/** What a reading says when it can't go on, in the words of the command that asked. */
export interface MacBytesWords {
  /** The path isn't one the spec's check passes. */
  readonly badPath: ModelError;
  /** The Mac's answer wasn't the file's next part. */
  readonly badPart: ModelError;
  /** The Mac is too old to know the op, or `folders` (before 1.19 a Mac refuses part 1 with it as `invalid_args` and reads nothing). */
  readonly tooOld: ModelError;
  /** The Mac's refusal as the error the model reads, worded for the computer of `platform` where the call went to one that isn't a Mac. */
  readonly refuse: (answer: HostNotDone, platform?: string) => Error;
}

export interface MacBytes {
  /** The file's last path segment as the Mac gave it. */
  readonly name: string;
  readonly bytes: Uint8Array;
  /** The word for the computer that answered part 1. */
  readonly computer: ComputerWord;
}

/**
 * The file at `path`, one part after another. `first` is told the file's size once part 1 is in, before any other part is asked for, and may
 * throw to stop the reading there.
 */
export async function readMacBytes(path: string, call: Call<SyloContext>, words: MacBytesWords, first?: (size: number) => Promise<void>): Promise<MacBytes> {
  const head = await macPart(path, 1, call, words);
  await first?.(head.size);
  const bytes = new Uint8Array(head.size);
  bytes.set(head.bytes, 0);
  for (let part = 2; part <= head.parts; part++) {
    const piece = await macPart(path, part, call, words);
    if (piece.size !== head.size || piece.parts !== head.parts) {
      throw new CommandError(words.badPart);
    }
    bytes.set(piece.bytes, (part - 1) * FILE_PART_BYTES);
  }
  return { name: head.name, bytes, computer: head.computer };
}

// One part from the Mac. Part 1 says `folders` (device-host spec, rule 99): the Mac reads the file only if the folder it really is in lets the work see it.
async function macPart(path: string, part: number, call: Call<SyloContext>, words: MacBytesWords): Promise<MacPart & { readonly computer: ComputerWord }> {
  const args: { readonly [name: string]: HostArg } = part === 1 ? { path, part, folders: true } : { path, part };
  if (checkArgs("files_read_bytes", args).ok !== true) {
    throw new CommandError(words.badPath);
  }
  const key = call.key === undefined ? undefined : `${call.key}:mac-part:${part}`;
  let platform: string | undefined;
  const routed = (to: string | undefined): void => {
    platform = to;
  };
  const answer = await call.ctx.hands.call({ op: "files_read_bytes", args }, { signal: call.signal, key, routed });
  if (answer.outcome !== "done") {
    // A computer that isn't a Mac never runs the op, which is no sign of a Mac too old to know it: its own refusal says so.
    const tooOld = answer.code === "unsupported" ? computerWord(platform) === "Mac" : answer.code === "invalid_args";
    throw tooOld ? new CommandError(words.tooOld) : words.refuse(answer, platform);
  }
  const piece = readPart(answer.text, part);
  if (piece === undefined) {
    throw new CommandError(words.badPart);
  }
  return { ...piece, computer: computerWord(platform) };
}

interface MacPart {
  readonly parts: number;
  readonly size: number;
  readonly name: string;
  readonly bytes: Uint8Array;
}

// A part as rule 97 writes it: a header line, then the bytes in base64url. Anything else is not believed.
function readPart(text: string, part: number): MacPart | undefined {
  const at = text.indexOf("\n");
  if (at === -1) {
    return undefined;
  }
  let header: unknown;
  try {
    header = JSON.parse(text.slice(0, at));
  } catch {
    return undefined;
  }
  if (typeof header !== "object" || header === null) {
    return undefined;
  }
  const { part: said, parts, size, name } = header as Record<string, unknown>;
  if (said !== part || !Number.isInteger(parts) || !Number.isInteger(size) || typeof name !== "string") {
    return undefined;
  }
  const total = size as number;
  const count = parts as number;
  if (total < 1 || total > MAX_UPLOAD_BYTES || count !== Math.ceil(total / FILE_PART_BYTES) || part > count) {
    return undefined;
  }
  const bytes = decodeBase64url(text.slice(at + 1));
  const expected = part < count ? FILE_PART_BYTES : total - FILE_PART_BYTES * (count - 1);
  return bytes?.length === expected ? { parts: count, size: total, name, bytes } : undefined;
}
