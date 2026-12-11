import type { ArtifactRef } from "@sylo/protocol/client/artifacts";
import type { MessageFrame } from "@sylo/protocol/client/frames";
import type { ChatEvent } from "@sylo/protocol/client/session";
import { describe, expect, it } from "vitest";

import { shownEvent, shownEvents } from "./shown-refs.ts";

/** What an earlier Sylo kept: a prompt cut on a code point at 120, in the middle of "friendly". */
const OLD = "A hedgehog sitting in a patch of autumn leaves, warm late-afternoon light, soft watercolour illustration, cozy and frien";
const CLEAN = "A hedgehog sitting in a patch of autumn leaves, warm late-afternoon light, soft watercolour illustration, cozy and…";

const ref = (over: Partial<ArtifactRef> = {}): ArtifactRef => ({
  id: "pic".padEnd(22, "-"),
  kind: "picture",
  format: "webp",
  title: OLD,
  version: 1,
  state: "ready",
  excerpt: "512x384",
  bytes: 10,
  at: "2026-10-26T09:00:00.000Z",
  changedAt: "2026-10-26T09:00:00.000Z",
  kept: false,
  ...over,
});
const sylo = (artifacts: ArtifactRef[]): MessageFrame => ({ type: "message", seq: 2, at: 1, from: "sylo", text: "Here.", messageId: "m-2", artifacts });

describe("a stored title, cleaned where a reference enters the app", () => {
  it("a message's cards, an artifact, a library page, an op's answer and a page around a message all carry the word-cut title", () => {
    const events: ChatEvent[] = [
      { kind: "message", message: sylo([ref()]) },
      { kind: "artifact", artifact: ref() },
      {
        kind: "artifacts_page",
        requestId: "r",
        outcome: "answered",
        artifacts: [ref(), ref({ id: "doc".padEnd(22, "-"), kind: "document", format: "md", title: "Report" })],
      },
      { kind: "artifact_result", opId: "o", outcome: "done", artifact: ref() },
      {
        kind: "messages_around",
        requestId: "a",
        outcome: "answered",
        page: {
          type: "messages_page",
          requestId: "a",
          messages: [{ ...sylo([ref()]), type: undefined } as never],
          found: true,
          moreBefore: false,
          moreAfter: false,
        },
      },
    ];
    const [message, artifact, page, result, around] = shownEvents(events) as [ChatEvent, ChatEvent, ChatEvent, ChatEvent, ChatEvent];
    expect(message).toMatchObject({ message: { artifacts: [{ title: CLEAN }] } });
    expect(artifact).toMatchObject({ artifact: { title: CLEAN } });
    expect(page).toMatchObject({ artifacts: [{ title: CLEAN }, { title: "Report" }] });
    expect(result).toMatchObject({ artifact: { title: CLEAN } });
    expect(around).toMatchObject({ page: { messages: [{ artifacts: [{ title: CLEAN }] }] } });
  });

  it("changes only the title: every other member of the reference and the message is as it came", () => {
    const event = shownEvent({ kind: "message", message: sylo([ref()]) });
    expect(event).toEqual({ kind: "message", message: sylo([ref({ title: CLEAN })]) });
  });

  it("keeps the identity of what it did not change, so a screen comparing by reference sees nothing new", () => {
    const events: ChatEvent[] = [
      { kind: "message", message: sylo([ref({ title: "Short" })]) },
      { kind: "artifacts_page", requestId: "r", outcome: "refused", code: "busy" },
      { kind: "artifact_result", opId: "o", outcome: "refused", code: "not_found" },
      { kind: "artifact_gone", id: "x" },
    ];
    expect(shownEvents(events)).toBe(events);
    for (const e of events) {
      expect(shownEvent(e)).toBe(e);
    }
    // a clean title that fills the limit with its ellipsis is already shown
    const clean = { kind: "artifact", artifact: ref({ title: CLEAN }) } satisfies ChatEvent;
    expect(shownEvent(clean)).toBe(clean);
  });

  it("is idempotent: a title shown once is shown the same again (the chat a launch kept is cleaned again on the next)", () => {
    const once = shownEvent({ kind: "artifact", artifact: ref() });
    expect(shownEvent(once)).toBe(once);
  });
});
