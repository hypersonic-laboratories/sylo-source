// A forgotten import on the wire (docs/specs/client-protocol/changes/import_forgotten.md): the state, `knownGone`, the schema's coherence and what a
// connection that did not say `import_forgotten` is sent in their place.
import { describe, expect, it } from "vitest";
import { CAPS, CAPS_MINOR } from "./caps.ts";
import { decodeServerFrame, encodeServerFrame, FrameError } from "./codec.ts";
import { type ServerFrame, sourceStates } from "./frames.ts";

const Src = "AAECAwQFBgcICQoLDA0OEQ";
const Other = "BBECAwQFBgcICQoLDA0OEQ";
const At = Date.UTC(2026, 10, 7, 12, 0, 0);

const progress = (over: Record<string, unknown> = {}) => ({
  phase: "done",
  from: "2023-01-13",
  to: "2026-09-24",
  messages: 1800,
  read: 1800,
  known: 1200,
  knownAt: At,
  ...over,
});
const extraction = (history: Record<string, unknown> = progress()) => ({
  state: "done",
  chunks: 881,
  done: 881,
  facts: 0,
  same: 0,
  leftOut: 0,
  dropped: 0,
  skipped: { not_about_you: 0, instruction: 0, question: 0, chatter: 0 },
  history,
});
const kept = (id = Src, over: Record<string, unknown> = {}) => ({
  source: id,
  kind: "import",
  at: At,
  version: 2,
  state: "kept",
  facts: 22,
  from: "chatgpt",
  recognised: "sure",
  hasBody: true,
  extraction: extraction(),
  ...over,
});
// forgotten: a tombstone, its numbers and no words
const forgotten = (id = Src, over: Record<string, unknown> = {}) => ({
  source: id,
  kind: "import",
  at: At,
  version: 3,
  state: "forgotten",
  deletedAt: At + 1000,
  facts: 0,
  from: "chatgpt",
  recognised: "sure",
  extraction: extraction(progress({ knownGone: 300 })),
  ...over,
});
const frame = (value: object): ServerFrame => value as unknown as ServerFrame;
const without = (value: object): Record<string, unknown> => Object.fromEntries(Object.entries(value).filter(([, member]) => member !== undefined));
const single = (source: object): ServerFrame => frame({ type: "source", ...source });
const page = (...sources: object[]): ServerFrame => frame({ type: "sources_page", requestId: "r-1", store: "store-a", sources, more: false });
const view = (source: object): ServerFrame => frame({ type: "source_view", requestId: "r-1", store: "store-a", source });

const known = { minor: CAPS_MINOR, caps: new Set(["history_import", "import_known"]) };
const whole = { minor: CAPS_MINOR, caps: new Set(["history_import", "import_known", "import_forgotten"]) };

