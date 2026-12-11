// `sylo mac files-share` (docs/specs/commands/v1.md, rule 218): a file of the person's Mac, read whole in the parts the Mac hands out
// (device-host spec, rules 97 to 99) and kept as a file in the person's own Files, where they open and download it on any device. It goes to no one
// else: the destination is the person's own storage, so it is a `write`, never a send. The model reads the file's name, type and size back, never a byte.
import { fileNameOf, MAX_FILE_BYTES, MAX_FILE_WORDS } from "@sylo/protocol/client/files";
import { type Call, CommandError } from "../command.ts";
import type { HostNotDone, SyloContext } from "../context.ts";
import type { ModelError } from "../output.ts";
import { firstPoints, mediaOf, textOfBytes, typedName } from "./computer.ts";
import { filesOf, line, quoted, savedEntry } from "./files.ts";
import { readMacBytes } from "./mac-bytes.ts";
import { opWords } from "./op-words.ts";

export const SHARE_BAD_PATH: ModelError = Object.freeze({
  code: "invalid_flag_value",
  message: "--path is the whole path of a file on their Mac, such as ~/Documents/cv.pdf.",
  hint: "Start it with ~/ or /, with no .. in it. sylo mac code-exec can find paths.",
});
const SHARE_BAD_PART: ModelError = Object.freeze({
  code: "unavailable",
  message: "Their Mac's answer wasn't a whole file, so nothing was kept.",
  hint: "Try once more; if it fails again, tell the person.",
});
const SHARE_TOO_OLD: ModelError = Object.freeze({ code: "unavailable", ...opWords("unsupported") });
export const SHARE_TOO_LARGE: ModelError = Object.freeze({
  code: "limit_reached",
  message: "That file is larger than the 10 MB a file can be, so nothing was kept.",
  hint: "Tell the person it is too big to bring here; they can send it another way.",
});

/**
 * Keeps the file at `path` on the person's Mac in their Files and says which file it is. The refusals are the Mac's, in `refuse`'s words,
 * and the store's, as `sylo files save` words them; a file over what the store keeps is refused when its first part says its size, before more is read.
 */
export async function shareMacFile(path: string, call: Call<SyloContext>, refuse: (answer: HostNotDone, platform?: string) => Error): Promise<string> {
  const files = filesOf(call.ctx);
  const read = await readMacBytes(
    path,
    call,
    {
      badPath: SHARE_BAD_PATH,
      badPart: SHARE_BAD_PART,
      tooOld: SHARE_TOO_OLD,
      refuse: (answer, platform) => (answer.code === "too_large" ? new CommandError(SHARE_TOO_LARGE) : refuse(answer, platform)),
    },
    async (size) => {
      if (size > MAX_FILE_BYTES) {
        throw new CommandError(SHARE_TOO_LARGE);
      }
      const room = await files.room(size, 1);
      if (room !== "ok") {
        savedEntry({ ok: false, why: room });
      }
    },
  );
  const text = textOfBytes(read.bytes);
  const media = mediaOf(read.bytes, text !== undefined);
  const name = typedName(fileNameOf(read.name) ?? "file", media);
  const words = text !== undefined && media === "text/plain" ? wordsOf(text) : undefined;
  const saved = await files.save({ bytes: read.bytes, name, media, source: { kind: "device" }, ...(words === undefined ? {} : { words }) });
  return `Kept ${quoted(path)} from their ${read.computer} as a file in their Files: ${line(savedEntry(saved), call.ctx)}\nThey open it, and download it, from Files on any of their devices.`;
}

// The first words of a text file, as a download's are kept, cut when the file holds more than a file's words may.
function wordsOf(text: string): { readonly text: string; readonly cut: boolean } {
  const head = firstPoints(text, MAX_FILE_WORDS + 1);
  const points = [...head];
  return points.length > MAX_FILE_WORDS ? { text: points.slice(0, MAX_FILE_WORDS).join(""), cut: true } : { text: head, cut: false };
}
