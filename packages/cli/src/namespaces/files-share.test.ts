// `sylo mac files-share` (docs/specs/commands/v1.md, rule 218): a file of the person's Mac is read in the parts the device-host spec's rule 97 hands out and kept
// as a file in the person's own Files; the model reads its name and size back, never a byte, and nothing goes to anyone else.
import { encodeBase64url } from "@sylo/protocol/base64url";
import { FILE_PART_BYTES } from "@sylo/protocol/host/ops";
import { describe, expect, test } from "vitest";
import type { Files, Hands, HostAnswer, HostCall, HostView } from "../context.ts";
import { ManualsRead } from "../run.ts";
import { fakeContext } from "../testing.ts";
import { fakeFiles } from "./files.fixture.ts";
import { SHARE_BAD_PATH, SHARE_TOO_LARGE } from "./files-share.ts";
import { MAC_COMMAND_LINE, NOW } from "./session.fixture.ts";

const READY: HostView = { name: "MacBook Air", state: "ready", since: 0, ops: ["files_read_bytes"], chosen: false };
const NOTES_PATH = "~/Documents/QA/Project-Falcon-notes-7731.txt";

interface ScriptedMac extends Hands {
  readonly calls: HostCall[];
  readonly keys: (string | undefined)[];
}

/** A Mac as rule 97 describes it: each part's header, then its bytes in base64url; `refuse` answers instead of a part. */
function macWith(files: Readonly<Record<string, Uint8Array>>, refuse?: (call: HostCall) => HostAnswer | undefined): ScriptedMac {
  const calls: HostCall[] = [];
  const keys: (string | undefined)[] = [];
  return {
    calls,
    keys,
    macs: async () => [READY],
    use: async () => READY,
    waitForMac: async () => "online",
    call: async (request, options) => {
      calls.push(request);
      keys.push(options.key);
      const refused = refuse?.(request);
      if (refused !== undefined) {
        return refused;
      }
      const { path, part } = request.args as { path: string; part: number };
      const bytes = files[path];
      if (bytes === undefined) {
        return { outcome: "refused", code: "not_found" };
      }
      const parts = Math.ceil(bytes.length / FILE_PART_BYTES);
      const header = JSON.stringify({ part, parts, size: bytes.length, name: path.split("/").at(-1) });
      return { outcome: "done", text: `${header}\n${encodeBase64url(bytes.subarray((part - 1) * FILE_PART_BYTES, part * FILE_PART_BYTES))}` };
    },
  };
}

/** Runs one command as the model does, with the Mac and the person's Files given; the text is exactly what the model reads. */
function runner(hands: Hands, files?: Files) {
  const ctx = { ...fakeContext({ now: NOW, hands }).ctx, ...(files === undefined ? {} : { files }) };
  const manuals = new ManualsRead();
  return async (command: string, key?: string): Promise<string> => {
    const outcome = await MAC_COMMAND_LINE.execute(command, { ctx, manuals, signal: new AbortController().signal, ...(key === undefined ? {} : { key }) });
    return outcome.text;
  };
}

const text = (words: string): Uint8Array => new TextEncoder().encode(words);
const pdf = (size: number): Uint8Array => Uint8Array.from({ length: size }, (_, at) => (at < 5 ? "%PDF-".charCodeAt(at) : (at * 7) % 251));

