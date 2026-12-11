// biome-ignore-all lint/security/noSecrets: made-up names of the eval's fortnight.
import type { Note } from "@sylo/cli/context";
import { describe, expect, it } from "vitest";
import { FakeMemory } from "./memory.ts";

/** Texts that share no word get vectors that point apart, so only the words can bring a hit in. */
const embed = async (texts: readonly string[]) => ({
  vectors: texts.map((text) => {
    const vector = new Array<number>(384).fill(0);
    vector[Array.from(text).reduce((sum, char) => (sum * 31 + char.charCodeAt(0)) % 384, 7)] = 1;
    return vector;
  }),
  costUsd: 0,
});

const note = (id: number, text: string, at = 1_000 * id): Note => ({ id, at, by: "sylo", text, version: 1 });
const search = (memory: FakeMemory, query: string, sources: "all" | "notes" | "chats" = "all") =>
  memory.search({ query, sources, limit: 5, chatLimit: 5, journalLimit: 0 }, AbortSignal.timeout(5000));

describe("the memory search", () => {
  const memory = new FakeMemory({
    messages: [
      { seq: 1, at: 1000, from: "person", text: "The gym membership renews on the first of every month, so cancel before then." },
      { seq: 2, at: 2000, from: "sylo", text: "Noted, the membership renews monthly." },
    ],
    notes: [note(1, "Dr. Okafor's office is on Elm Street."), note(2, "The gym membership renews on the first.")],
    embed,
    spent: () => undefined,
  });

  it("matches a word through the desk's stems, not a prefix cut: renewing finds renews", async () => {
    const found = await search(memory, "when is my gym membership renewing");
    expect(found.notes.map((each) => each.id)).toContain(2);
    expect(found.chats.map((each) => each.seq)).toContain(1);
  });

  it("lets a name alone bring a hit in, as the desk's scan does", async () => {
    const found = await search(memory, "Where is Okafor?", "notes");
    expect(found.notes.map((each) => each.id)).toEqual([1]);
    expect(found.wordsOnly).toBe(false);
  });

  it("embeds a query of any length, and finds the row of a one-word query by its word", async () => {
    const found = await search(memory, "gym");
    expect(found.wordsOnly).toBe(false);
    expect(found.notes.map((each) => each.id)).toEqual([2]);
    expect(found.chats.map((each) => each.seq)).toEqual([1]);
  });

  it("finds nothing that no word or meaning speaks to", async () => {
    const found = await search(memory, "quantum chromodynamics lattice");
    expect(found.notes).toEqual([]);
    expect(found.chats).toEqual([]);
  });

  it("puts the person's messages of a range after the hits, newest first, when a range is asked for", async () => {
    const found = await memory.search(
      {
        query: "anything",
        sources: "chats",
        limit: 5,
        chatLimit: 5,
        journalLimit: 0,
        range: { from: "1970-01-01", to: "1970-01-02", fromAt: 0, beforeAt: 86_400_000 },
      },
      AbortSignal.timeout(5000),
    );
    expect(found.chats.map((each) => [each.seq, each.how])).toEqual([[1, "range"]]);
    expect(found.inRange).toEqual({ notes: 0, chats: 1 });
  });
});
