// A file put onto the computer past 1 MiB (the browser-box spec, rules 204 to 207; the commands spec, rule 256): as a stream to a box of minor 43, its
// first part naming the whole file's SHA-256 and each later one the stream the box answered with; refused, with nothing sent or marked, to an older box.
import type { BrowserAnswer, BrowserCall } from "@sylo/cli/context";
import { ComputerRefused } from "@sylo/cli/context";
import type { Work } from "@sylo/loop/hosts";
import { decodeBase64url } from "@sylo/protocol/base64url";
import { COMPUTER_PART_BYTES, MAX_COMPUTER_PUT_BYTES, MAX_COMPUTER_STREAM_BYTES, STREAM_PUT_MINOR, WHOLE_PAGE_MINOR } from "@sylo/protocol/box/ops";
import { describe, expect, it } from "vitest";
import type { BoxStatus, HoldKind } from "../box/life.ts";
import type { BoxEndpoint } from "../box/platform.ts";
import { type ComputerPlace, Computers } from "./computers.ts";

// biome-ignore lint/security/noSecrets: an example stream id, not a secret
const STREAM = "0123456789abcdef0123456789abcdef";
const clean: ComputerPlace = { sliceEndsAt: () => undefined, limited: () => false };
const lane = "00000001-0000-4000-8000-000000000000";

/** A box that answers puts as rule 164 and rule 204 say, or as `answer` says for a part; every call kept with the marks held when it went. */
function harness(options: { minor?: number; answer?: (request: BrowserCall) => BrowserAnswer | undefined } = {}) {
  const held = new Map<string, unknown>();
  const calls: { readonly op: string; readonly args: BrowserCall["args"]; readonly marked: boolean }[] = [];
  const box = (request: BrowserCall): BrowserAnswer => {
    const own = options.answer?.(request);
    if (own !== undefined) {
      return own;
    }
    const { part, parts, size } = request.args as { part: number; parts: number; size: number };
    if (part < parts) {
      return { outcome: "done", text: JSON.stringify({ part, parts, ...(part === 1 && request.args.sha256 !== undefined ? { stream: STREAM } : {}) }) };
    }
    return { outcome: "done", text: JSON.stringify({ put: size }) };
  };
  const computers = new Computers({
    box: {
      endpoint: () => ({ start: "start-1" }) as BoxEndpoint,
      takeHold: async (_kind: HoldKind, _id: string) =>
        ({ state: "running", platform: "container", held: "idle", startedAt: 1000, image: "sha256:box" }) as BoxStatus,
      dropHold: async () => undefined,
    },
    bridge: {
      browser: (_work: Work) => ({
        call: async (request: BrowserCall) => {
          calls.push({ op: request.op, args: request.args, marked: (held.get("computer.box") as { outside?: true } | undefined)?.outside === true });
          return box(request);
        },
      }),
      ended: () => undefined,
      minor: options.minor ?? STREAM_PUT_MINOR,
    },
    storage: {
      kv: {
        get: <T>(key: string) => (held.has(key) ? structuredClone(held.get(key)) : undefined) as T | undefined,
        put: (key: string, value: unknown) => {
          held.set(key, structuredClone(value));
        },
      },
    },
    wakeAt: () => undefined,
    now: () => 5000,
    log: () => undefined,
  });
  return { put: (name: string, bytes: Uint8Array) => computers.forRun(lane, clean, undefined, true).put(name, bytes), calls, held };
}

function bytesOf(size: number): Uint8Array {
  const bytes = new Uint8Array(size);
  for (let at = 0; at < size; at++) {
    bytes[at] = (at * 7) % 253;
  }
  return bytes;
}

async function hex(bytes: Uint8Array): Promise<string> {
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes.slice())), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function refusal(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ComputerRefused) {
      return error.reason;
    }
    throw error;
  }
  throw new Error("it was put in");
}

describe("a file put in up to 1 MiB", () => {
  it("goes as rule 164's put to every box, naming no stream", async () => {
    for (const minor of [WHOLE_PAGE_MINOR, STREAM_PUT_MINOR]) {
      const { put, calls } = harness({ minor });
      await put("notes.md", bytesOf(MAX_COMPUTER_PUT_BYTES));
      expect(calls).toHaveLength(Math.ceil(MAX_COMPUTER_PUT_BYTES / COMPUTER_PART_BYTES));
      expect(calls.every((call) => call.args.sha256 === undefined && call.args.stream === undefined)).toBe(true);
    }
  });
});