describe("sylo mac files-share", () => {
  test("keeps a text file from the Mac in Files with its name and words, from the source device, and tells the model which file it is", async () => {
    const notes = "Project Falcon: vendor delay on the sensor board.\nNext: confirm delivery with Brightline.";
    const mac = macWith({ [NOTES_PATH]: text(notes) });
    const files = fakeFiles({ held: [] });
    const said = await runner(mac, files)(`sylo mac files-share --path "${NOTES_PATH}"`, "turn-1");
    expect(said).not.toMatch(/^error /);
    expect(files.saved).toHaveLength(1);
    expect(files.saved[0]).toMatchObject({
      name: "Project-Falcon-notes-7731.txt",
      media: "text/plain",
      source: { kind: "device" },
      words: { text: notes, cut: false },
    });
    expect(Buffer.from(files.saved[0]?.bytes ?? []).toString()).toBe(notes);
    expect(said.split("\n")[0]).toMatch(
      /^Kept "~\/Documents\/QA\/Project-Falcon-notes-7731\.txt" from their Mac as a file in their Files: #fSaved\d+, "Project-Falcon-notes-7731\.txt", no folder, text, \d+ bytes, from a device, /,
    );
    expect(said).toContain("from Files on any of their devices");
    // The model reads where it went and how big it is, never what the file says.
    expect(said).not.toContain("Brightline");
    // The first part asks the Mac to read the file only if the folders the person chose let it be seen (device-host rule 99).
    expect(mac.calls).toEqual([{ op: "files_read_bytes", args: { path: NOTES_PATH, part: 1, folders: true } }]);
    expect(mac.keys).toEqual(["turn-1:mac-part:1"]);
  });

  test("reads a file of many parts one part after another, each with its own key, and keeps every byte; no part carries ask", async () => {
    const bytes = pdf(FILE_PART_BYTES * 2 + 900);
    const mac = macWith({ "~/Documents/lease": bytes });
    const files = fakeFiles({ held: [] });
    const said = await runner(mac, files)('sylo mac files-share --path "~/Documents/lease"', "k");
    expect(said).not.toMatch(/^error /);
    expect(mac.calls.map((call) => call.args)).toEqual(
      [1, 2, 3].map((part) => ({ path: "~/Documents/lease", part, ...(part === 1 ? { folders: true } : {}) })),
    );
    expect(mac.keys).toEqual(["k:mac-part:1", "k:mac-part:2", "k:mac-part:3"]);
    // A PDF keeps a name that says so, because a client opens a file by its type.
    expect(files.saved[0]).toMatchObject({ name: "lease.pdf", media: "application/pdf", source: { kind: "device" } });
    expect(files.saved[0]?.words).toBeUndefined();
    expect(Buffer.from(files.saved[0]?.bytes ?? []).equals(Buffer.from(bytes))).toBe(true);
    expect(said).toContain("lease.pdf");
  });

  test("keeps the first 100000 characters of a long text file as its words, marked cut, and the whole file as its bytes", async () => {
    const files = fakeFiles({ held: [] });
    await runner(macWith({ "~/Desktop/long.txt": text("a".repeat(100_001)) }), files)('sylo mac files-share --path "~/Desktop/long.txt"');
    expect(files.saved[0]?.bytes.length).toBe(100_001);
    expect(files.saved[0]?.words).toEqual({ text: "a".repeat(100_000), cut: true });
  });

  test("says a file over what Files keep is too big, in our own words, and keeps nothing", async () => {
    const files = fakeFiles({ held: [] });
    const said = await runner(
      macWith({}, () => ({ outcome: "refused", code: "too_large" })),
      files,
    )('sylo mac files-share --path "~/Movies/holiday.mov"');
    expect(said).toBe(`error limit_reached: ${SHARE_TOO_LARGE.message}\nhint: ${SHARE_TOO_LARGE.hint}`);
    expect(SHARE_TOO_LARGE.message).toMatch(/10 MB/);
    expect(files.saved).toEqual([]);
  });

  test("stops after the first part when the store has no room for a file of that size, before the rest is read", async () => {
    const mac = macWith({ "~/Documents/big.pdf": pdf(FILE_PART_BYTES * 3) });
    for (const [why, message] of [
      ["full", "The person's Drive is full, so nothing was kept."],
      ["task_cap", "This work has kept as many files as it may, so nothing more was kept."],
    ] as const) {
      mac.calls.length = 0;
      const files: Files = { ...fakeFiles({ held: [] }), room: async () => why };
      const said = await runner(mac, files)('sylo mac files-share --path "~/Documents/big.pdf"');
      expect(said, why).toMatch(why === "full" ? /^error drive_full: / : /^error limit_reached: /);
      expect(said, why).toContain(message);
      expect(mac.calls, why).toHaveLength(1);
    }
  });

  test("words a save the store refuses as sylo files save does, and keeps nothing", async () => {
    const files = fakeFiles({ held: [], refuse: "waiting_full" });
    const said = await runner(macWith({ "~/a.txt": text("hello") }), files)('sylo mac files-share --path "~/a.txt"');
    expect(said).toMatch(/^error limit_reached: Files waiting to be stored have filled the space they wait in, so nothing was kept\./);
    expect(files.saved).toEqual([]);
  });

  test("words the Mac's refusals in our own words: a secret store, a folder, no such file, a Mac too old, a call it won't hand out for, a missing permission", async () => {
    const answers: readonly [HostAnswer, string, string][] = [
      [
        { outcome: "refused", code: "not_allowed", detail: "secret_store" },
        "not_allowed",
        "That file is in a place where the Mac keeps keys or secrets, so Sylo doesn't hand it out.",
      ],
      [{ outcome: "refused", code: "not_found", detail: "not_a_file" }, "not_found", "That path is a folder or something other than a file."],
      [{ outcome: "refused", code: "not_found" }, "not_found", "Nothing is at that path on their Mac."],
      [{ outcome: "refused", code: "not_allowed" }, "not_allowed", "Their Mac won't hand out that file: it is in a folder they keep Sylo out of"],
      [{ outcome: "refused", code: "unsupported" }, "unavailable", "Their Mac doesn't offer that right now."],
      // A Mac before device host 1.19 does not know `folders`, refuses the call as `invalid_args` and reads nothing: it is too old, never a bad path.
      [{ outcome: "refused", code: "invalid_args" }, "unavailable", "Their Mac doesn't offer that right now."],
      [{ outcome: "refused", code: "needs_permission", detail: "full_disk_access" }, "needs_permission", "Full Disk Access"],
    ];
    for (const [answer, code, message] of answers) {
      const files = fakeFiles({ held: [] });
      const said = await runner(
        macWith({}, () => answer),
        files,
      )('sylo mac files-share --path "~/Documents/x.pdf"');
      expect(said.startsWith(`error ${code}: `), message).toBe(true);
      expect(said, message).toContain(message);
      expect(files.saved, message).toEqual([]);
    }
  });

  test("calls the Mac for nothing where Files are not kept, and for a path that is not a path", async () => {
    const mac = macWith({ "~/a.txt": text("hello") });
    const none = await runner(mac)('sylo mac files-share --path "~/a.txt"');
    expect(none).toMatch(/^error not_allowed: Files are not kept here\./);
    const files = fakeFiles({ held: [] });
    for (const path of ["Documents/a.txt", "~/../etc/passwd", "~/a//b"]) {
      expect(await runner(mac, files)(`sylo mac files-share --path "${path}"`), path).toMatch(
        new RegExp(`^error invalid_flag_value: ${SHARE_BAD_PATH.message.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`),
      );
    }
    expect(mac.calls).toEqual([]);
  });

  test("says a Mac's answer that is not a whole file is no file, and keeps nothing", async () => {
    const files = fakeFiles({ held: [] });
    const said = await runner(
      macWith({}, () => ({ outcome: "done", text: "not a header" })),
      files,
    )('sylo mac files-share --path "~/a.txt"');
    expect(said).toMatch(/^error unavailable: Their Mac's answer wasn't a whole file, so nothing was kept\./);
    expect(files.saved).toEqual([]);
  });
});
