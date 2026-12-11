// A file read whole on the data plane: the bar starts at the answer (the size is known before a byte), the wait is for silence and not for the whole file,
// and what comes in parts arrives whole.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("react-native", () => ({ AppState: { addEventListener: () => ({ remove: () => undefined }) }, Platform: { OS: "ios" } }));
vi.mock("expo-router", () => ({ router: { setParams: () => undefined, replace: () => undefined } }));

import { ASK_WAIT_MS, BLOB_FIRST_MS, createTransport, type StreamLink } from "./transport";
import { type DataFrame, encodePart } from "./wire";

const HOST = "h1";
const KEY = { hostId: HOST, session: "s0" };

function rig() {
  const sent: Record<string, unknown>[] = [];
  let emit: (f: DataFrame) => void = () => undefined;
  let emitBinary: (b: Uint8Array) => void = () => undefined;
  const link: StreamLink = {
    send: (f) => {
      sent.push(f);
      return true;
    },
    onFrame: (l) => {
      emit = l;
      return () => undefined;
    },
    onBinary: (l) => {
      emitBinary = l;
      return () => undefined;
    },
    takesStream: () => true,
    hostIds: () => [HOST],
  };
  const transport = createTransport(link, async () => ({ state: "written" }));
  const open = () => sent.find((f) => f.type === "data_open" && f.kind === "remote_blob");
  return {
    transport,
    sent,
    open,
    ok: (bytes: number) => emit({ type: "data_ok", chan: open()?.chan as number, bytes, mediaType: "image/png" } as DataFrame),
    part: (n: number, last: boolean, size: number) => emitBinary(encodePart(open()?.chan as number, n, last, new Uint8Array(size).fill(n))),
  };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("a whole file on the data plane", () => {
  it("tells its size at the answer, then the bytes as each part comes, and gives the file whole", async () => {
    const r = rig();
    const seen: string[] = [];
    const asked = r.transport.blob(KEY, { id: "path:~/a/big.png" }, (got, of) => seen.push(`${got}/${of}`));
    r.ok(300);
    r.part(1, false, 100);
    r.part(2, false, 100);
    r.part(3, true, 100);
    const got = await asked;
    expect(seen).toEqual(["0/300", "100/300", "200/300", "300/300"]);
    expect(got.ok && got.bytes.length).toBe(300);
  });

  it("an aborted ask sends data_close, takes no further part and answers unreachable", async () => {
    const r = rig();
    const ctl = new AbortController();
    const seen: string[] = [];
    const asked = r.transport.blob(KEY, { id: "path:~/a/big.png" }, (got) => seen.push(String(got)), ctl.signal);
    r.ok(300);
    r.part(1, false, 100);
    const chan = r.open()?.chan;
    ctl.abort();
    r.part(2, false, 100);
    expect(await asked).toEqual({ ok: false, code: "unreachable" });
    expect(seen).toEqual(["0", "100"]);
    expect(r.sent.filter((f) => f.type === "data_close" && f.chan === chan)).toHaveLength(1);
  });

  it("waits for silence, not for the whole: a file whose parts keep coming past the ask's wait still arrives, and one that goes quiet is called unreachable", async () => {
    const r = rig();
    const asked = r.transport.blob(KEY, { id: "path:~/a/big.png" });
    r.ok(400);
    for (let n = 1; n <= 3; n += 1) {
      await vi.advanceTimersByTimeAsync(ASK_WAIT_MS * 2 - 1_000);
      r.part(n, false, 100);
    }
    await vi.advanceTimersByTimeAsync(ASK_WAIT_MS * 2 - 1_000);
    r.part(4, true, 100);
    expect((await asked).ok).toBe(true);

    const quiet = rig();
    const lost = quiet.transport.blob(KEY, { id: "path:~/a/big.png" });
    quiet.ok(400);
    quiet.part(1, false, 100);
    await vi.advanceTimersByTimeAsync(ASK_WAIT_MS * 2 + 1);
    expect(await lost).toMatchObject({ ok: false, code: "unreachable" });
    expect(quiet.sent.some((f) => f.type === "data_close")).toBe(true);
  });

  it("a computer that never answers the open is called unreachable at its first answer's wait, so the parts path serves the file and the bar is not left at 0%", async () => {
    const r = rig();
    const seen: string[] = [];
    const asked = r.transport.blob(KEY, { id: "path:~/a/pic.png" }, (got, of) => seen.push(`${got}/${of}`));
    await vi.advanceTimersByTimeAsync(BLOB_FIRST_MS + 1);
    expect(await asked).toEqual({ ok: false, code: "unreachable" });
    expect(seen).toEqual([]);
    expect(r.sent.some((f) => f.type === "data_close")).toBe(true);
    expect(BLOB_FIRST_MS).toBeLessThan(ASK_WAIT_MS);
  });

  it("once the computer has answered, the first answer's wait is over and a slow first part is still waited for", async () => {
    const r = rig();
    const asked = r.transport.blob(KEY, { id: "path:~/a/pic.png" });
    await vi.advanceTimersByTimeAsync(BLOB_FIRST_MS - 1_000);
    r.ok(100);
    await vi.advanceTimersByTimeAsync(BLOB_FIRST_MS + 5_000);
    r.part(1, true, 100);
    expect((await asked).ok).toBe(true);
  });
});