describe("import_forgotten", () => {
  it("is a named capability, no minor, and the state is the schema's", () => {
    expect(CAPS.import_forgotten).toHaveProperty("what");
    expect(CAPS.import_forgotten).not.toHaveProperty("minor");
    expect(sourceStates).toEqual(["kept", "deleted", "forgotten"]);
  });

  it("goes whole to a connection that said it: a forgotten source with its extraction, and a history with knownGone", () => {
    for (const wire of [single(forgotten()), view(forgotten()), page(kept(Other), forgotten())]) {
      expect(decodeServerFrame(encodeServerFrame(wire, whole))).toEqual({ ok: true, frame: wire });
    }
    const repeat = single(kept(Src, { extraction: extraction(progress({ knownGone: 300 })) }));
    expect(decodeServerFrame(encodeServerFrame(repeat, whole))).toEqual({ ok: true, frame: repeat });
  });

  it("keeps a history's numbers when none of the known is gone", () => {
    const plain = single(kept());
    expect(encodeServerFrame(plain, whole)).not.toContain("knownGone");
    expect(decodeServerFrame(encodeServerFrame(plain, whole))).toEqual({ ok: true, frame: plain });
  });

  it("refuses a forgotten source that is not coherent", () => {
    for (const [name, wrong] of [
      ["with no deletedAt", forgotten(Src, { deletedAt: undefined })],
      ["that holds facts", forgotten(Src, { facts: 3 })],
      ["that keeps a body", forgotten(Src, { hasBody: true })],
      ["that is not an import", forgotten(Src, { kind: "message", from: undefined, recognised: undefined, extraction: undefined })],
      ["kept, with deletedAt", kept(Src, { deletedAt: At })],
    ] as const) {
      expect(() => encodeServerFrame(single(without(wrong)), whole), name).toThrow(FrameError);
    }
  });

  it("refuses knownGone of 0, past known, or with nothing known", () => {
    for (const [name, history] of [
      ["zero", progress({ knownGone: 0 })],
      ["past known", progress({ knownGone: 1201 })],
      ["with none known", progress({ known: 0, knownAt: undefined, knownGone: 1 })],
      ["fractional", progress({ knownGone: 1.5 })],
    ] as const) {
      expect(() => encodeServerFrame(single(kept(Src, { extraction: extraction(without(history)) })), whole), name).toThrow(FrameError);
    }
  });

  describe("for a connection that did not say it", () => {
    it("is never sent a forgotten source in a list, and the rest of the page stands", () => {
      const lowered = JSON.parse(encodeServerFrame(page(kept(Other), forgotten()), known));
      expect(lowered.sources.map((source: { source: string }) => source.source)).toEqual([Other]);
      expect(decodeServerFrame(encodeServerFrame(page(kept(Other), forgotten()), known))).toMatchObject({ ok: true });
      const none = encodeServerFrame(page(forgotten()), known);
      expect(JSON.parse(none).sources).toEqual([]);
      expect(decodeServerFrame(none)).toMatchObject({ ok: true });
    });

    it("is answered a source_view of one as a source that nothing keeps", () => {
      const wire = encodeServerFrame(view(forgotten()), known);
      expect(JSON.parse(wire)).toMatchObject({ type: "source_view", requestId: "r-1", code: "gone" });
      expect(wire).not.toContain(Src);
      expect(decodeServerFrame(wire)).toMatchObject({ ok: true, frame: { type: "source_view", code: "gone" } });
    });

    it("is told a source frame of one as a source that is deleted, with no word and no reading", () => {
      const wire = encodeServerFrame(single(forgotten()), known);
      const lowered = JSON.parse(wire);
      expect(lowered).toMatchObject({ type: "source", source: Src, state: "deleted", deletedAt: At + 1000, facts: 0 });
      expect(lowered).not.toHaveProperty("hasBody");
      expect(lowered).not.toHaveProperty("extraction");
      expect(wire).not.toContain("forgotten");
      expect(decodeServerFrame(wire)).toMatchObject({ ok: true });
    });

    it("reads a history without knownGone, and the frame still parses", () => {
      const repeat = kept(Src, { extraction: extraction(progress({ knownGone: 300 })) });
      for (const wire of [single(repeat), view(repeat), page(repeat)]) {
        const lowered = encodeServerFrame(wire, known);
        expect(lowered).not.toContain("knownGone");
        expect(lowered).toContain('"known":1200');
        expect(decodeServerFrame(lowered)).toMatchObject({ ok: true });
        expect(encodeServerFrame(wire, whole)).toContain('"knownGone":300');
      }
    });

    it("loses knownGone with known when it did not say import_known either, and with the whole history below history_import", () => {
      const repeat = single(kept(Src, { extraction: extraction(progress({ knownGone: 300 })) }));
      const noKnown = { minor: CAPS_MINOR, caps: new Set(["history_import", "import_forgotten"]) };
      const lowered = encodeServerFrame(repeat, noKnown);
      expect(lowered).not.toContain("known");
      expect(decodeServerFrame(lowered)).toMatchObject({ ok: true });
      const bare = encodeServerFrame(repeat, CAPS_MINOR);
      expect(bare).not.toContain("known");
      expect(decodeServerFrame(bare)).toMatchObject({ ok: true });
    });

    it("leaves every other frame as it was", () => {
      expect(JSON.parse(encodeServerFrame(single(kept()), known))).toMatchObject({ state: "kept", hasBody: true });
      expect(JSON.parse(encodeServerFrame(single(without(kept(Src, { state: "deleted", deletedAt: At, hasBody: undefined, facts: 3 }))), known))).toMatchObject(
        { state: "deleted" },
      );
    });
  });
});
