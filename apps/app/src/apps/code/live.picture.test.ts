// A picture of a session's transcript over the wire: `remote_picture` goes out only where the connection speaks `remote_transcript_pictures`; where it does not, the
// answer is `unsupported` at once (nothing sent, nothing waited for, no retry loop). The answer is a file part, or the host's refusal.
import type { ClientFrame, ServerFrame } from "@sylo/protocol/client/frames";
import { describe, expect, it, vi } from "vitest";

import { createLive, type RemoteLink } from "./live";

let counter = 0;
vi.mock("@/core/platform/random", () => ({ newId: () => `pic-${++counter}` }));

function link(speaks: boolean, welcomed?: boolean) {
  const listeners = new Set<(frame: ServerFrame) => void>();
  const sent: ClientFrame[] = [];
  const self: RemoteLink & { sent: ClientFrame[]; push(frame: ServerFrame): void } = {
    sent,
    push: (frame) => {
      for (const l of listeners) l(frame);
    },
    send: (frame) => {
      sent.push(frame);
      return true;
    },
    onFrame: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    takesPictures: () => speaks,
    ...(welcomed === undefined ? {} : { welcomed: () => welcomed }),
    hosts: () => [{ id: "h1", label: "Studio", online: true }],
    onHosts: () => () => {},
    asks: () => [],
    onAsks: () => () => {},
    decide: () => Promise.resolve(true),
  };
  return self;
}

describe("asking for a picture of a session's transcript", () => {
  it("sends remote_picture with the host, session, line, place and part, and gives the part that answers it", async () => {
    const l = link(true);
    const source = createLive(l);
    const answer = source.picture?.("h1", "00000000-0000-4000-8000-000000000001", 320678, 1, 1);
    const frame = l.sent.at(-1) as unknown as Record<string, unknown>;
    expect(frame).toMatchObject({ type: "remote_picture", hostId: "h1", session: "00000000-0000-4000-8000-000000000001", line: 320678, n: 1, part: 1 });
    l.push({ type: "remote_file_part", requestId: frame.requestId as string, name: "picture-1.png", size: 3, part: 1, parts: 1, data: "AQID" } as ServerFrame);
    expect(await answer).toEqual({ ok: true, name: "picture-1.png", size: 3, part: 1, parts: 1, data: "AQID" });
    source.dispose();
  });

  it("gives the host's refusal as it came", async () => {
    const l = link(true);
    const source = createLive(l);
    const answer = source.picture?.("h1", "00000000-0000-4000-8000-000000000001", 7, 2, 1);
    const frame = l.sent.at(-1) as unknown as Record<string, unknown>;
    l.push({ type: "remote_result", requestId: frame.requestId as string, outcome: "failed", code: "not_found" } as ServerFrame);
    expect(await answer).toEqual({ ok: false, code: "not_found" });
    source.dispose();
  });

  it("settles as unsupported at once, sending nothing, where the connection does not speak the capability", async () => {
    const l = link(false);
    const source = createLive(l);
    const before = l.sent.length;
    expect(await source.picture?.("h1", "00000000-0000-4000-8000-000000000001", 7, 1, 1)).toEqual({ ok: false, code: "unsupported" });
    expect(l.sent).toHaveLength(before);
    source.dispose();
  });

  it("is a failure a tap can retry, not 'unsupported', before the welcome has said what the connection takes", async () => {
    const l = link(false, false);
    const source = createLive(l);
    expect(await source.picture?.("h1", "00000000-0000-4000-8000-000000000001", 7, 1, 1)).toEqual({ ok: false, code: "offline" });
    expect(l.sent).toHaveLength(0);
    source.dispose();
  });

  it("is unsupported once the welcome has come and the capability is not in it", async () => {
    const l = link(false, true);
    const source = createLive(l);
    expect(await source.picture?.("h1", "00000000-0000-4000-8000-000000000001", 7, 1, 1)).toEqual({ ok: false, code: "unsupported" });
    source.dispose();
  });
});
