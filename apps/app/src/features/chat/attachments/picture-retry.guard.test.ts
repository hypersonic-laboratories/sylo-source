/**
 * A person's own picture always shows, opens in the lightbox, and is asked for again when it did not load (a person's own photo once read "No preview" for a whole session).
 * The store's behaviour is in body-store.test.ts; these hold the screens to it.
 */
import { describe, expect, it } from "vitest";
import { filePathOf } from "../../../../test-support/file-path";

const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: string, encoding: "utf8"): string };
const read = (path: string) => fs.readFileSync(filePathOf(new URL(path, import.meta.url)), "utf8");

describe("a picture that did not load", () => {
  it("is asked for again by a tap on its tile, and a tap on a picture that loaded opens the lightbox", () => {
    const block = read("./AttachmentsBlock.tsx");
    // a picture of a session's transcript retries only when it failed: gone and unavailable ones say why and stay
    expect(block).toMatch(/const retries = state\.status === "failed" \|\| \(state\.status === "unavailable" && !transcript\);/);
    expect(block).toMatch(/onPress=\{retries \? \(\) => retry\(tile\.ref\) : onPress\}/);
    expect(block).toContain("const retry = usePictureRetry();");
    expect(block).toMatch(/disabled=\{!ready && !retries\}/);
    expect(block).toMatch(/<Lightbox pictures=\{pictures\} startId=\{viewing\}/);
  });

  it("is asked for again by a tap on its words in the lightbox, unless it is gone for good", () => {
    const lightbox = read("./Lightbox.tsx");
    expect(lightbox).toMatch(/onPress=\{\(\) => retry\(picture\)\}/);
    expect(lightbox).toMatch(/const retries = lost\?\.status === "failed" \|\| \(lost\?\.status === "unavailable" && !isTranscriptPicture\(picture\.id\)\);/);
  });

  it("takes only that picture's views, through the store's own retry", () => {
    const body = read("./use-body.ts");
    expect(body).toMatch(/export function retryPicture\(ref: AttachmentRef\): void \{\s*retry\(ref\.id, "thumb"\);\s*retry\(ref\.id, "full"\);/);
  });

  it("is routed by whose it is: a picture of a session's transcript to the thread's source, any other to the store", () => {
    const body = read("./use-body.ts");
    expect(body).toMatch(/isTranscriptPicture\(ref\.id\) \? source\.retry\(ref\) : retryPicture\(ref\)/);
  });
});
