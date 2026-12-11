// Every picture in a session's transcript reaches the thread as a tile in the right message (the guard of "Remote does not show pictures that are in a session's
// transcript"). The lines are the test host's: the same as the Mac writes them for a typed turn with a picture block, a turn the Sylo Pod relayed with a picture it
// names, and a tool result that held an image (device-host spec, rule 45), numbered by their raw line in the transcript.
import { describe, expect, it } from "vitest";

import type { AssistantItem, UserItem } from "@/features/chat/store";

import { parseHostBlock } from "./harness";
import { createStamps, itemsOf } from "./items";
import { foldLines, pictureId, pictureOfId } from "./model";
import { type Record_, transcriptHost } from "./transcript-host";

const PNG = "iVBORw0KGgo=";
const block = (name: string) => ({ type: "image", source: { type: "base64", media_type: "image/png", data: PNG }, name });

const records: Record_[] = [
  { type: "user", message: { role: "user", content: [{ type: "text", text: "What do these show?" }, block("a"), block("b")] } },
  { type: "assistant", message: { content: [{ type: "text", text: "A sunset and a checker." }] } },
  {
    type: "user",
    isMeta: true,
    origin: { kind: "peer", from: "uds:sylo-pod:abc" },
    message: {
      role: "user",
      content:
        "Another Claude session sent a message:\nRemote is failing to load earlier messages.\n\n[Sylo attached 1 file to this message.]\nAttachment 1 of 1: Pasted image 2026-11-10 01.48.25.png (image/png) — /Users/maya/.sylo3-development/pod-data/drive/shared/chat/conv_1/x.png",
    },
  },
  { type: "assistant", message: { content: [{ type: "tool_use", name: "Read", input: { file_path: "docs/chart.png" } }] } },
  {
    type: "user",
    message: {
      content: [{ type: "tool_result", tool_use_id: "t", content: [{ type: "image", source: { type: "base64", media_type: "image/png", data: PNG } }] }],
    },
  },
  { type: "assistant", message: { content: [{ type: "text", text: "That is the chart." }] } },
];

const stamps = () => createStamps(() => 1_000, 0, 5);
const lines = transcriptHost(records).read({ last: true }).lines;
const rows = foldLines(lines, { harness: "claude", working: false });
const items = itemsOf(rows, { state: "waiting", stamps: stamps() });
const users = items.filter((it): it is UserItem => it.kind === "user");
const turns = items.filter((it): it is AssistantItem => it.kind === "assistant");

describe("the host's lines for a transcript's pictures", () => {
  it("names each picture by its raw line, its place and its type, and puts no bytes in a line", () => {
    expect(lines).toContain("picture: 1 1 image/png picture.png");
    expect(lines).toContain("picture: 1 2 image/png picture.png");
    expect(lines).toContain("picture: 3 1 image/png Pasted image 2026-11-10 01.48.25.png");
    expect(lines).toContain("picture: 5 1 image/png picture.png");
    expect(lines.some((line) => line.includes(PNG))).toBe(false);
  });

  it("reads a picture line strictly: a number the Mac could not have written, a type it does not serve or odd words are no picture", () => {
    expect(parseHostBlock("picture: 12 3 image/webp a b.webp")).toEqual({ kind: "picture", line: 12, n: 3, mime: "image/webp", name: "a b.webp" });
    for (const odd of [
      "picture: 0 1 image/png a.png",
      "picture: 1000001 1 image/png a.png",
      "picture: 4 13 image/png a.png",
      "picture: 4 0 image/png a.png",
      "picture: 4 1 image/svg+xml a.svg",
      "picture: 4 1 image/png",
      "picture: x 1 image/png a.png",
      "Picture: 4 1 image/png a.png",
    ]) {
      expect(parseHostBlock(odd), odd).toBeUndefined();
    }
    // the program's words cannot make one: they are a `says:` block
    expect(parseHostBlock("says: picture: 4 1 image/png a.png")?.kind).toBe("says");
  });
});

