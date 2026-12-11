// What a SendUserFile call handed the person arrives in the thread as a gallery: a grid of tiles, one for each picture it named, with the words it sent under them (the
// guard of "Remote shows the pictures a session sends, as Sylo RS does"). The lines are the test host's: the same as the Mac writes them for an assistant record whose
// tool call is SendUserFile (device-host spec, rule 45 and 119): the call's own block, then a `sent: <n> <count> <caption>` block for each call, then a `picture:` block for
// each of the files that is a picture.
import { encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, it } from "vitest";

import type { AssistantItem } from "@/features/chat/store";

import { parseHostBlock } from "./harness";
import { createStamps, itemsOf } from "./items";
import { foldLines } from "./model";
import { type Record_, transcriptHost } from "./transcript-host";

const PNG = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]);
const CAPTION = "Site plan, ground floor and elevation at 300 dpi, then four concept renders.";
const names = ["plan", "floor", "elevation", "entrance", "lobby", "gate", "tower"];
const FILES = Object.fromEntries(names.map((name) => [`/Users/maya/work/${name}.png`, PNG]));

const sent = (files: readonly string[], caption?: string): Record_ => ({
  type: "assistant",
  message: {
    content: [{ type: "tool_use", name: "SendUserFile", input: { files, ...(caption === undefined ? {} : { caption }), status: "normal", display: "render" } }],
  },
});
const delivered = (n: number): Record_ => ({
  type: "user",
  message: { content: [{ type: "tool_result", tool_use_id: "t", content: `${n} files delivered to user.` }] },
});

const records: Record_[] = [
  { type: "user", message: { content: "Send me the drawings" } },
  sent(
    names.map((name) => `/Users/maya/work/${name}.png`),
    CAPTION,
  ),
  delivered(7),
  { type: "assistant", message: { content: [{ type: "text", text: "Yes. I have sent you the drawings." }] } },
];

const stamps = () => createStamps(() => 1_000, 0, 5);
const host = transcriptHost(records, FILES);
const lines = host.read({ last: true }).lines;
const turnsOf = (list: readonly string[], tools = false) =>
  itemsOf(foldLines(list, { harness: "claude", working: false }), { state: "waiting", stamps: stamps(), tools }).filter(
    (it): it is AssistantItem => it.kind === "assistant",
  );

describe("the host's lines for a SendUserFile call", () => {
  it("names which pictures of the line are the call's and its caption, then each picture, and puts no path or bytes in a line", () => {
    expect(lines).toContain(`sent: 1 7 ${CAPTION}`);
    expect(lines.filter((line) => line.startsWith("picture: 2 "))).toEqual(names.map((name, i) => `picture: 2 ${i + 1} image/png ${name}.png`));
    expect(lines.some((line) => line.includes("/Users/maya"))).toBe(false);
    // the `sent:` block comes before the pictures of its record
    expect(lines.indexOf(`sent: 1 7 ${CAPTION}`)).toBeLessThan(lines.indexOf("picture: 2 1 image/png plan.png"));
  });

  it("reads a sent line strictly", () => {
    expect(parseHostBlock("sent: 1 3 Here you go")).toEqual({ kind: "sent", n: 1, count: 3, caption: "Here you go" });
    expect(parseHostBlock("sent: 4 2")).toEqual({ kind: "sent", n: 4, count: 2, caption: "" });
    expect(parseHostBlock("sent: 1 2 two\u2028lines")).toMatchObject({ caption: "two\nlines" });
    for (const odd of ["sent: 0 1 a", "sent: 1 0 a", "sent: 1 13 a", "sent: 8 6 a", "sent: x 1 a", "Sent: 1 1 a", "sent:1 1 a"])
      expect(parseHostBlock(odd), odd).toBeUndefined();
    // the program's words cannot make one: they are a `says:` block
    expect(parseHostBlock("says: sent: 1 1 a")?.kind).toBe("says");
  });

  it("lists only the files that are pictures, and only by an absolute path", () => {
    const mixed = transcriptHost([sent(["/a/notes.pdf", "/a/one.png", "relative/two.png", "/a/three.JPG"], "x")], {}).read({ last: true }).lines;
    expect(mixed).toEqual(["uses SendUserFile: ", "sent: 1 2 x", "picture: 1 1 image/png one.png", "picture: 1 2 image/jpeg three.JPG"]);
  });
});

