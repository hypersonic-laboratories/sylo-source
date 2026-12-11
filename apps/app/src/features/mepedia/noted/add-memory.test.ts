// The button over Mepedia's globe (./add-memory): the start of a request, finished in Chat and never sent from here.
import { describe, expect, it } from "vitest";

import { ADD_MEMORY } from "./add-memory";

describe("the button over the globe", () => {
  it("says what it does in three words", () => {
    expect(ADD_MEMORY.label).toBe("Add a fact");
  });

  it("puts the start of a sentence in Chat, ending where the person's words begin", () => {
    expect(ADD_MEMORY.draft).toBe("Remember that ");
  });
});
