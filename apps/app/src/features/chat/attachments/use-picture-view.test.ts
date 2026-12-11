/**
 * The viewers (the tile and the lightbox) read a picture of a session's transcript from the Remote thread's source, never from the attachment store: its `tp:` id is
 * not one your Sylo holds, so asking for it there would only time out. Any other picture is the attachment store's, as before. Run by the real reconciler
 * (src/fx/test-hook-root.ts), so the hooks run their effects and subscriptions as they do in the app.
 */
import type { AttachmentRef } from "@sylo/protocol/client/attachments";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { hookRoot } from "@/fx/test-hook-root";

import { bind, seed } from "./body-store";
import { type PictureSource, PictureSourceContext } from "./picture-source";
import { usePictureView } from "./use-body";

const transcript: AttachmentRef = { kind: "image", id: "tp:12:1", name: "a.png", mime: "image/png", size: 0 };
const held: AttachmentRef = { kind: "image", id: "att000001", name: "b.png", mime: "image/png", size: 5 };

// a store's snapshot is the same object until the picture changes
const LOADING = { status: "loading" } as const;

let asked: string[];
let unbind: () => void;
beforeEach(() => {
  asked = [];
  unbind = bind({ request: (ids) => asked.push(...ids) });
});
afterEach(() => unbind());

function probe(ref: AttachmentRef, enabled: boolean, source?: PictureSource) {
  const seen: unknown[] = [];
  const Probe = () => {
    seen.push(usePictureView(ref, "full", enabled));
    return null;
  };
  const root = hookRoot();
  root.render(source === undefined ? createElement(Probe) : createElement(PictureSourceContext.Provider, { value: source }, createElement(Probe)));
  return { seen, root };
}

describe("a picture of a session's transcript in the viewers", () => {
  it("is the thread's source's: asked for while shown, let go when not, and never sent to your Sylo", () => {
    const wants: string[] = [];
    const released: string[] = [];
    const source: PictureSource = {
      view: () => ({ status: "ready", uri: "data:image/png;base64,AQID" }),
      subscribe: () => () => {},
      want: (r) => {
        wants.push(r.id);
        return () => released.push(r.id);
      },
      retry: () => {},
    };
    const { seen, root } = probe(transcript, true, source);
    expect(seen.at(-1)).toEqual({ status: "ready", uri: "data:image/png;base64,AQID" });
    expect(wants).toEqual(["tp:12:1"]);
    expect(asked).toEqual([]);
    root.unmount();
    expect(released).toEqual(["tp:12:1"]);
  });

  it("is not let go and asked again when the thread folds and hands it a new ref object of the same picture", () => {
    const wants: string[] = [];
    const released: string[] = [];
    const source: PictureSource = {
      view: () => LOADING,
      subscribe: () => () => {},
      want: (r) => {
        wants.push(r.id);
        return () => released.push(r.id);
      },
      retry: () => {},
    };
    const Probe = ({ picture }: { picture: AttachmentRef }) => {
      usePictureView(picture, "thumb", true);
      return null;
    };
    const root = hookRoot();
    const draw = (picture: AttachmentRef) => root.render(createElement(PictureSourceContext.Provider, { value: source }, createElement(Probe, { picture })));
    draw(transcript);
    draw({ ...transcript });
    draw({ ...transcript, name: "renamed.png" });
    expect(wants).toEqual(["tp:12:1"]);
    expect(released).toEqual([]);
    draw({ ...transcript, id: "tp:12:2" });
    expect(wants).toEqual(["tp:12:1", "tp:12:2"]);
    expect(released).toEqual(["tp:12:1"]);
    root.unmount();
  });

  it("asks for nothing while the viewer is not near it", () => {
    const wants: string[] = [];
    const source: PictureSource = {
      view: () => ({ status: "loading" }),
      subscribe: () => () => {},
      want: (r) => {
        wants.push(r.id);
        return () => {};
      },
      retry: () => {},
    };
    probe(transcript, false, source).root.unmount();
    expect(wants).toEqual([]);
  });

  it("has no preview outside a Remote thread, and still does not ask your Sylo", () => {
    const { seen, root } = probe(transcript, true);
    expect(seen.at(-1)).toEqual({ status: "unavailable" });
    expect(asked).toEqual([]);
    root.unmount();
  });

  it("leaves any other picture to the attachment store, whatever the thread's source", () => {
    seed("att000001", "full", { status: "ready", uri: "data:image/webp;base64,AAEC" });
    const source: PictureSource = { view: () => ({ status: "failed" }), subscribe: () => () => {}, want: () => () => {}, retry: () => {} };
    const { seen, root } = probe(held, true, source);
    expect(seen.at(-1)).toEqual({ status: "ready", uri: "data:image/webp;base64,AAEC" });
    root.unmount();
  });
});