describe("a SendUserFile call in the thread", () => {
  it("is a gallery of one tile for each picture with the caption, on the turn that handed them over", () => {
    const [turn] = turnsOf(lines);
    expect(turn?.galleries).toHaveLength(1);
    const [gallery] = turn?.galleries ?? [];
    expect(gallery?.caption).toBe(CAPTION);
    expect(gallery?.pictures.map((p) => p.id)).toEqual(names.map((_, i) => `tp:2:${i + 1}`));
    expect(gallery?.pictures.map((p) => [p.kind, p.mime, p.name])).toEqual(names.map((name) => ["image", "image/png", `${name}.png`]));
    // not also the turn's flat pictures: they would be drawn twice
    expect(turn?.pictures).toBeUndefined();
    expect(turn?.text).toBe("Yes. I have sent you the drawings.");
  });

  it("stays when the work ledger is shown, and is not part of it", () => {
    const [turn] = turnsOf(lines, true);
    expect(turn?.galleries?.[0]?.pictures).toHaveLength(7);
    expect(turn?.steps).toHaveLength(1);
  });

  it("is one gallery for each call, each with its own caption, and a call with none has none", () => {
    const two: Record_ = {
      type: "assistant",
      message: {
        content: [
          { type: "tool_use", name: "SendUserFile", input: { files: ["/a/one.png", "/a/two.png"], caption: "First two" } },
          { type: "tool_use", name: "SendUserFile", input: { files: ["/a/three.webp"] } },
        ],
      },
    };
    const [turn] = turnsOf(transcriptHost([two], {}).read({ last: true }).lines);
    expect(turn?.galleries?.map((g) => [g.caption, g.pictures.map((p) => p.id)])).toEqual([
      ["First two", ["tp:1:1", "tp:1:2"]],
      ["", ["tp:1:3"]],
    ]);
  });

  it("leaves a tool result's own pictures flat, beside a gallery", () => {
    const [turn] = turnsOf([
      "uses SendUserFile: ",
      "sent: 1 1 Here",
      "picture: 3 1 image/png a.png",
      "uses Read: b.png",
      "tool returned: ",
      "picture: 4 1 image/png b.png",
    ]);
    expect(turn?.galleries?.map((g) => g.pictures.map((p) => p.id))).toEqual([["tp:3:1"]]);
    expect(turn?.pictures?.map((p) => p.id)).toEqual(["tp:4:1"]);
  });

  it("is dropped at the head of a page whose record's own blocks are on the page before", () => {
    expect(foldLines(["sent: 1 1 Here", "picture: 3 1 image/png a.png", "says: hello"], { harness: "claude", working: false })).toMatchObject([
      { kind: "says", text: "hello" },
    ]);
  });

  it("marks the gallery of the conversation a run carries on, which is of the earlier session", () => {
    const rows = foldLines([], { harness: "claude", working: false, earlier: ["uses SendUserFile: ", "sent: 1 1 Old", "picture: 8 1 image/png a.png"] });
    expect(rows).toMatchObject([{ kind: "steps", steps: [{ galleries: [{ caption: "Old", pictures: [{ id: "tp:e8:1" }] }] }] }]);
  });
});

describe("the bytes of a SendUserFile picture", () => {
  it("are served from the file the call named, by its line and place, and never by a path", () => {
    const part = host.picture(2, 3, 1);
    expect(part).toMatchObject({ ok: true, name: "picture-3.png", size: PNG.length, part: 1, parts: 1, data: encodeBase64url(PNG) });
  });

  it("are not served for a file the computer does not hold, or a place the line does not list", () => {
    expect(transcriptHost([sent(["/a/missing.png"])], {}).picture(1, 1, 1)).toEqual({ ok: false, code: "not_found" });
    expect(host.picture(2, 8, 1)).toEqual({ ok: false, code: "not_found" });
    expect(host.picture(1, 1, 1)).toEqual({ ok: false, code: "not_found" });
  });
});
