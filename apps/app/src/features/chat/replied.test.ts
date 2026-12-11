// The message a reply answers, found among the rows held: by its id first, by the quote's words only for a reply that names none.
import { describe, expect, it } from "vitest";

import { repliedRow, wordsToFind } from "./replied";

const rows = [
  { kind: "user", id: "p:c-1", seq: 1, text: "Okay, noted. I will ask for Friday." },
  { kind: "assistant", id: "row-2", serverId: "s:m-2", seq: 2, text: "Okay, noted. I will book the table." },
  { kind: "user", id: "p:c-3", seq: 3, text: "and the earlier one?", replyToId: "c-1" },
  { kind: "assistant", id: "row-4", serverId: "s:m-4", seq: 4, text: "Sure." },
];
const quoting = (id: string, replyToId?: string) => ({
  kind: "user",
  id,
  seq: 9,
  text: "> Okay, noted.\n\nwhich one?",
  ...(replyToId === undefined ? null : { replyToId }),
});

describe("the message a reply answers", () => {
  it("is the one the reply names by id, even when another opens with the same words and is later", () => {
    const all = [...rows, quoting("p:c-9", "c-1")];
    expect(repliedRow(all, "p:c-9")?.id).toBe("p:c-1");
    expect(repliedRow([...rows, quoting("p:c-9", "m-2")], "p:c-9")?.id).toBe("row-2");
  });

  it("is the latest earlier message the quote opens, for a reply that names none", () => {
    expect(repliedRow([...rows, quoting("p:c-9")], "p:c-9")?.id).toBe("row-2");
  });

  it("is none for a message the device doesn't hold, and its words don't stand in for it", () => {
    expect(repliedRow([...rows, quoting("p:c-9", "m-gone")], "p:c-9")).toBeNull();
  });

  it("is none for a message that is no reply, a reply to words nothing opens with, or a row not there", () => {
    expect(repliedRow(rows, "row-4")).toBeNull();
    expect(repliedRow([{ kind: "user", id: "p:c-5", text: "> Nothing like it\n\nhm" }, ...rows], "p:c-5")).toBeNull();
    expect(repliedRow(rows, "p:nope")).toBeNull();
  });

  it("only looks at the rows before the reply", () => {
    const later = [{ kind: "user", id: "p:c-0", seq: 0, text: "> Okay, noted.\n\nfirst" }, ...rows];
    expect(repliedRow(later, "p:c-0")).toBeNull();
  });
});

describe("the words to look for an older message by", () => {
  it("is the quote's first words, plain and in lower case", () => {
    expect(wordsToFind("**Okay**, noted. I will book the table for Friday at eight, then the taxi.")).toBe("okay, noted. i will book the table for");
  });

  it("is none for a quote with nothing to look for", () => {
    expect(wordsToFind("")).toBeNull();
    expect(wordsToFind("…")).toBeNull();
  });
});