describe("a person's turn with pictures in the thread", () => {
  it("draws a typed turn's image blocks as image attachments on the person's bubble, without the [picture] words", () => {
    const typed = users[0];
    expect(typed?.text).toBe("What do these show?");
    expect(typed?.attachments?.map((a) => [a.kind, a.id, a.mime])).toEqual([
      ["image", pictureId(1, 1, false), "image/png"],
      ["image", pictureId(1, 2, false), "image/png"],
    ]);
    expect(typed?.attachments?.[0]?.id).toBe("tp:1:1");
  });

  it("draws the picture a Sylo relay names on the relayed turn, whose words stay", () => {
    const relayed = users[1];
    expect(relayed?.text).toBe("Remote is failing to load earlier messages.");
    expect(relayed?.attachments).toHaveLength(1);
    expect(relayed?.attachments?.[0]).toMatchObject({ id: "tp:3:1", name: "Pasted image 2026-11-10 01.48.25.png", kind: "image", mime: "image/png" });
  });

  it("gives a bubble of pictures alone no words", () => {
    const alone = foldLines(["you said: [picture]", "picture: 7 1 image/png a.png"], { harness: "claude", working: false });
    expect(alone).toMatchObject([{ kind: "you", text: "", attachments: [{ id: "tp:7:1" }] }]);
  });

  it("takes off one [picture] word for each tile and keeps the other markers", () => {
    const rows2 = foldLines(["you said: [picture] [PDF] [picture] look", "picture: 7 1 image/png a.png", "picture: 7 2 image/png b.png"], {
      harness: "claude",
      working: false,
    });
    expect(rows2).toMatchObject([{ kind: "you", text: "[PDF] look", attachments: [{ id: "tp:7:1" }, { id: "tp:7:2" }] }]);
  });

  it("does not double the pictures of a send this device made: it draws its own copy", () => {
    const own = [{ kind: "image" as const, id: "att-1", name: "mine.png", mime: "image/png", size: 10 }];
    const rows3 = foldLines(["you said: [picture] hi", "picture: 9 1 image/png mine.png"], {
      harness: "claude",
      working: false,
      taken: [{ line: 0, block: 0, id: "s1", attachments: own }],
    });
    expect(rows3).toMatchObject([{ kind: "you", key: "sent-s1", attachments: own }]);
  });

  it("never attaches a picture across lines: a picture belongs to the record whose blocks it follows", () => {
    const rows4 = foldLines(["you said: first", "says: ok", "you said: second", "picture: 4 1 image/png a.png"], { harness: "claude", working: false });
    const you = rows4.filter((r) => r.kind === "you");
    expect(you[0]).not.toHaveProperty("attachments");
    expect(you[1]).toMatchObject({ text: "second", attachments: [{ id: "tp:4:1" }] });
  });

  it("marks the pictures of the conversation a run carries on, which are of the earlier session", () => {
    const earlier = foldLines([], { harness: "claude", working: false, earlier: ["you said: old", "picture: 8 1 image/png a.png"] });
    expect(earlier).toMatchObject([{ kind: "you", attachments: [{ id: "tp:e8:1" }] }]);
    expect(pictureOfId("tp:e8:1")).toEqual({ earlier: true, line: 8, n: 1 });
    expect(pictureOfId("tp:8:1")).toEqual({ earlier: false, line: 8, n: 1 });
    expect(pictureOfId("x:8:1")).toBeUndefined();
  });
});

describe("a tool result's picture in the thread", () => {
  it("reaches the assistant item's pictures, whether or not the tool calls are drawn", () => {
    const pictured = turns.find((t) => t.pictures !== undefined);
    expect(pictured?.pictures?.map((p) => p.id)).toEqual(["tp:5:1"]);
    const withLedger = itemsOf(rows, { state: "waiting", stamps: stamps(), tools: true }).filter((it): it is AssistantItem => it.kind === "assistant");
    const ledger = withLedger.find((t) => t.pictures !== undefined);
    expect(ledger?.pictures?.map((p) => p.id)).toEqual(["tp:5:1"]);
    expect(ledger?.steps).toHaveLength(1);
    // the words that follow stay the same turn's words, under the picture
    expect(pictured?.text).toBe("That is the chart.");
  });

  it("lays a picture on the step that result closed", () => {
    const folded = foldLines(["uses Read: a.png", "tool returned: ", "picture: 5 1 image/png a.png"], { harness: "claude", working: false });
    expect(folded).toMatchObject([{ kind: "steps", steps: [{ status: "done", pictures: [{ id: "tp:5:1" }] }] }]);
  });
});

describe("a picture with no block of its record on the page", () => {
  it("is dropped at the head of a page, never a stray Result step or a picture of the wrong message", () => {
    expect(foldLines(["picture: 5 1 image/png a.png", "says: hello"], { harness: "claude", working: false })).toMatchObject([{ kind: "says", text: "hello" }]);
    const rows = foldLines(["picture: 5 1 image/png a.png"], { harness: "claude", working: false });
    expect(rows).toEqual([]);
  });

  it("is dropped at the head of the earlier conversation's page, and the thread's own first lines are not its pictures", () => {
    const rows = foldLines(["you said: now", "picture: 9 1 image/png b.png"], {
      harness: "claude",
      working: false,
      earlier: ["picture: 2 1 image/png a.png", "you said: old"],
    });
    expect(rows).toMatchObject([
      { kind: "you", text: "old" },
      { kind: "you", text: "now", attachments: [{ id: "tp:9:1" }] },
    ]);
    expect(rows[0]).not.toHaveProperty("attachments");
  });
});