describe("a file put in past 1 MiB (rule 204)", () => {
  it("goes as a stream: the first part names the whole's SHA-256, every later one the box's stream, in order, the parts adding up to the file", async () => {
    const bytes = bytesOf(MAX_COMPUTER_PUT_BYTES + COMPUTER_PART_BYTES + 17);
    const { put, calls } = harness();
    await put("deck.pdf", bytes);
    const parts = Math.ceil(bytes.length / COMPUTER_PART_BYTES);
    expect(calls.map((call) => call.args.part)).toEqual(Array.from({ length: parts }, (_, index) => index + 1));
    expect(calls[0]?.args).toMatchObject({ name: "deck.pdf", part: 1, parts, size: bytes.length, sha256: await hex(bytes) });
    expect(calls[0]?.args.stream).toBeUndefined();
    expect(calls.slice(1).every((call) => call.args.stream === STREAM && call.args.sha256 === undefined)).toBe(true);
    const sent = calls.map((call) => decodeBase64url(String(call.args.data)) ?? new Uint8Array());
    expect(sent.every((piece) => piece.length <= COMPUTER_PART_BYTES)).toBe(true);
    const joined = new Uint8Array(bytes.length);
    let at = 0;
    for (const piece of sent) {
      joined.set(piece, at);
      at += piece.length;
    }
    expect(at).toBe(bytes.length);
    expect(await hex(joined)).toBe(await hex(bytes));
    // Marked as holding outside content before the first part went, as every put is.
    expect(calls.every((call) => call.marked)).toBe(true);
  });

  it("to a box before minor 43 is refused as that computer's, and nothing is sent or marked", async () => {
    const { put, calls, held } = harness({ minor: WHOLE_PAGE_MINOR });
    expect(await refusal(put("deck.pdf", bytesOf(MAX_COMPUTER_PUT_BYTES + 1)))).toBe("older_computer");
    expect(calls).toEqual([]);
    expect((held.get("computer.box") as { outside?: boolean } | undefined)?.outside === true).toBe(false);
    expect((held.get("computer.folders") as { marks?: object } | undefined)?.marks ?? {}).toEqual({});
  });

  it("past 10 MiB is refused before anything is sent, whatever the box", async () => {
    const { put, calls } = harness();
    expect(await refusal(put("big.bin", bytesOf(MAX_COMPUTER_STREAM_BYTES + 1)))).toBe("too_large");
    expect(calls).toEqual([]);
  });

  it("says a disk with no room as such, and any other refusal, a first answer with no stream or a last that wrote other bytes as unavailable", async () => {
    const size = MAX_COMPUTER_PUT_BYTES + 1;
    const cases: [(request: BrowserCall) => BrowserAnswer | undefined, string][] = [
      [() => ({ outcome: "refused", code: "too_large", detail: "disk" }), "disk_full"],
      [() => ({ outcome: "refused", code: "busy" }), "unavailable"],
      [(request) => (request.args.part === 3 ? { outcome: "refused", code: "out_of_order" } : undefined), "unavailable"],
      [(request) => (request.args.part === 1 ? { outcome: "done", text: JSON.stringify({ part: 1, parts: 70 }) } : undefined), "unavailable"],
      [(request) => (request.args.part === request.args.parts ? { outcome: "done", text: JSON.stringify({ put: 5 }) } : undefined), "unavailable"],
      [(request) => (request.args.part === 2 ? { outcome: "lost" } : undefined), "unavailable"],
      // A middle part answered as another part, or as another stream's, and a first part answered with other parts than were sent.
      [(request) => (request.args.part === 2 ? { outcome: "done", text: JSON.stringify({ part: 5, parts: 70 }) } : undefined), "unavailable"],
      [(request) => (request.args.part === 3 ? { outcome: "done", text: JSON.stringify({ part: 3, parts: 71 }) } : undefined), "unavailable"],
      [(request) => (request.args.part === 4 ? { outcome: "done", text: JSON.stringify({ put: 1 }) } : undefined), "unavailable"],
      [(request) => (request.args.part === 1 ? { outcome: "done", text: JSON.stringify({ part: 1, parts: 71, stream: STREAM }) } : undefined), "unavailable"],
    ];
    for (const [answer, reason] of cases) {
      const { put, calls } = harness({ answer });
      expect(await refusal(put("deck.pdf", bytesOf(size))), reason).toBe(reason);
      // Nothing more is sent after the part that was refused.
      expect(calls.at(-1)?.args.part).toBe(calls.length);
    }
  });
});
