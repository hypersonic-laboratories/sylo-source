import { describe, expect, it } from "vitest";

import { readerHides } from "./reader-scope.ts";

describe("readerHides", () => {
  it("reaches the app with the drawer put away, and the sidebar with it open", () => {
    expect(readerHides(false, false)).toEqual({ sidebar: true, app: false });
    expect(readerHides(true, false)).toEqual({ sidebar: false, app: true });
  });

  it("hides both under an open search, so TalkBack stays inside it", () => {
    expect(readerHides(false, true)).toEqual({ sidebar: true, app: true });
    expect(readerHides(true, true)).toEqual({ sidebar: true, app: true });
  });
});
