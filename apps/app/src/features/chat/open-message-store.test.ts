// What Chat is asked to open: held until Chat takes it, once, and replaced by the next ask.
import { beforeEach, describe, expect, it } from "vitest";

import { useOpenMessage } from "./open-message-store";

beforeEach(() => useOpenMessage.setState({ target: null, from: null }));

describe("the message to open", () => {
  it("is held until it is taken, and taken once", () => {
    useOpenMessage.getState().open({ seq: 41, quote: "my favourite beer is Guinness" });
    expect(useOpenMessage.getState().take()).toEqual({ seq: 41, quote: "my favourite beer is Guinness" });
    expect(useOpenMessage.getState().take()).toBeNull();
  });

  it("gives way to a later ask, in a side thread", () => {
    useOpenMessage.getState().open({ seq: 41 });
    useOpenMessage.getState().open({ seq: 7, thread: "side-1" });
    expect(useOpenMessage.getState().take()).toEqual({ seq: 7, thread: "side-1" });
  });

  it("remembers the tab it was asked from, and a later ask from Chat forgets it", () => {
    useOpenMessage.getState().open({ seq: 41 }, "mepedia");
    expect(useOpenMessage.getState().from).toBe("mepedia");
    useOpenMessage.getState().open({ seq: 7 });
    expect(useOpenMessage.getState().from).toBeNull();
  });
});
