// Words that never reached the Mac are no verdict on them: before the welcome has said what the connection takes, and when the link could not carry the frame, a send
// answers as unreachable (the outbox waits and sends again), never as a refusal (which the thread draws as "Not sent").
import type { ClientFrame, ServerFrame } from "@sylo/protocol/client/frames";
import { describe, expect, it, vi } from "vitest";

import { answerOf } from "./link";
import { createLive, type RemoteLink } from "./live";

/** What the thread makes of it: the words wait for the link, and nothing says Not sent. */
const UNREACHABLE = { state: "unreachable", code: "offline" };

let counter = 0;
vi.mock("@/core/platform/random", () => ({ newId: () => `ref-${++counter}` }));

const SESSION = { hostId: "h1", session: "00000000-0000-4000-8000-000000000001" } as never;

function link(over: Partial<RemoteLink> & { carries?: boolean } = {}) {
  const sent: ClientFrame[] = [];
  const listeners = new Set<(frame: ServerFrame) => void>();
  const { carries = true, ...rest } = over;
  const self: RemoteLink & { sent: ClientFrame[] } = {
    sent,
    send: (frame) => {
      if (!carries) return false;
      sent.push(frame);
      return true;
    },
    onFrame: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    hosts: () => [{ id: "h1", label: "Studio", online: true }],
    onHosts: () => () => {},
    asks: () => [],
    onAsks: () => () => {},
    decide: () => Promise.resolve(true),
    ...rest,
  };
  return self;
}

const ATTACHED = ["a1"];

describe("a send that has no verdict is never a refusal", () => {
  it("before the welcome, a picture send waits as offline whatever the link has not said yet", async () => {
    const l = link({ welcomed: () => false, takesSessionAttach: () => false });
    const source = createLive(l);
    expect(answerOf(await source.send(SESSION, "look", undefined, ATTACHED, "k1"), undefined)).toEqual(UNREACHABLE);
    expect(l.sent).toHaveLength(0);
    source.dispose();
  });

  it("before the welcome, words with no text and a picture, and an ask again, wait as offline too", async () => {
    const l = link({ welcomed: () => false, takesAttachAlone: () => false, takesSendOnce: () => false });
    const source = createLive(l);
    expect(answerOf(await source.send(SESSION, "", undefined, ATTACHED, "k2"), undefined)).toEqual(UNREACHABLE);
    expect(answerOf(await source.send(SESSION, "again", undefined, undefined, "k3", "check"), undefined)).toEqual(UNREACHABLE);
    source.dispose();
  });

  it("after the welcome, a capability the link does not have is still the refusal it was", async () => {
    const l = link({ welcomed: () => true, takesSessionAttach: () => false });
    const source = createLive(l);
    expect(await source.send(SESSION, "look", undefined, ATTACHED, "k4")).toEqual({ ok: false, code: "unsupported", refused: true });
    source.dispose();
  });

  it("before the welcome, a start that carries pictures waits as offline", async () => {
    const l = link({ welcomed: () => false, takesSessionAttach: () => false });
    const source = createLive(l);
    expect(answerOf(await source.start({ hostId: "h1", folder: "/work", text: "go", attachments: ATTACHED, key: "s1" } as never), undefined)).toEqual(
      UNREACHABLE,
    );
    source.dispose();
  });

  it("a frame the link could not carry is unreachable, never refused", async () => {
    const l = link({ carries: false, welcomed: () => true });
    const source = createLive(l);
    const out = await source.send(SESSION, "hello", undefined, undefined, "k5");
    expect(answerOf(out, undefined)).toEqual(UNREACHABLE);
    source.dispose();
  });
});
