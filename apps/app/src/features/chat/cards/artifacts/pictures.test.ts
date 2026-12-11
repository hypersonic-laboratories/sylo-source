import { type ArtifactRef, artifactTitle } from "@sylo/protocol/client/artifacts";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ChatItem } from "@/features/chat/store";
import type { PictureArtifact } from "@/mock/cards/types";

import { documentsIn } from "./list";
import { forgetMadePictures, holdPicture, loadPicture, pictureFile } from "./picture-cache";
import { artifactFromRef, documentFromRef, pictureFromRef } from "./wire";

const body = vi.fn();
vi.mock("./source", () => ({ artifactSource: { body: (...args: unknown[]) => body(...args) } }));

const WEBP = "UklGRhoAAABXRUJQ";
const ref = (over: Partial<ArtifactRef> = {}): ArtifactRef => ({
  id: "AAAAAAAAAAAAAAAAAAAAAA",
  kind: "picture",
  format: "webp",
  title: "A purple sunset over rolling hills",
  version: 1,
  state: "ready",
  excerpt: "512x384",
  bytes: 16,
  at: "2026-10-26T09:00:00.000Z",
  changedAt: "2026-10-26T09:00:00.000Z",
  kept: false,
  ...over,
});
const clock = { limit: 100, windowMs: 60_000, now: () => 0, sleep: async () => undefined };

afterEach(() => {
  body.mockReset();
  forgetMadePictures();
});

describe("a picture's ref as a card", () => {
  it("is a picture card of the prompt, in the proportions its excerpt gives", () => {
    expect(pictureFromRef(ref())).toMatchObject({
      id: "AAAAAAAAAAAAAAAAAAAAAA",
      kind: "picture",
      title: "A purple sunset over rolling hills",
      width: 512,
      height: 384,
      version: 1,
      bytes: 16,
      kept: false,
    });
  });

  it("carries no body: it is fetched by id when the card is drawn", () => {
    expect(pictureFromRef(ref())).not.toHaveProperty("body");
  });

  it("is chosen by the ref's kind; a document is a document card as it always was", () => {
    expect(artifactFromRef(ref()).kind).toBe("picture");
    const doc = ref({ kind: "document", format: "md", excerpt: "# Notes" });
    expect(artifactFromRef(doc)).toEqual(documentFromRef(doc));
    expect(artifactFromRef(doc).kind).toBe("document");
  });

  it("falls back to a document card for a kind this app does not know", () => {
    const later = { ...ref(), kind: "sheet", format: "csv" } as unknown as ArtifactRef;
    expect(artifactFromRef(later).kind).toBe("document");
  });
});

describe("a chat's documents", () => {
  it("do not include its pictures, which have no reader", () => {
    const card: PictureArtifact = pictureFromRef(ref());
    const items = [{ kind: "assistant", id: "t", artifacts: [{ artifact: card, at: 1 }] } as unknown as ChatItem];
    expect(documentsIn(items)).toEqual([]);
  });
});

describe("fetching a picture", () => {
  it("asks once for a picture however many cards ask, and keeps what came", async () => {
    body.mockResolvedValue({ kind: "text", version: 1, text: WEBP });
    const release = holdPicture("p1");
    const [one, two] = await Promise.all([loadPicture("p1", 1), loadPicture("p1", 1)]);
    expect(one).toMatchObject({ kind: "ready", kept: { uri: `data:image/webp;base64,${WEBP}` } });
    expect(two).toEqual(one);
    await loadPicture("p1", 1);
    expect(body).toHaveBeenCalledTimes(1);
    release();
  });

  it("asks again when the version has risen", async () => {
    body.mockResolvedValue({ kind: "text", version: 1, text: WEBP });
    const release = holdPicture("p2");
    await loadPicture("p2", 1);
    body.mockResolvedValue({ kind: "text", version: 2, text: "UklGRg==" });
    expect(await loadPicture("p2", 2)).toMatchObject({ kind: "ready", kept: { version: 2 } });
    expect(body).toHaveBeenCalledTimes(2);
    release();
  });

  it("does not ask for a picture whose cards have left before its turn", async () => {
    body.mockResolvedValue({ kind: "text", version: 1, text: WEBP });
    expect(await loadPicture("p3", 1)).toEqual({ kind: "dropped" });
    expect(body).not.toHaveBeenCalled();
  });

  it("says a picture is gone when your Sylo does, and failed for any other refusal or a body that is not base64", async () => {
    const release = holdPicture("p4");
    body.mockResolvedValueOnce({ kind: "refused", code: "not_found" });
    expect(await loadPicture("p4")).toEqual({ kind: "gone" });
    body.mockResolvedValueOnce({ kind: "refused", code: "busy" });
    expect(await loadPicture("p4")).toEqual({ kind: "failed" });
    body.mockResolvedValueOnce({ kind: "text", version: 1, text: "<svg onload=alert(1)>" });
    expect(await loadPicture("p4")).toEqual({ kind: "failed" });
    release();
  });

  it("lets go of every picture when the session ends", async () => {
    body.mockResolvedValue({ kind: "text", version: 1, text: WEBP });
    const release = holdPicture("p5");
    await loadPicture("p5", 1);
    forgetMadePictures(clock);
    const again = holdPicture("p5");
    await loadPicture("p5", 1);
    expect(body).toHaveBeenCalledTimes(2);
    again();
    release();
  });
});

describe("a picture as a file", () => {
  it("is the WebP named for its prompt", async () => {
    body.mockResolvedValue({ kind: "text", version: 1, text: WEBP });
    const file = await pictureFile({ id: "p6" }, "A purple sunset: over/hills");
    expect(file?.name).toBe("A purple sunset overhills.webp");
    expect(file?.mime).toBe("image/webp");
    expect([...(file?.bytes ?? [])].slice(0, 4)).toEqual([0x52, 0x49, 0x46, 0x46]);
  });

  it("is made from a body the card carries without asking", async () => {
    const file = await pictureFile({ id: "p7", body: WEBP }, "x");
    expect(file?.bytes.length).toBe(12);
    expect(body).not.toHaveBeenCalled();
  });

  it("is none when the picture can't be had", async () => {
    body.mockResolvedValue({ kind: "refused", code: "unavailable" });
    expect(await pictureFile({ id: "p8" }, "x")).toBeNull();
  });
});

describe("a picture's caption", () => {
  const WORDS =
    "A hedgehog sitting in a patch of autumn leaves, warm late-afternoon light, soft watercolour illustration, cozy and friendly, with a tiny scarf and boots".split(
      " ",
    );
  /** The caption as the card draws it: the title it is given (what the server kept of the prompt; an old cut one is cleaned where it enters the app, core/chat/shown-refs.ts). */
  const captionOf = (title: string) => pictureFromRef(ref({ title })).title;

  it("is the whole prompt when it fits, and is never cut in the middle of a word when it does not, at every length", () => {
    for (let n = 4; n <= WORDS.length; n++) {
      const prompt = WORDS.slice(0, n).join(" ");
      const caption = captionOf(artifactTitle(prompt) ?? "");
      if ([...prompt].length < 120) {
        expect(caption).toBe(prompt);
        continue;
      }
      expect(caption.endsWith("\u2026")).toBe(true);
      const kept = caption.slice(0, -1);
      expect(prompt.startsWith(kept)).toBe(true);
      // a whole word: the prompt goes on with a space (or ends) right after what is kept
      expect([" ", undefined]).toContain(prompt[kept.length]);
      expect([...caption].length).toBeLessThanOrEqual(120);
    }
  });
});
