// The "+" on a row of the data plane: a live session the computer lists as written by another program (`writer: peer`) still offers pictures and files, as the computer
// takes them for a terminal session of the person's own, and stays off only where the owning program is known to be another program of Sylo.
import { describe, expect, it, vi } from "vitest";

vi.mock("expo-router", () => ({ router: { setParams: () => undefined, replace: () => undefined } }));
vi.mock("react-native", () => ({ Platform: { OS: "ios" } }));

import { offersAttach } from "../attach";
import type { CodeSource } from "../source";
import { sessionOfRow } from "./sessions";

const live = { kind: "live", takesAttachments: () => true, takesSessionAttachments: () => true } as unknown as CodeSource;

describe("the + on a session the computer lists as written by another program", () => {
  const row = {
    session: "6f1c2b3a-4d5e-4f60-8a71-92b3c4d5e6f7",
    hostId: "h1",
    folder: "~/work",
    title: "Fix",
    state: "idle" as const,
    lastActivityAt: 1,
    program: "claude" as const,
    writer: "peer" as const,
  };
  it("is offered for a live session whose row says `writer: peer` and names no owning program (a terminal session of the person's own)", () => {
    const session = sessionOfRow(row as never, "h1");
    expect(session.deliver).toBe(true);
    expect(offersAttach(session, live, false)).toBe(true);
  });
  it("stays off where the owning program is known to be another program of Sylo", () => {
    expect(offersAttach({ ...sessionOfRow(row as never, "h1"), elsewhere: { program: "rs" as const } }, live, false)).toBe(false);
  });
});
