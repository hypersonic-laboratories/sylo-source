/** A picture or file still going up with its message is drawn from this device and not asked of your Sylo, which holds nothing under its id until it is kept. */
import type { AttachmentRef } from "@sylo/protocol/client/attachments";
import { beforeEach, describe, expect, it } from "vitest";

import { keepSent, resetDesk, sourceOf, useDesk } from "./desk";

const ref: AttachmentRef = { id: "att-1", kind: "file", name: "Menu.pdf", mime: "application/pdf", size: 10 };

beforeEach(() => resetDesk());

describe("the chips of a message this device sent", () => {
  it("are marked going while they go up, and lose the mark once your Sylo has kept them", () => {
    keepSent([{ ref, kind: "file", source: "menu-bytes", phase: "uploading" }]);
    expect(useDesk.getState().held["att-1"]?.going).toBe(true);
    expect(sourceOf("att-1")).toBe("menu-bytes");
    keepSent([{ ref: { ...ref, size: 12 }, kind: "file", source: "menu-bytes", phase: "ready" }]);
    expect(useDesk.getState().held["att-1"]?.going).toBeUndefined();
    expect(useDesk.getState().held["att-1"]?.ref.size).toBe(12);
  });
});
