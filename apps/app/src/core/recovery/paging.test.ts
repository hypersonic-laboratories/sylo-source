// The account's chain of heads, read from the backend to its last page by the recovery and by both sides of a pairing: it ends when the backend names
// no next page, holds to the spec's 1000 heads, and a cursor that does not move on or comes back is refused.
import { encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, it } from "vitest";
import type { FetchFn } from "../device/enroll.ts";
import { approverBackend, joinerBackend } from "../pairing/backend.ts";
import { fetchChain } from "./backend.ts";

const ORIGIN = "https://api.example.com";
/** `get_bundle` serves 100 heads to a page by default (backend API spec, rule 23). */
const PAGE = 100;
const head = (i: number) => encodeBase64url(new Uint8Array([1, i % 256, Math.floor(i / 256)]));

function backend(total: number) {
  const asked: string[] = [];
  const fetch: FetchFn = async (url) => {
    asked.push(String(url));
    const from = Number(new URL(url).searchParams.get("from") ?? "0");
    const last = Math.min(from + PAGE, total);
    return Response.json({ heads: Array.from({ length: Math.max(0, last - from) }, (_, i) => head(from + i)), ...(last < total ? { next: last } : {}) });
  };
  return { asked, fetch };
}

/** A backend whose pages name these cursors in turn (the last again after them) and hold one head each. */
function stuck(cursors: readonly number[]) {
  const asked: string[] = [];
  let n = 0;
  const fetch: FetchFn = async (url) => {
    asked.push(String(url));
    return Response.json({ heads: [head(n)], next: cursors[Math.min(n++, cursors.length - 1)] });
  };
  return { asked, fetch };
}

/** A backend that never ends: every page holds no head and names a higher next cursor, or holds one head. */
function endless(heads: 0 | 1) {
  const asked: string[] = [];
  const fetch: FetchFn = async (url) => {
    asked.push(String(url));
    if (asked.length > 3000) {
      throw new Error("a listing that never ends was still being read");
    }
    const n = asked.length;
    return Response.json({ heads: heads === 0 ? [] : [head(n)], next: n });
  };
  return { asked, fetch };
}

/** The three readers of the chain: the recovery's, the approving device's and the joining one's. */
const readers: readonly [string, (fetch: FetchFn) => Promise<readonly Uint8Array[] | "refused">][] = [
  [
    "the recovery's",
    (fetch) =>
      fetchChain({ origin: ORIGIN, backendToken: async () => "token", fetch }).catch((error: unknown) => {
        if (error instanceof Error && error.name === "BackendUnreachable") {
          return "refused";
        }
        throw error;
      }),
  ],
  [
    "the approver's",
    async (fetch) => {
      const read = await approverBackend({ apiOrigin: ORIGIN, backendToken: async () => "token", fetch }).chain();
      return read.ok ? read.value : "refused";
    },
  ],
  [
    "the joiner's",
    async (fetch) => {
      const read = await joinerBackend({ apiOrigin: ORIGIN, edgeOrigin: "https://edge.example.com", fetch }).chain("token");
      return read.ok ? read.value : "refused";
    },
  ],
];

describe.each(readers)("%s read of the chain", (_name, read) => {
  it("comes back whole at the spec's most, 1000 heads", async () => {
    const { fetch, asked } = backend(1000);
    expect(await read(fetch)).toHaveLength(1000);
    expect(asked).toHaveLength(10);
  });

  it("is refused past the 1000 heads a chain can hold", async () => {
    expect(await read(backend(1001).fetch)).toBe("refused");
  });

  it("is refused when the cursor does not move on, after the second ask", async () => {
    const { fetch, asked } = stuck([100]);
    expect(await read(fetch)).toBe("refused");
    expect(asked).toHaveLength(2);
  });

  it("is refused when the cursor comes back", async () => {
    const { fetch, asked } = stuck([100, 200, 100]);
    expect(await read(fetch)).toBe("refused");
    expect(asked).toHaveLength(3);
  });

  it("is refused at the first empty page that names a next, not read on for ever", async () => {
    const { fetch, asked } = endless(0);
    expect(await read(fetch)).toBe("refused");
    expect(asked).toHaveLength(1);
  });

  it("is refused by a backend that never ends, one head a page, by the 1000 heads or pages a chain can hold", async () => {
    const { fetch, asked } = endless(1);
    expect(await read(fetch)).toBe("refused");
    expect(asked.length).toBeLessThanOrEqual(1001);
  });
});
